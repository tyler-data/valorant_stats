"use strict";

/* Minimal .env loader (no dotenv dependency). */
(function loadEnv() {
  const fs = require("node:fs");
  const path = require("node:path");
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
})();

const path = require("node:path");
const express = require("express");
const { db, getSetting, setSetting } = require("./db");
const auth = require("./auth");
const mailer = require("./mailer");
const henrik = require("./henrik");
const { buildPrescription } = require("./prescriptions");
const { PRESETS, REGIONS } = require("./config");

const app = express();
app.use(express.json());
app.use(auth.attachUser);
app.use(express.static(path.join(__dirname, "..", "public")));

/* ============================================================================
 * DISCORD SIGN-IN CONFIG (parked feature — not active)
 * ----------------------------------------------------------------------------
 * Discord OAuth is wired here but intentionally stubbed off. To enable it in
 * the future: register an app at https://discord.com/developers/applications,
 * set DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET / DISCORD_REDIRECT_URI in the
 * environment, and implement the /auth/discord + /auth/discord/callback flow.
 * Until then the UI shows only a quiet static "Discord sign-in — coming soon"
 * line and the route below returns 501.
 * ==========================================================================*/
const DISCORD_CONFIG = {
  clientId: process.env.DISCORD_CLIENT_ID || "",
  clientSecret: process.env.DISCORD_CLIENT_SECRET || "",
  redirectUri: process.env.DISCORD_REDIRECT_URI || "",
  enabled: false, // parked — flip only when the OAuth flow is implemented
};
app.get("/auth/discord", (req, res) => {
  res.status(501).json({ error: "Discord sign-in is coming soon." });
});

const VERIFY_TTL_MS = 24 * 3600 * 1000;
const RESET_TTL_MS = 1 * 3600 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function publicUser(u) {
  return { id: u.id, email: u.email, verified: !!u.verified, isOwner: !!u.is_owner };
}

function signInUser(res, userId) {
  const token = auth.createSession(userId);
  auth.setSessionCookie(res, token);
}

/* ---------- config for the front end ---------- */
app.get("/api/config", (req, res) => {
  res.json({ presets: PRESETS, regions: REGIONS, henrikConfigured: henrik.apiKeyConfigured() });
});

/* ---------- accounts ---------- */
app.post("/api/signup", async (req, res) => {
  const { email, password } = req.body || {};
  if (!EMAIL_RE.test(email || "")) return res.status(400).json({ error: "Enter a valid email address." });
  if (!password || password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
    return res.status(409).json({ error: "An account with that email already exists. Try signing in." });
  }

  const { salt, hash } = auth.hashPassword(password);
  const userCount = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
  const isFirst = userCount === 0;
  // The FIRST account in an empty DB is the owner and is auto-verified so the
  // owner can configure the mailer. Accounts created before verified sign-up
  // existed are grandfathered as verified (verified = 1 at creation).
  const info = db
    .prepare("INSERT INTO users (email, password_hash, password_salt, verified, is_owner) VALUES (?, ?, ?, ?, ?)")
    .run(email, hash, salt, isFirst ? 1 : 0, isFirst ? 1 : 0);
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(info.lastInsertRowid);

  if (isFirst) {
    signInUser(res, user.id);
    // The owner is verified at creation, so their personal API token is
    // issued right away — plaintext in this response only, never again.
    const apiToken = auth.issueApiToken(user.id);
    return res.json({ user: publicUser(user), verified: true, apiToken });
  }

  const pair = auth.createEmailToken(user.id, "verify", VERIFY_TTL_MS);
  const result = await mailer.sendTokenEmail("verify", email, pair);
  return res.json({
    needsVerification: true,
    email,
    emailSent: result.sent,
    resendConfigured: result.configured,
    ...(result.sent ? {} : { message: "Account created, but the verification email couldn't be sent yet — email sending isn't configured. Ask the site owner to finish Email setup, then use Resend verification." }),
  });
});

app.post("/api/signin", (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email || "");
  if (!user || !auth.verifyPassword(password || "", user.password_salt, user.password_hash)) {
    return res.status(401).json({ error: "Email or password is incorrect." });
  }
  if (!user.verified) {
    return res.status(403).json({
      error: "Check your email to verify your account before signing in.",
      needsVerification: true,
      email: user.email,
    });
  }
  signInUser(res, user.id);
  res.json({ user: publicUser(user) });
});

app.post("/api/signout", (req, res) => {
  auth.destroySession(req.sessionToken);
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", (req, res) => {
  if (!req.user) return res.json({ user: null });
  const profile = db.prepare("SELECT * FROM profiles WHERE user_id = ?").get(req.user.id) || null;
  res.json({ user: req.user, profile });
});

app.post("/api/resend-verification", async (req, res) => {
  const { email } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email || "");
  if (!user) return res.json({ ok: true, emailSent: false, resendConfigured: mailer.getMailConfig().configured });
  if (user.verified) return res.json({ ok: true, alreadyVerified: true });
  const pair = auth.createEmailToken(user.id, "verify", VERIFY_TTL_MS);
  const result = await mailer.sendTokenEmail("verify", user.email, pair);
  res.json({ ok: true, emailSent: result.sent, resendConfigured: result.configured });
});

/* Marks the account verified, signs the user in, and issues their personal
 * API token. Returns the plaintext token — each caller decides how it gets
 * its single reveal (JSON response, or the one-time reveal cookie). */
function activateUser(res, user) {
  db.prepare("UPDATE users SET verified = 1 WHERE id = ?").run(user.id);
  signInUser(res, user.id);
  return auth.issueApiToken(user.id);
}

/* Link from the verification email. */
app.get("/verify", (req, res) => {
  const row = auth.consumeEmailToken({ type: "verify", token: req.query.token });
  if (!row) return res.redirect("/?verify_error=1");
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(row.user_id);
  if (!user) return res.redirect("/?verify_error=1");
  const apiToken = activateUser(res, user);
  // A redirect can't carry the plaintext in its body — park it in a
  // short-lived httpOnly cookie the page claims once via /api/api-token/reveal.
  auth.setTokenRevealCookie(res, apiToken);
  res.redirect("/?verified=1");
});

/* Paste-in code from the verification email. */
app.post("/api/verify-code", (req, res) => {
  const { email, code } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email || "");
  if (!user) return res.status(400).json({ error: "No account with that email." });
  const row = auth.consumeEmailToken({ userId: user.id, type: "verify", code: (code || "").trim() });
  if (!row) return res.status(400).json({ error: "That code is invalid or expired. Request a new verification email." });
  const apiToken = activateUser(res, user);
  res.json({ user: publicUser({ ...user, verified: 1 }), apiToken });
});

/* ---------- password reset ---------- */
app.post("/api/forgot", async (req, res) => {
  const { email } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email || "");
  if (!user) {
    // Don't reveal whether the account exists; still report mailer state honestly.
    return res.json({ ok: true, emailSent: false, resendConfigured: mailer.getMailConfig().configured });
  }
  const pair = auth.createEmailToken(user.id, "reset", RESET_TTL_MS);
  const result = await mailer.sendTokenEmail("reset", user.email, pair);
  res.json({ ok: true, emailSent: result.sent, resendConfigured: result.configured });
});

/* /reset?token=... from the email — hand the token to the front end. */
app.get("/reset", (req, res) => {
  res.redirect(`/?reset=${encodeURIComponent(req.query.token || "")}`);
});

app.post("/api/reset-password", (req, res) => {
  const { token, email, code, password } = req.body || {};
  if (!password || password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  let user = null;
  if (token) {
    const row = auth.consumeEmailToken({ type: "reset", token });
    if (row) user = db.prepare("SELECT * FROM users WHERE id = ?").get(row.user_id);
  } else if (email && code) {
    const found = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    if (found) {
      const row = auth.consumeEmailToken({ userId: found.id, type: "reset", code: String(code).trim() });
      if (row) user = found;
    }
  }
  if (!user) return res.status(400).json({ error: "That reset link/code is invalid or expired. Request a new one." });
  const { salt, hash } = auth.hashPassword(password);
  db.prepare("UPDATE users SET password_hash = ?, password_salt = ?, verified = 1 WHERE id = ?").run(hash, salt, user.id);
  signInUser(res, user.id); // signed in after reset
  // A reset also verifies the account; if it never got an API token (e.g. it
  // was still pending), issue one now — an existing token is left untouched.
  const apiToken = auth.getApiTokenInfo(user.id).hasToken ? null : auth.issueApiToken(user.id);
  res.json({ user: publicUser({ ...user, verified: 1 }), ...(apiToken ? { apiToken } : {}) });
});

/* ---------- personal API token ---------- */
app.get("/api/api-token", auth.requireAuth, (req, res) => {
  res.json(auth.getApiTokenInfo(req.user.id));
});

/* Serves both "Generate" (no token yet) and "Regenerate" (replaces the old
 * one, which stops working immediately). Plaintext is returned here once. */
app.post("/api/api-token/regenerate", auth.requireSession, (req, res) => {
  const apiToken = auth.issueApiToken(req.user.id);
  res.json({ apiToken, ...auth.getApiTokenInfo(req.user.id) });
});

app.post("/api/api-token/revoke", auth.requireSession, (req, res) => {
  auth.revokeApiToken(req.user.id);
  res.json({ ok: true, ...auth.getApiTokenInfo(req.user.id) });
});

/* Claims the one-time token reveal parked by the /verify redirect. */
app.get("/api/api-token/reveal", auth.requireSession, (req, res) => {
  const apiToken = auth.readTokenRevealCookie(req);
  if (apiToken) auth.clearTokenRevealCookie(res);
  res.json({ apiToken: apiToken || null });
});

/* ---------- owner-only Email setup ---------- */
app.get("/api/setup", auth.requireOwner, (req, res) => {
  const cfg = mailer.getMailConfig();
  res.json({
    resendConfigured: cfg.configured,
    hasApiKey: !!getSetting("resend_api_key"),
    from: getSetting("mail_from") || "",
    defaultFrom: mailer.DEFAULT_FROM,
    baseUrl: getSetting("app_base_url") || "",
  });
});

app.post("/api/setup", auth.requireOwner, (req, res) => {
  const { apiKey, from, baseUrl, clearApiKey } = req.body || {};
  if (clearApiKey) setSetting("resend_api_key", null);
  else if (typeof apiKey === "string" && apiKey.trim()) setSetting("resend_api_key", apiKey.trim());
  if (typeof from === "string") setSetting("mail_from", from.trim() || null);
  if (typeof baseUrl === "string") setSetting("app_base_url", baseUrl.trim() || null);
  const cfg = mailer.getMailConfig();
  res.json({ ok: true, resendConfigured: cfg.configured, from: cfg.from, baseUrl: cfg.baseUrl });
});

/* ---------- profile ---------- */
app.post("/api/profile", auth.requireAuth, (req, res) => {
  const { riotName, riotTag, region, trackerLink } = req.body || {};
  if (!riotName || !riotTag) return res.status(400).json({ error: "Riot name and tag are required." });
  const reg = REGIONS.includes(region) ? region : "na";
  db.prepare(
    `INSERT INTO profiles (user_id, riot_name, riot_tag, region, tracker_link, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET riot_name = excluded.riot_name, riot_tag = excluded.riot_tag,
       region = excluded.region, tracker_link = excluded.tracker_link, updated_at = datetime('now')`
  ).run(req.user.id, riotName.trim(), riotTag.trim(), reg, (trackerLink || "").trim() || null);
  res.json({ ok: true });
});

/* ---------- live stats (server-side proxy) ---------- */
app.get("/api/stats", auth.rejectInvalidApiToken, async (req, res) => {
  const { name, tag } = req.query;
  const region = REGIONS.includes(req.query.region) ? req.query.region : "na";
  if (!name || !tag) return res.status(400).json({ error: "Provide a Riot ID name and tag." });
  try {
    const stats = await henrik.getStats(String(name), String(tag), region);
    res.json(stats);
  } catch (e) {
    res.status(e.code === "NO_KEY" ? 503 : 502).json({ error: e.message });
  }
});

/* ---------- prescriptions ---------- */
app.post("/api/prescriptions/generate", auth.rejectInvalidApiToken, async (req, res) => {
  const { name, tag } = req.body || {};
  const region = REGIONS.includes(req.body?.region) ? req.body.region : "na";
  if (!name || !tag) return res.status(400).json({ error: "Provide a Riot ID name and tag." });
  try {
    const stats = await henrik.getStats(String(name), String(tag), region);
    const prescription = buildPrescription(stats.aggregates);
    const payload = { ...prescription, stats: { account: stats.account, rank: stats.rank, aggregates: stats.aggregates } };
    let savedId = null;
    if (req.user) {
      const info = db
        .prepare("INSERT INTO prescriptions (user_id, riot_label, data) VALUES (?, ?, ?)")
        .run(req.user.id, `${name}#${tag}`, JSON.stringify(payload));
      savedId = info.lastInsertRowid;
    }
    res.json({ id: savedId, riotLabel: `${name}#${tag}`, createdAt: new Date().toISOString(), ...payload });
  } catch (e) {
    res.status(e.code === "NO_KEY" ? 503 : 502).json({ error: e.message });
  }
});

app.get("/api/prescriptions", auth.requireAuth, (req, res) => {
  const rows = db
    .prepare("SELECT id, riot_label, created_at, data FROM prescriptions WHERE user_id = ? ORDER BY id DESC")
    .all(req.user.id);
  res.json({
    prescriptions: rows.map((r) => ({
      id: r.id,
      riotLabel: r.riot_label,
      createdAt: r.created_at,
      focus: JSON.parse(r.data).focus || [],
      totalMinutes: JSON.parse(r.data).totalMinutes || null,
    })),
  });
});

app.get("/api/prescriptions/:id", auth.requireAuth, (req, res) => {
  const row = db
    .prepare("SELECT * FROM prescriptions WHERE id = ? AND user_id = ?")
    .get(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: "Prescription not found." });
  res.json({ id: row.id, riotLabel: row.riot_label, createdAt: row.created_at, ...JSON.parse(row.data) });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Valorant Aim Coach listening on http://localhost:${PORT}`);
});
