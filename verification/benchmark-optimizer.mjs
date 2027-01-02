import fs from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { optimizeGachaRoute } from "../src/engine/optimization-engine.js";

const maxStates = Number(process.env.MAX_STATES ?? 100_000);
const repeats = Number(process.env.REPEATS ?? 3);
if (!Number.isSafeInteger(maxStates) || maxStates < 1) {
  throw new Error("MAX_STATES must be a positive safe integer.");
}
if (!Number.isSafeInteger(repeats) || repeats < 1) {
  throw new Error("REPEATS must be a positive safe integer.");
}

const data = JSON.parse(
  fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8")
);
const al = "2027-01-01_1095";
const metal = "2027-01-01_906";
const args = {
  data,
  seed: 445147688,
  startDate: "2027-01-01",
  endDate: "2027-01-03",
  eventKeys: [al, metal],
  resources: { rareTickets: 130, catFood: 13500 },
  maxStates,
  requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`],
};

const samples = [];
const results = [];
for (let i = 0; i < repeats; i += 1) {
  if (globalThis.gc) globalThis.gc();
  const rssBefore = process.memoryUsage().rss;
  const started = performance.now();
  const result = optimizeGachaRoute(args);
  const elapsedMs = performance.now() - started;
  const rssAfter = process.memoryUsage().rss;
  samples.push(elapsedMs);
  results.push({
    status: result.status,
    statesVisited: result.statesVisited,
    statesPruned: result.statesPruned,
    statesMemoized: result.statesMemoized,
    memoHits: result.memoHits,
    transitionsCached: result.transitionsCached,
    transitionCacheHits: result.transitionCacheHits,
    transitionSimulations: result.transitionSimulations,
    routeLength: result.route?.length ?? null,
    distinctLegend: result.summary?.distinctLegend ?? null,
    distinctUber: result.summary?.distinctUber ?? null,
    optimalityGuaranteed: result.optimalityGuaranteed,
    rssBeforeBytes: rssBefore,
    rssAfterBytes: rssAfter,
  });
  console.log(JSON.stringify({ run: i + 1, elapsedMs: Number(elapsedMs.toFixed(2)), ...results.at(-1) }));
}

const sorted = [...samples].sort((a, b) => a - b);
const medianMs = sorted[Math.floor(sorted.length / 2)];
console.log(JSON.stringify({
  benchmark: "BattleCatsSeedAnalyzer optimizer",
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  cpus: os.cpus().length,
  maxStates,
  repeats,
  medianMs: Number(medianMs.toFixed(2)),
  minMs: Number(Math.min(...samples).toFixed(2)),
  maxMs: Number(Math.max(...samples).toFixed(2)),
}));
