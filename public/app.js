"use strict";

const $ = (id) => document.getElementById(id);
const els = {
  accountArea: $("accountArea"),
  form: $("searchForm"),
  riotId: $("riotId"),
  region: $("region"),
  presetButtons: $("presetButtons"),
  status: $("status"),
  banner: $("banner"),
  results: $("results"),
  cardImg: $("cardImg"),
  playerName: $("playerName"),
  playerSub: $("playerSub"),
  rankBox: $("rankBox"),
  tiles: $("tiles"),
  topAgents: $("topAgents"),
  topMaps: $("topMaps"),
  matchList: $("matchList"),
  generateBtn: $("generateBtn"),
  rxStatus: $("rxStatus"),
  prescription: $("prescription"),
  savedPanel: $("savedPanel"),
  savedList: $("savedList"),
  savedDetail: $("savedDetail"),
  profilePanel: $("profilePanel"),
  profileForm: $("profileForm"),
  profileStatus: $("profileStatus"),
  setupPanel: $("setupPanel"),
  setupState: $("setupState"),
  setupForm: $("setupForm"),
  setupStatus: $("setupStatus"),
  apiTokenPanel: $("apiTokenPanel"),
  apiTokenState: $("apiTokenState"),
  apiTokenReveal: $("apiTokenReveal"),
  apiTokenValue: $("apiTokenValue"),
  apiTokenActions: $("apiTokenActions"),
  apiTokenStatus: $("apiTokenStatus"),
  resetPanel: $("resetPanel"),
  resetForm: $("resetForm"),
  resetStatus: $("resetStatus"),
  authDialog: $("authDialog"),
};

let currentUser = null;
let currentProfile = null;
let currentLookup = null; // { name, tag, region }
let resetToken = null;
/* A freshly issued API token's plaintext, handed over by a sign-up / verify /
 * reset response. Shown exactly once in the API token panel, then dropped. */
let pendingTokenReveal = null;

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status}).`);
    err.body = body;
    err.status = res.status;
    throw err;
  }
  return body;
}

function setStatus(el, msg, kind) {
  el.textContent = msg || "";
  el.className = "status" + (kind ? " " + kind : "");
}

function showBanner(msg, isError) {
  els.banner.hidden = false;
  els.banner.textContent = msg;
  els.banner.style.borderLeftColor = isError ? "var(--red)" : "var(--green)";
}

/* ---------- account area ---------- */
function renderAccount() {
  els.accountArea.textContent = "";
  if (currentUser) {
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = currentUser.email + (currentUser.isOwner ? " (owner)" : "");
    const out = document.createElement("button");
    out.className = "btn btn-ghost btn-small";
    out.textContent = "Sign out";
    out.addEventListener("click", async () => {
      await api("/api/signout", { method: "POST" });
      currentUser = null;
      currentProfile = null;
      renderAccount();
      renderSignedInPanels();
    });
    els.accountArea.append(who, out);
  } else {
    const btn = document.createElement("button");
    btn.className = "btn btn-small";
    btn.textContent = "Sign in";
    btn.addEventListener("click", () => openAuth("signin"));
    els.accountArea.append(btn);
  }
}

function renderSignedInPanels() {
  const signedIn = !!currentUser;
  els.profilePanel.hidden = !signedIn;
  els.savedPanel.hidden = !signedIn;
  els.apiTokenPanel.hidden = !signedIn;
  els.setupPanel.hidden = !(signedIn && currentUser.isOwner);
  if (signedIn) {
    if (currentProfile) {
      $("pName").value = currentProfile.riot_name || "";
      $("pTag").value = currentProfile.riot_tag || "";
      $("pRegion").value = currentProfile.region || "na";
      $("pTracker").value = currentProfile.tracker_link || "";
    }
    loadSaved();
    loadApiToken();
    if (currentUser.isOwner) loadSetup();
  }
}

async function refreshMe() {
  const { user, profile } = await api("/api/me");
  currentUser = user;
  currentProfile = profile;
  renderAccount();
  renderSignedInPanels();
  if (currentUser && pendingTokenReveal) {
    showApiTokenReveal(pendingTokenReveal);
    pendingTokenReveal = null;
  }
}

/* ---------- stats rendering ---------- */
function tile(value, label) {
  const d = document.createElement("div");
  d.className = "tile";
  const v = document.createElement("div"); v.className = "v"; v.textContent = value;
  const k = document.createElement("div"); k.className = "k"; k.textContent = label;
  d.append(v, k);
  return d;
}

function bars(el, obj) {
  el.textContent = "";
  const rows = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (!rows.length) { el.textContent = "No data."; return; }
  const max = rows[0][1];
  for (const [label, n] of rows) {
    const row = document.createElement("div"); row.className = "bar-row";
    const name = document.createElement("div"); name.textContent = label;
    const track = document.createElement("div"); track.className = "bar-track";
    const fill = document.createElement("div"); fill.className = "bar-fill";
    fill.style.width = Math.round((n / max) * 100) + "%";
    track.append(fill);
    const num = document.createElement("div"); num.className = "bar-n"; num.textContent = n;
    row.append(name, track, num);
    el.append(row);
  }
}

function renderStats(stats) {
  const { account, rank, aggregates: agg, matches } = stats;
  els.cardImg.src = account.cardSmall || "";
  els.playerName.textContent = `${account.name}#${account.tag}`;
  els.playerSub.textContent = `Region ${String(account.region || "").toUpperCase()} · Account level ${account.accountLevel ?? "—"}`;

  els.rankBox.textContent = "";
  if (rank.image) {
    const img = document.createElement("img");
    img.src = rank.image; img.alt = ""; img.width = 44; img.height = 44;
    els.rankBox.append(img);
  }
  const tier = document.createElement("div"); tier.className = "tier"; tier.textContent = rank.tier || "Unranked";
  const rr = document.createElement("div"); rr.className = "rr";
  rr.textContent = rank.rr != null ? `${rank.rr} RR` : "";
  els.rankBox.append(tier, rr);

  els.tiles.textContent = "";
  els.tiles.append(
    tile(agg.kd, "K / D"),
    tile(agg.hsPct != null ? agg.hsPct + "%" : "—", "Headshot %"),
    tile(agg.adr != null ? agg.adr : "—", "ADR"),
    tile(agg.acs != null ? agg.acs : "—", "ACS"),
    tile(agg.winPct != null ? agg.winPct + "%" : "—", "Win %"),
    tile(String(agg.games), "Matches"),
  );

  bars(els.topAgents, agg.agents);
  bars(els.topMaps, agg.maps);

  els.matchList.textContent = "";
  for (const m of matches) {
    const row = document.createElement("div"); row.className = "match";
    const wl = document.createElement("div");
    wl.className = "wl " + (m.win ? "win" : "loss");
    wl.textContent = m.win ? "W" : "L";
    const main = document.createElement("div");
    const mm = document.createElement("div"); mm.className = "m-main"; mm.textContent = m.map;
    const ms = document.createElement("div"); ms.className = "m-sub";
    const date = m.startedAt ? new Date(m.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
    ms.textContent = `${m.agent} · ${m.queue}${date ? " · " + date : ""}`;
    main.append(mm, ms);
    const kda = document.createElement("div"); kda.className = "m-kda";
    kda.textContent = `${m.kills} / ${m.deaths} / ${m.assists}`;
    const score = document.createElement("div"); score.className = "m-score";
    score.textContent = `${m.roundsWon} – ${m.roundsLost}`;
    row.append(wl, main, kda, score);
    els.matchList.append(row);
  }

  els.results.hidden = false;
}

async function lookup(name, tag, region) {
  setStatus(els.status, "Fetching live stats…");
  try {
    const stats = await api(`/api/stats?name=${encodeURIComponent(name)}&tag=${encodeURIComponent(tag)}&region=${encodeURIComponent(region)}`);
    currentLookup = { name, tag, region };
    renderStats(stats);
    setStatus(els.status, `Loaded the last ${stats.aggregates.games} matches (${stats.aggregates.stdGames} standard-queue used for ADR/ACS).`, "ok");
    els.prescription.textContent = "";
    setStatus(els.rxStatus, "");
  } catch (e) {
    setStatus(els.status, e.message, "error");
  }
}

els.form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const raw = els.riotId.value.trim();
  const hash = raw.lastIndexOf("#");
  if (hash < 1 || hash === raw.length - 1) {
    setStatus(els.status, "Enter a full Riot ID like Name#TAG.", "error");
    return;
  }
  lookup(raw.slice(0, hash).trim(), raw.slice(hash + 1).trim(), els.region.value);
});

/* ---------- prescriptions ---------- */
function renderPrescription(rx, container) {
  container.textContent = "";
  const focus = document.createElement("p");
  focus.innerHTML = "";
  const strong = document.createElement("strong");
  strong.textContent = `Focus: ${(rx.focus || []).join(" · ") || "General"} — ${rx.totalMinutes} minutes total`;
  focus.append(strong);
  container.append(focus);

  if (rx.diagnosis?.length) {
    const ul = document.createElement("ul");
    ul.className = "rx-diagnosis";
    for (const line of rx.diagnosis) {
      const li = document.createElement("li");
      li.textContent = line;
      ul.append(li);
    }
    container.append(ul);
  }

  const steps = document.createElement("div");
  steps.className = "rx-steps";
  for (const s of rx.steps || []) {
    const step = document.createElement("div");
    step.className = "rx-step";
    const mins = document.createElement("div");
    mins.className = "mins";
    mins.textContent = s.minutes;
    const minsLabel = document.createElement("span");
    minsLabel.textContent = "min";
    mins.append(minsLabel);
    const body = document.createElement("div");
    const nameLine = document.createElement("div");
    nameLine.className = "s-name";
    nameLine.textContent = s.name + " ";
    if (s.code) {
      const code = document.createElement("span");
      code.className = "s-code";
      code.textContent = s.code;
      nameLine.append(code);
    }
    const diff = document.createElement("span");
    diff.className = "muted";
    diff.textContent = ` · ${s.difficulty}`;
    nameLine.append(diff);
    const why = document.createElement("div");
    why.className = "s-why";
    why.textContent = s.why || "";
    const hint = document.createElement("div");
    hint.className = "s-hint muted";
    hint.textContent = s.hint || "";
    body.append(nameLine, why, hint);
    const open = document.createElement("a");
    open.className = "btn btn-small s-open";
    open.href = s.route;
    open.target = "_blank";
    open.rel = "noopener";
    open.textContent = s.kind === "target" ? "Open Target Drills" : "Open Val Drills";
    step.append(mins, body, open);
    steps.append(step);
  }
  container.append(steps);
}

els.generateBtn.addEventListener("click", async () => {
  if (!currentLookup) return;
  setStatus(els.rxStatus, "Building your routine…");
  try {
    const rx = await api("/api/prescriptions/generate", {
      method: "POST",
      body: JSON.stringify(currentLookup),
    });
    renderPrescription(rx, els.prescription);
    setStatus(els.rxStatus, currentUser ? "Saved to your prescriptions." : "Sign in to save prescriptions.", "ok");
    if (currentUser) loadSaved();
  } catch (e) {
    setStatus(els.rxStatus, e.message, "error");
  }
});

async function loadSaved() {
  if (!currentUser) return;
  try {
    const { prescriptions } = await api("/api/prescriptions");
    els.savedList.textContent = "";
    if (!prescriptions.length) {
      els.savedList.textContent = "No prescriptions yet — generate one from a stats lookup.";
      return;
    }
    for (const p of prescriptions) {
      const item = document.createElement("div");
      item.className = "saved-item";
      const label = document.createElement("div");
      label.className = "grow";
      const when = new Date(p.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
      label.textContent = `${p.riotLabel} — ${when} · ${(p.focus || []).join(" · ")}`;
      const openBtn = document.createElement("button");
      openBtn.className = "btn btn-small";
      openBtn.textContent = "Open";
      openBtn.addEventListener("click", async () => {
        const full = await api(`/api/prescriptions/${p.id}`);
        renderPrescription(full, els.savedDetail);
      });
      const rerunBtn = document.createElement("button");
      rerunBtn.className = "btn btn-small";
      rerunBtn.textContent = "Re-run";
      rerunBtn.addEventListener("click", () => {
        const hash = p.riotLabel.lastIndexOf("#");
        const name = p.riotLabel.slice(0, hash);
        const tag = p.riotLabel.slice(hash + 1);
        els.riotId.value = p.riotLabel;
        lookup(name, tag, els.region.value).then(() => els.generateBtn.click());
      });
      item.append(label, openBtn, rerunBtn);
      els.savedList.append(item);
    }
  } catch { /* list is best-effort */ }
}

/* ---------- profile ---------- */
els.profileForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    await api("/api/profile", {
      method: "POST",
      body: JSON.stringify({
        riotName: $("pName").value.trim(),
        riotTag: $("pTag").value.trim(),
        region: $("pRegion").value,
        trackerLink: $("pTracker").value.trim(),
      }),
    });
    setStatus(els.profileStatus, "Profile saved.", "ok");
    await refreshMe();
  } catch (e) {
    setStatus(els.profileStatus, e.message, "error");
  }
});

/* ---------- personal API token ---------- */
function showApiTokenReveal(token) {
  els.apiTokenValue.textContent = token;
  els.apiTokenReveal.hidden = false;
}

async function loadApiToken() {
  if (!currentUser) return;
  try {
    const info = await api("/api/api-token");
    els.apiTokenActions.textContent = "";
    if (info.hasToken) {
      const created = info.createdAt ? new Date(info.createdAt.replace(" ", "T") + "Z").toLocaleDateString(undefined, { dateStyle: "medium" }) : "";
      const used = info.lastUsedAt ? ` · last used ${new Date(info.lastUsedAt.replace(" ", "T") + "Z").toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : " · never used";
      setStatus(els.apiTokenState, `Active token ending in ••••${info.hint}${created ? ` · created ${created}` : ""}${used}`, "ok");
      const regen = document.createElement("button");
      regen.className = "btn";
      regen.type = "button";
      regen.textContent = "Regenerate token";
      regen.addEventListener("click", regenerateApiToken);
      const revoke = document.createElement("button");
      revoke.className = "btn btn-ghost";
      revoke.type = "button";
      revoke.textContent = "Revoke token";
      revoke.addEventListener("click", revokeApiToken);
      els.apiTokenActions.append(regen, revoke);
    } else {
      setStatus(els.apiTokenState, "You don't have an API token yet.");
      const gen = document.createElement("button");
      gen.className = "btn btn-primary";
      gen.type = "button";
      gen.textContent = "Generate API token";
      gen.addEventListener("click", regenerateApiToken);
      els.apiTokenActions.append(gen);
    }
  } catch { /* panel is best-effort */ }
}

async function regenerateApiToken() {
  try {
    const r = await api("/api/api-token/regenerate", { method: "POST" });
    showApiTokenReveal(r.apiToken);
    setStatus(els.apiTokenStatus, "New token created — any previous token no longer works.", "ok");
    loadApiToken();
  } catch (e) {
    setStatus(els.apiTokenStatus, e.message, "error");
  }
}

async function revokeApiToken() {
  try {
    await api("/api/api-token/revoke", { method: "POST" });
    els.apiTokenReveal.hidden = true;
    els.apiTokenValue.textContent = "";
    setStatus(els.apiTokenStatus, "Token revoked — it no longer works.", "ok");
    loadApiToken();
  } catch (e) {
    setStatus(els.apiTokenStatus, e.message, "error");
  }
}

/* ---------- owner email setup ---------- */
async function loadSetup() {
  try {
    const s = await api("/api/setup");
    setStatus(els.setupState,
      s.resendConfigured ? "Email sending is configured." : "Email sending is NOT configured yet — verification and reset emails can't be sent.",
      s.resendConfigured ? "ok" : "error");
    $("sFrom").value = s.from || "";
    $("sBaseUrl").value = s.baseUrl || "";
    $("sFrom").placeholder = s.defaultFrom;
  } catch { /* owner only; ignore */ }
}

els.setupForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const body = {
      from: $("sFrom").value.trim(),
      baseUrl: $("sBaseUrl").value.trim(),
    };
    const key = $("sApiKey").value.trim();
    if (key) body.apiKey = key;
    const r = await api("/api/setup", { method: "POST", body: JSON.stringify(body) });
    $("sApiKey").value = "";
    setStatus(els.setupStatus, r.resendConfigured ? "Saved — email sending is configured." : "Saved — still no API key configured.", r.resendConfigured ? "ok" : "error");
    loadSetup();
  } catch (e) {
    setStatus(els.setupStatus, e.message, "error");
  }
});

$("sClearKey").addEventListener("click", async () => {
  try {
    await api("/api/setup", { method: "POST", body: JSON.stringify({ clearApiKey: true }) });
    setStatus(els.setupStatus, "API key removed.", "ok");
    loadSetup();
  } catch (e) {
    setStatus(els.setupStatus, e.message, "error");
  }
});

/* ---------- auth dialog ---------- */
let authMode = "signin";
const authEls = {
  title: $("authTitle"),
  form: $("authForm"),
  email: $("aEmail"),
  password: $("aPassword"),
  status: $("authStatus"),
  submit: $("authSubmit"),
  toggle: $("authToggle"),
  pendingBox: $("pendingBox"),
  pendingMsg: $("pendingMsg"),
};

function openAuth(mode) {
  authMode = mode;
  authEls.title.textContent = mode === "signup" ? "Create your account" : "Sign in";
  authEls.submit.textContent = mode === "signup" ? "Sign up" : "Sign in";
  authEls.toggle.textContent = mode === "signup" ? "Already have an account? Sign in" : "Need an account? Sign up";
  // The what-we-use-your-email-for line is part of account creation only.
  $("emailPurpose").hidden = mode !== "signup";
  authEls.pendingBox.hidden = true;
  setStatus(authEls.status, "");
  if (typeof els.authDialog.showModal === "function") els.authDialog.showModal();
}

$("authClose").addEventListener("click", () => els.authDialog.close());
authEls.toggle.addEventListener("click", () => openAuth(authMode === "signin" ? "signup" : "signin"));

authEls.form.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const email = authEls.email.value.trim();
  const password = authEls.password.value;
  setStatus(authEls.status, "Working…");
  try {
    if (authMode === "signup") {
      const r = await api("/api/signup", { method: "POST", body: JSON.stringify({ email, password }) });
      if (r.needsVerification) {
        authEls.pendingBox.hidden = false;
        authEls.pendingMsg.textContent = r.emailSent
          ? "Check your email to verify your account before signing in."
          : "Account created, but the verification email couldn't be sent yet — email sending isn't configured on this server. You can request another email below once it's set up.";
        setStatus(authEls.status, "");
      } else {
        // Owner sign-up: verified immediately, API token issued with the account.
        if (r.apiToken) pendingTokenReveal = r.apiToken;
        els.authDialog.close();
        await refreshMe();
        showBanner("Welcome — you're signed in. Your API token is shown once in the API token section below.");
      }
    } else {
      const r = await api("/api/signin", { method: "POST", body: JSON.stringify({ email, password }) });
      els.authDialog.close();
      await refreshMe();
      showBanner(`Signed in as ${r.user.email}.`);
    }
  } catch (e) {
    if (e.body?.needsVerification) {
      authEls.pendingBox.hidden = false;
      authEls.pendingMsg.textContent = e.body.error;
    }
    setStatus(authEls.status, e.message, "error");
  }
});

$("resendBtn").addEventListener("click", async () => {
  const email = authEls.email.value.trim();
  const status = $("codeStatus");
  try {
    const r = await api("/api/resend-verification", { method: "POST", body: JSON.stringify({ email }) });
    if (r.alreadyVerified) setStatus(status, "That account is already verified — you can sign in.", "ok");
    else if (r.emailSent) setStatus(status, "Verification email sent.", "ok");
    else setStatus(status, "Couldn't send yet — email sending isn't configured on this server.", "error");
  } catch (e) {
    setStatus(status, e.message, "error");
  }
});

$("codeForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const status = $("codeStatus");
  try {
    const r = await api("/api/verify-code", {
      method: "POST",
      body: JSON.stringify({ email: authEls.email.value.trim(), code: $("aCode").value.trim() }),
    });
    if (r.apiToken) pendingTokenReveal = r.apiToken;
    els.authDialog.close();
    await refreshMe();
    showBanner("Email verified — you're signed in. Your API token is shown once in the API token section below.");
  } catch (e) {
    setStatus(status, e.message, "error");
  }
});

$("forgotBtn").addEventListener("click", () => {
  const f = $("forgotForm");
  f.hidden = !f.hidden;
  $("fEmail").value = authEls.email.value;
});

$("forgotForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const status = $("forgotStatus");
  try {
    const r = await api("/api/forgot", { method: "POST", body: JSON.stringify({ email: $("fEmail").value.trim() }) });
    if (r.emailSent) setStatus(status, "Reset link sent — check your email.", "ok");
    else if (!r.resendConfigured) setStatus(status, "Couldn't send — email sending isn't configured on this server.", "error");
    else setStatus(status, "If an account exists for that email, a reset link is on its way.", "ok");
  } catch (e) {
    setStatus(status, e.message, "error");
  }
});

/* ---------- password reset landing ---------- */
function initReset() {
  const params = new URLSearchParams(location.search);
  if (params.get("verified") === "1") {
    showBanner("Email verified — you're signed in.");
    // The /verify redirect parked the new API token in a one-time cookie;
    // claim it now and show it once in the API token panel.
    if (currentUser) {
      api("/api/api-token/reveal", { method: "GET" })
        .then((r) => { if (r.apiToken) showApiTokenReveal(r.apiToken); })
        .catch(() => { /* nothing parked — nothing to show */ });
    }
  }
  if (params.get("verify_error") === "1") showBanner("That verification link is invalid or expired. Sign in and use Resend verification to get a new one.", true);
  const token = params.get("reset");
  if (token !== null && token !== undefined) {
    resetToken = token || null;
    els.resetPanel.hidden = false;
    $("resetEmailField").hidden = !!resetToken;
    $("resetCodeField").hidden = !!resetToken;
    if (!resetToken) showBanner("That reset link looks incomplete — paste the code from the email instead.", true);
  }
}

els.resetForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const body = { password: $("resetPassword").value };
  if (resetToken) body.token = resetToken;
  else {
    body.email = $("resetEmail").value.trim();
    body.code = $("resetCode").value.trim();
  }
  try {
    const r = await api("/api/reset-password", { method: "POST", body: JSON.stringify(body) });
    if (r.apiToken) pendingTokenReveal = r.apiToken;
    els.resetPanel.hidden = true;
    await refreshMe();
    showBanner(r.apiToken
      ? "Password reset — you're signed in. Your API token is shown once in the API token section below."
      : "Password reset — you're signed in.");
  } catch (e) {
    setStatus(els.resetStatus, e.message, "error");
  }
});

/* ---------- init ---------- */
(async function init() {
  try {
    const cfg = await api("/api/config");
    for (const sel of [els.region, $("pRegion")]) {
      sel.textContent = "";
      for (const r of cfg.regions) {
        const opt = document.createElement("option");
        opt.value = r;
        opt.textContent = r.toUpperCase();
        sel.append(opt);
      }
      sel.value = "na";
    }
    for (const p of cfg.presets) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-small";
      b.textContent = p.label;
      b.addEventListener("click", () => {
        els.riotId.value = p.label;
        els.region.value = p.region;
        lookup(p.name, p.tag, p.region);
      });
      els.presetButtons.append(b);
    }
    if (currentProfile) { /* filled in refreshMe */ }
  } catch { /* config is best-effort */ }

  // If the signed-in user has a saved profile, prefill the search box.
  await refreshMe();
  if (currentProfile) {
    els.riotId.value = `${currentProfile.riot_name}#${currentProfile.riot_tag}`;
    els.region.value = currentProfile.region || "na";
  }
  initReset();
})();
