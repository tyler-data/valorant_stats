"use strict";

/**
 * Prescription rules engine: turns a player's aggregates into an ~18-minute
 * AimPro routine.
 *
 * AimPro has NO per-drill deep links — only two linkable routes exist:
 *   Val Drills:    https://aimpro.world/aim
 *   Target Drills: https://aimpro.world/aim/ball
 * So every step shows the exact drill name and its NO. code, with a
 * "search this in AimPro" hint. Drill names/codes below are verified.
 */

const VAL_ROUTE = "https://aimpro.world/aim";
const TARGET_ROUTE = "https://aimpro.world/aim/ball";

// Val Drills (pre-aim / site drills). `codes` may carry Easy/Hard variants.
const VAL_DRILLS = [
  { name: "Summit A Main Attack Pre-aim", map: "Summit", kind: "preaim", codes: { Hard: "NO.BA9AF0" } },
  { name: "Summit Mid to A", map: "Summit", kind: "preaim", codes: { Hard: "NO.6C28ED", Easy: "NO.E2770B" } },
  { name: "Corrode B Main Attack Pre-aim", map: "Corrode", kind: "preaim", codes: { Hard: "NO.74984E", Easy: "NO.0E62EF" } },
  { name: "Haven C Site Hold", map: "Haven", kind: "hold", codes: { Hard: "NO.A78C33" } },
  { name: "Haven A Retake Route", map: "Haven", kind: "retake", codes: { Hard: "NO.0552DA", Easy: "NO.89A3A1" } },
  { name: "Lotus DDY C Main Attack Pre-aim", map: "Lotus", kind: "preaim", codes: { Hard: "NO.E141B0", Easy: "NO.CEA517" } },
];

// Pro Moments (pro-play scenario drills).
const PRO_MOMENTS = [
  { name: "Erv: Sheriff 5K in 7 Seconds", map: "Haven", code: "NO.8E3C43" },
  { name: "Face Weijia's Bodyguard", map: "Summit", code: "NO.52FCEE" },
];

// Target Drills — all in the Static category at the Target Drills route.
const TARGET_DRILLS = [
  { name: "Gridshot", tags: ["flick", "warmup"] },
  { name: "Six Targets", tags: ["flick"] },
  { name: "Three Targets", tags: ["flick", "warmup"] },
  { name: "Target Combo", tags: ["damage", "flick"] },
];

function valStep(drill, difficulty, minutes, why) {
  const code = drill.codes[difficulty] || drill.codes.Hard || drill.codes.Easy;
  const diffLabel = drill.codes[difficulty] ? difficulty : Object.keys(drill.codes)[0];
  return {
    kind: "val",
    name: drill.name,
    code,
    difficulty: diffLabel,
    minutes,
    route: VAL_ROUTE,
    hint: `Open Val Drills and search "${drill.name}" (${code}) in AimPro.`,
    why,
  };
}

function targetStep(drill, minutes, why) {
  return {
    kind: "target",
    name: drill.name,
    code: null,
    difficulty: "Static",
    minutes,
    route: TARGET_ROUTE,
    hint: `Open Target Drills and search "${drill.name}" (Static category) in AimPro.`,
    why,
  };
}

function proStep(moment, minutes, why) {
  return {
    kind: "pro",
    name: moment.name,
    code: moment.code,
    difficulty: "Pro Moment",
    minutes,
    route: VAL_ROUTE,
    hint: `Open Val Drills → Pro Moments and search "${moment.name}" (${moment.code}) in AimPro.`,
    why,
  };
}

function topKey(obj) {
  let best = null, bestN = -1;
  for (const [k, n] of Object.entries(obj || {})) if (n > bestN) { best = k; bestN = n; }
  return best;
}

/**
 * @param aggregates output of henrik.computeAggregates
 * @returns prescription object (also what gets stored in the DB)
 */
function buildPrescription(aggregates) {
  const { hsPct, adr, acs, kd } = aggregates;
  const diagnosis = [];
  const focus = [];

  const weakPlacement = hsPct !== null && hsPct < 20;
  const weakDamage = adr !== null && adr < 130;
  const weakOutput = acs !== null && acs < 200;

  if (weakPlacement) {
    diagnosis.push(`Headshot rate is ${hsPct}% — crosshair placement is the biggest lever. Pre-aim routes come first.`);
    focus.push("Crosshair placement");
  }
  if (weakDamage) {
    diagnosis.push(`ADR is ${adr} — damage per round is low. Adding target-drill volume for first-shot accuracy and target switching.`);
    focus.push("Damage output");
  }
  if (weakOutput) {
    diagnosis.push(`ACS is ${acs} — round impact is low. Flick and multi-target work added.`);
    focus.push("Flicks & multi-target");
  }
  if (!diagnosis.length) {
    diagnosis.push("Core numbers are solid — this routine maintains form with harder pre-aim variants and a pro moment finisher.");
    focus.push("Maintenance at Hard difficulty");
  }
  if (kd !== null && kd < 1) {
    diagnosis.push(`K/D is ${kd} — a site-hold drill is included to practice playing your life from cover.`);
  }

  const difficulty = acs !== null && acs >= 220 ? "Hard" : "Easy";
  const topMap = topKey(aggregates.maps);
  const steps = [];

  // 1. Warm-up (3 min)
  steps.push(targetStep(TARGET_DRILLS[0], 3, "Warm-up: get hands moving before map work."));

  // 2. Route drill on the player's most-played map (6 min)
  const used = new Set();
  const preaim =
    VAL_DRILLS.find((d) => d.kind === "preaim" && d.map === topMap) ||
    VAL_DRILLS.find((d) => d.kind === "retake" && d.map === topMap) ||
    VAL_DRILLS.find((d) => d.map === topMap) ||
    VAL_DRILLS.find((d) => d.kind === "preaim" && d.map === "Summit");
  used.add(preaim.name);
  steps.push(valStep(preaim, difficulty, 6,
    weakPlacement ? "Your most-played map's route — drill clearing angles at head height." : "Route drill on your most-played map."));

  // 3. Second drill (5 min): a site hold when K/D is under 1, else another map's route
  const hold = VAL_DRILLS.find((d) => d.kind === "hold" && !used.has(d.name));
  if (kd !== null && kd < 1 && hold) {
    used.add(hold.name);
    steps.push(valStep(hold, "Hard", 5, "Site hold: practice trading from cover instead of wide-swinging."));
  } else {
    const second =
      VAL_DRILLS.find((d) => !used.has(d.name) && d.map !== preaim.map && d.kind === "preaim") ||
      VAL_DRILLS.find((d) => !used.has(d.name));
    used.add(second.name);
    steps.push(valStep(second, difficulty, 5, "Second map route so the placement work transfers."));
  }

  // 4. Target drill finisher for damage/flick (2 min)
  const finisher = weakDamage || weakOutput
    ? TARGET_DRILLS.find((d) => d.name === "Target Combo")
    : TARGET_DRILLS.find((d) => d.name === "Three Targets");
  steps.push(targetStep(finisher, 2, weakDamage || weakOutput ? "Target switching under time pressure — your damage lever." : "Light flick maintenance."));

  // 5. Pro Moment if it matches a map the player actually plays (2 min)
  const pro = PRO_MOMENTS.find((p) => p.map === topMap) ||
    PRO_MOMENTS.find((p) => (aggregates.maps || {})[p.map] > 0);
  if (pro) {
    steps.push(proStep(pro, 2, `Pro moment on ${pro.map}: copy the positioning, not just the aim.`));
  } else {
    // No matching pro moment: extend the pre-aim block instead of padding.
    steps[1].minutes += 2;
  }

  const totalMinutes = steps.reduce((sum, s) => sum + s.minutes, 0);
  return {
    focus,
    diagnosis,
    difficulty,
    totalMinutes,
    steps,
    basedOn: { hsPct, adr, acs, kd, games: aggregates.games, stdGames: aggregates.stdGames },
  };
}

module.exports = { buildPrescription, VAL_ROUTE, TARGET_ROUTE };
