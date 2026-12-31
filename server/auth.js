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
  req.authVia = null;
  req.invalidApiToken = false;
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
      req.authVia = "session";
    }
  }
  if (!req.user) {
    const bearer = bearerToken(req);
    if (bearer) {
      const row = userFromApiToken(bearer);
      if (row) {
        req.user = {
          id: row.id,
          email: row.email,
          verified: !!row.verified,
          isOwner: !!row.is_owner,
        };
        req.authVia = "apiToken";
      } else {
        // A token was presented but doesn't check out — endpoints that accept
        // API auth reject this with 401 instead of silently going anonymous.
        req.invalidApiToken = true;
      }
    }
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    if (req.invalidApiToken) return res.status(401).json({ error: "Invalid API token." });
    return res.status(401).json({ error: "Sign in required." });
  }
  next();
}

/* For endpoints that are open to guests (stats, prescription generation):
 * a valid session or API token simply attaches the user, but a presented
 * token that is wrong/revoked is a hard 401, never a silent downgrade. */
function rejectInvalidApiToken(req, res, next) {
  if (req.invalidApiToken) return res.status(401).json({ error: "Invalid API token." });
  next();
}

/* Token management (generate / regenerate / revoke / reveal) is session-only:
 * an API token must never be able to mint or kill tokens. */
function requireSession(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Sign in required." });
  if (req.authVia === "apiToken") {
    return res.status(403).json({ error: "Manage API tokens from a signed-in session." });
  }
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

/* ---------- personal API tokens (stored hashed, shown once) ---------- */
const API_TOKEN_PREFIX = "vac_";

function bearerToken(req) {
  const header = req.headers.authorization || "";
  const m = /^Bearer\s+(.+)$/i.exec(header);
  return m ? m[1].trim() : null;
}

/* Issues a fresh token for the user, replacing any existing one (one active
 * token per user). Returns the plaintext — the ONLY time it ever exists
 * server-side; the DB keeps just its SHA-256 hash and last-4 hint. */
function issueApiToken(userId) {
  const token = API_TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
  db.prepare(
    `INSERT INTO api_tokens (user_id, token_hash, hint, created_at, last_used_at)
     VALUES (?, ?, ?, datetime('now'), NULL)
     ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash,
       hint = excluded.hint, created_at = datetime('now'), last_used_at = NULL`
  ).run(userId, sha256(token), token.slice(-4));
  return token;
}

function getApiTokenInfo(userId) {
  const row = db
    .prepare("SELECT hint, created_at, last_used_at FROM api_tokens WHERE user_id = ?")
    .get(userId);
  if (!row) return { hasToken: false, hint: null, createdAt: null, lastUsedAt: null };
  return { hasToken: true, hint: row.hint, createdAt: row.created_at, lastUsedAt: row.last_used_at };
}

function revokeApiToken(userId) {
  db.prepare("DELETE FROM api_tokens WHERE user_id = ?").run(userId);
}

/* Resolves a plaintext bearer token to its owning user (and stamps
 * last_used_at), or null when the token is unknown / revoked. */
function userFromApiToken(token) {
  if (!token || !token.startsWith(API_TOKEN_PREFIX)) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.verified, u.is_owner
       FROM api_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`
    )
    .get(sha256(token));
  if (!row) return null;
  db.prepare("UPDATE api_tokens SET last_used_at = datetime('now') WHERE user_id = ?").run(row.id);
  return row;
}

/* One-time reveal for the email-link verification flow: the plaintext rides
 * in a short-lived httpOnly cookie set by GET /verify, and the front end
 * claims it exactly once via GET /api/api-token/reveal. The DB never holds
 * the plaintext. */
const REVEAL_COOKIE = "api_token_reveal";

function setTokenRevealCookie(res, token) {
  res.cookie(REVEAL_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: 5 * 60 * 1000,
    path: "/",
  });
}

function readTokenRevealCookie(req) {
  return parseCookies(req)[REVEAL_COOKIE] || null;
}

function clearTokenRevealCookie(res) {
  res.clearCookie(REVEAL_COOKIE, { path: "/" });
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
  requireSession,
  rejectInvalidApiToken,
  requireOwner,
  createEmailToken,
  consumeEmailToken,
  issueApiToken,
  getApiTokenInfo,
  revokeApiToken,
  setTokenRevealCookie,
  readTokenRevealCookie,
  clearTokenRevealCookie,
};
