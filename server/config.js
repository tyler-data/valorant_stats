"use strict";

// Preset profiles offered to everyone (guests included) as starting points.
// These are ONLY Riot IDs — no stats are stored anywhere in this project.
// Every number the app shows is fetched live from the HenrikDev API at view time.
const PRESETS = [
  { label: "Soju#679", name: "Soju", tag: "679", region: "na" },
  { label: "GummiiiXD#sweet", name: "GummiiiXD", tag: "sweet", region: "na" },
];

const REGIONS = ["na", "eu", "ap", "br", "kr", "latam"];

module.exports = { PRESETS, REGIONS };
