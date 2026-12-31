# Valorant Aim Coach

A web app that turns a Valorant player's live stats into an AimPro training prescription.

Look up any Riot ID → the server pulls the last 10 matches from the **HenrikDev API**, computes aggregates (K/D, headshot %, ADR, ACS, win rate, top agents/maps), and a rules engine builds an ~18-minute **AimPro** routine aimed at the weakest part of the player's game. Signed-in users get every prescription saved with its date, ready to re-open or re-run.

There is **no stored player data** in this project. The two preset profiles (Soju#679, GummiiiXD#sweet) are just Riot IDs in `server/config.js`; every stat is fetched live at view time.

## Stack

- Node.js 20+, Express, better-sqlite3
- Passwords: salted PBKDF2 (node:crypto); session tokens stored hashed in SQLite
- Front end: plain HTML/CSS/JS in `public/` — no build step
- Email (verification + password reset): Resend API, called server-side only

## Setup

```bash
npm install
cp .env.example .env   # then fill in HENRIKDEV_API_KEY
npm start              # http://localhost:3000
```

Environment (`.env`):

| Variable | Purpose |
|---|---|
| `PORT` | Port to listen on (default 3000) |
| `HENRIKDEV_API_KEY` | HenrikDev API key, used by the server-side stats proxy only. Never sent to clients. Without it, stats lookups return an honest "not configured" error. |
| `DB_PATH` | Optional SQLite path (default `data/app.db`) |
| `RESEND_API_KEY` | Optional fallback. Normally the Resend key is configured in-app (see below). |

## Accounts & verified sign-up

- Email + password sign-up / sign-in / sign-out. The sign-in dialog also carries a quiet "Discord sign-in — coming soon" line — Discord OAuth is a parked, stubbed config block in `server/index.js` and is not active.
- Sign-up creates a **pending** account and emails a single-use verification link (24h expiry) via Resend. Sign-in is blocked while pending, with a resend option and a paste-in code alternative.
- Forgot password emails a single-use reset link (1h expiry); after resetting, the user is signed in.
- The **first account** created in an empty database is the owner and is auto-verified (so the owner can configure email). Accounts that existed before verified sign-up are grandfathered as verified.
- The sign-up form states what the email is for, right under the email field: verification and password resets only — no marketing, no spam, never shared.

### Personal API tokens

- When an account becomes verified (including the auto-verified owner), it is issued a personal API token: `vac_` + 32 random bytes (base64url). Only a SHA-256 hash and the last-4 hint are stored; the plaintext is shown **exactly once**, at issuance.
- The signed-in **API token** section shows whether a token exists (hint + created date + last used), and offers **Regenerate** (old token dies immediately, new plaintext shown once) and **Revoke**. Accounts with no token (e.g. grandfathered ones) get a **Generate** button there instead. Token management requires a signed-in session — a token cannot mint or kill tokens.
- API auth: send `Authorization: Bearer <token>` instead of the session cookie on `GET /api/stats`, `POST /api/prescriptions/generate`, and the saved profile/prescription reads (`GET /api/prescriptions`, `GET /api/prescriptions/:id`, `GET /api/me`). A token authenticates as its owning user only, and each use stamps `last_used_at`. Presenting a wrong or revoked token is a hard **401** — never a silent downgrade to anonymous.

### Email setup (owner only)

The owner sees an **Email setup** screen in the app: paste the Resend API key and a From address once. They are stored server-side (SQLite `app_settings`) and never returned to the client — the screen only shows configured / not configured.

- Default From: `onboarding@resend.dev`. Note Resend only delivers to the account owner's own email address until a sending domain is verified in Resend.
- Email links are built **only** from an app base URL the owner sets on the same screen. With no base URL set, emails carry a paste-in code instead of a link.
- Until a key is configured, sign-up / resend / reset honestly report that the email couldn't be sent yet — nothing is ever fake-sent.

## How stats & prescriptions work

- Endpoints used: HenrikDev account v1 (by name/tag), MMR v2, matches by PUUID (v3, falling back to v4). Responses are normalized across API shapes.
- Aggregates cover the last 10 matches. K/D and HS% use all of them; **ADR and ACS use standard queues only** (competitive / unrated / swiftplay).
- The prescription engine weighs headshot % (placement), ADR (damage), ACS (output) and K/D, picks map-aware drills from the player's top maps, and finishes with a Pro Moment when one matches.
- **AimPro has no per-drill deep links** — only Val Drills (`aimpro.world/aim`) and Target Drills (`aimpro.world/aim/ball`) are linkable. Every step therefore shows the exact drill name + NO. code with a "search this in AimPro" hint.

## Project layout

```
server/
  index.js         Express app, routes, parked Discord config block
  config.js        Preset Riot IDs + regions
  db.js            SQLite schema (users, sessions, profiles, prescriptions, email tokens, settings)
  auth.js          PBKDF2 hashing, hashed session tokens, email tokens
  mailer.js        Resend sending + owner-configured mail settings
  henrik.js        HenrikDev proxy, shape normalization, aggregates
  prescriptions.js Drill catalog + rules engine
public/
  index.html  styles.css  app.js
data/              SQLite database (created on first run, gitignored)
```

Not affiliated with Riot Games. VALORANT is a trademark of Riot Games, Inc.
