"use strict";

const crypto = require("node:crypto");
const { db } = require("./db");

const PBKDF2_ITERATIONS = 120000;
const SESSION_DAYS = 30;

/* ---------- passwords (salted PBKDF2) ---------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto
    .pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 64, "sha512")
    .toString("hex");
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const actual = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 64, "sha512");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/* ---------- sessions (token stored hashed) ---------- */
function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000).toISOString();
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(sha256(token), userId, expires);
  return token;
}

function setSessionCookie(res, token) {
  res.cookie("session", token, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: SESSION_DAYS * 24 * 3600 * 1000,
    path: "/",
  });
}

function clearSessionCookie(res) {
  res.clearCookie("session", { path: "/" });
}

function destroySession(token) {
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}

/* ---------- middleware ---------- */
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function attachUser(req, res, next) {
  req.user = null;
  req.sessionToken = parseCookies(req).session || null;
  if (req.sessionToken) {
    const row = db
      .prepare(
        `SELECT u.id, u.email, u.verified, u.is_owner
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
      )
      .get(sha256(req.sessionToken));
    if (row) {
      req.user = {
        id: row.id,
        email: row.email,
        verified: !!row.verified,
        isOwner: !!row.is_owner,
      };
    }
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Sign in required." });
  next();
}

function requireOwner(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Sign in required." });
  if (!req.user.isOwner) return res.status(403).json({ error: "Owner only." });
  next();
}

/* ---------- email tokens (verification / password reset) ---------- */
function createEmailToken(userId, type, ttlMs) {
  const token = crypto.randomBytes(32).toString("hex");
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const expires = new Date(Date.now() + ttlMs).toISOString();
  db.prepare("DELETE FROM email_tokens WHERE user_id = ? AND type = ? AND used_at IS NULL")
    .run(userId, type);
  db.prepare(
    "INSERT INTO email_tokens (user_id, type, token_hash, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).run(userId, type, sha256(token), sha256(code), expires);
  return { token, code };
}

function consumeEmailToken({ userId, type, token, code }) {
  let row = null;
  if (token) {
    row = db
      .prepare(
        "SELECT * FROM email_tokens WHERE type = ? AND token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')"
      )
      .get(type, sha256(token));
  } else if (code && userId) {
    row = db
      .prepare(
        "SELECT * FROM email_tokens WHERE user_id = ? AND type = ? AND code_hash = ? AND used_at IS NULL AND expires_at > datetime('now')"
      )
      .get(userId, type, sha256(code));
  }
  if (!row) return null;
  if (userId && row.user_id !== userId) return null;
  db.prepare("UPDATE email_tokens SET used_at = datetime('now') WHERE id = ?").run(row.id);
  return row;
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  setSessionCookie,
  clearSessionCookie,
  destroySession,
  attachUser,
  requireAuth,
  requireOwner,
  createEmailToken,
  consumeEmailToken,
};
