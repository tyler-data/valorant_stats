"use strict";

/**
 * HenrikDev API access — server-side only. The API key comes from the
 * HENRIKDEV_API_KEY environment variable and is never exposed to clients.
 * All stats are fetched live at view time; nothing is cached or stored.
 */

const API_BASE = "https://api.henrikdev.xyz";
const STANDARD_QUEUES = new Set(["competitive", "unrated", "swiftplay"]);

function apiKey() {
  return process.env.HENRIKDEV_API_KEY || "";
}

async function api(path) {
  const key = apiKey();
  if (!key) {
    const err = new Error("Stats are unavailable: this server has no HenrikDev API key configured (HENRIKDEV_API_KEY).");
    err.code = "NO_KEY";
    throw err;
  }
  const res = await fetch(API_BASE + path, { headers: { Authorization: key } });
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON error body */ }
  if (res.status === 404) throw new Error("Player not found. Check the Riot ID spelling and region.");
  if (res.status === 429) throw new Error("The HenrikDev API rate limit was hit — wait a few seconds and try again.");
  if (!res.ok) {
    const msg = body?.errors?.[0]?.message ? ` ${body.errors[0].message}` : "";
    throw new Error(`HenrikDev API error (${res.status}).${msg}`);
  }
  return body;
}

/* ---------- shape normalization (the API has returned a few shapes) ---------- */
const nameOf = (v) => (v == null ? "" : typeof v === "object" ? (v.name ?? v.id ?? "") : String(v));
const queueId = (q) => (q == null ? "" : typeof q === "object" ? (q.id ?? q.name ?? "") : String(q)).toLowerCase();

function playerList(match) {
  const p = match.players;
  if (Array.isArray(p)) return p;
  if (p && Array.isArray(p.all_players)) return p.all_players;
  return [];
}

function damageDealt(stats) {
  if (!stats) return 0;
  if (stats.damage && typeof stats.damage.dealt === "number") return stats.damage.dealt;
  if (typeof stats.damage_made === "number") return stats.damage_made;
  return 0;
}

function teamRounds(match, teamId) {
  const teams = Array.isArray(match.teams) ? match.teams : [];
  const t = teams.find((x) => (x.team_id ?? x.name) === teamId) || teams[0];
  if (!t) return { won: 0, lost: 0, total: 0, wonMatch: false };
  const won = t.rounds?.won ?? t.rounds_won ?? 0;
  const lost = t.rounds?.lost ?? t.rounds_lost ?? 0;
  return { won, lost, total: won + lost, wonMatch: !!t.won };
}

function normalizeMatch(match, puuid) {
  const me = playerList(match).find((p) => p.puuid === puuid);
  if (!me || !me.stats) return null;
  const s = me.stats;
  const teamId = me.team_id ?? me.team;
  const tr = teamRounds(match, teamId);
  return {
    win: tr.wonMatch,
    map: nameOf(match.metadata?.map) || "—",
    agent: nameOf(me.agent) || nameOf(me.character) || "—",
    queue: queueId(match.metadata?.queue) || "custom",
    kills: s.kills || 0,
    deaths: s.deaths || 0,
    assists: s.assists || 0,
    headshots: s.headshots || 0,
    bodyshots: s.bodyshots || 0,
    legshots: s.legshots || 0,
    damageDealt: damageDealt(s),
    score: s.score || 0,
    rounds: tr.total,
    roundsWon: tr.won,
    roundsLost: tr.lost,
    startedAt: match.metadata?.started_at || null,
  };
}

function computeAggregates(rows) {
  const agg = {
    games: rows.length, stdGames: 0, wins: 0,
    kills: 0, deaths: 0, assists: 0, headshots: 0, shots: 0,
    stdDamage: 0, stdScore: 0, stdRounds: 0,
    agents: {}, maps: {},
  };
  for (const r of rows) {
    agg.kills += r.kills; agg.deaths += r.deaths; agg.assists += r.assists;
    agg.headshots += r.headshots;
    agg.shots += r.headshots + r.bodyshots + r.legshots;
    if (r.win) agg.wins++;
    if (STANDARD_QUEUES.has(r.queue)) {
      agg.stdGames++;
      agg.stdDamage += r.damageDealt;
      agg.stdScore += r.score;
      agg.stdRounds += r.rounds;
    }
    agg.agents[r.agent] = (agg.agents[r.agent] || 0) + 1;
    agg.maps[r.map] = (agg.maps[r.map] || 0) + 1;
  }
  agg.kd = agg.deaths ? +(agg.kills / agg.deaths).toFixed(2) : agg.kills;
  agg.hsPct = agg.shots ? Math.round((agg.headshots / agg.shots) * 100) : null;
  agg.adr = agg.stdRounds ? Math.round(agg.stdDamage / agg.stdRounds) : null;
  agg.acs = agg.stdRounds ? Math.round(agg.stdScore / agg.stdRounds) : null;
  agg.winPct = agg.games ? Math.round((agg.wins / agg.games) * 100) : null;
  return agg;
}

/* ---------- combined lookup ---------- */
async function fetchMatches(region, puuid) {
  const attempts = [
    `/valorant/v3/by-puuid/matches/${region}/${puuid}?size=10`,
    `/valorant/v4/by-puuid/matches/${region}/${puuid}?size=10`,
  ];
  let lastErr = null;
  for (const path of attempts) {
    try {
      const body = await api(path);
      if (body && Array.isArray(body.data)) return body.data;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("Could not load matches.");
}

async function getStats(name, tag, region) {
  const accBody = await api(`/valorant/v1/account/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`);
  const account = accBody?.data;
  if (!account?.puuid) throw new Error("Player not found. Check the Riot ID spelling and region.");

  let mmr = null;
  try {
    const mmrBody = await api(`/valorant/v2/mmr/${region}/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`);
    mmr = mmrBody?.data || null;
  } catch { /* unranked / no MMR record — surfaced as Unranked */ }

  const rawMatches = await fetchMatches(region, account.puuid);
  const rows = rawMatches.map((m) => normalizeMatch(m, account.puuid)).filter(Boolean);
  const aggregates = computeAggregates(rows);

  const cd = mmr?.current_data;
  return {
    account: {
      name: account.name,
      tag: account.tag,
      region: account.region,
      accountLevel: account.account_level ?? null,
      cardSmall: account.card?.small || null,
    },
    rank: cd
      ? {
          tier: cd.currenttierpatched || "Unranked",
          rr: cd.ranking_in_tier ?? null,
          image: cd.images?.small || null,
          mmrChangeLastGame: cd.mmr_change_to_last_game ?? null,
        }
      : { tier: "Unranked", rr: null, image: null, mmrChangeLastGame: null },
    aggregates,
    matches: rows,
  };
}

module.exports = { getStats, apiKeyConfigured: () => !!apiKey() };
