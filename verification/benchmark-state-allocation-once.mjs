import fs from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { optimizeGachaRoute as previousOptimize } from "./reference/optimization-engine.iteration2.js";
import { optimizeGachaRoute as candidateOptimize } from "../src/engine/optimization-engine.js";

const data = JSON.parse(fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8"));
const al = "2027-01-01_1095";
const metal = "2027-01-01_906";
const maxStates = Number(process.env.MAX_STATES ?? 250000);
const required = process.env.REQUIRED !== "0";
const version = process.env.ENGINE_VERSION ?? "candidate";
const optimizer = version === "previous" ? previousOptimize : candidateOptimize;
const args = {
  data,
  seed: 445147688,
  startDate: "2027-01-01",
  endDate: "2027-01-03",
  eventKeys: [al, metal],
  resources: { rareTickets: 130, catFood: 13500 },
  maxStates,
  ...(required ? { requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`] } : {}),
};

// Warm up the selected implementation, then measure one isolated run.
optimizer(args);
if (globalThis.gc) globalThis.gc();
const before = process.memoryUsage();
const started = performance.now();
const result = optimizer(args);
const elapsedMs = performance.now() - started;
const after = process.memoryUsage();
const visible = {
  status: result.status,
  optimalityGuaranteed: result.optimalityGuaranteed,
  summary: result.summary,
  route: result.route,
  groupedRoute: result.groupedRoute,
  visitedPositions: result.visitedPositions,
  visitedCells: result.visitedCells,
};
const resultHash = createHash("sha256").update(JSON.stringify(visible)).digest("hex");
console.log(JSON.stringify({
  version,
  elapsedMs: Number(elapsedMs.toFixed(2)),
  resultHash,
  statesVisited: result.statesVisited,
  statesMemoized: result.statesMemoized,
  memoHits: result.memoHits,
  rssBeforeMiB: Number((before.rss / 1024 / 1024).toFixed(1)),
  rssAfterMiB: Number((after.rss / 1024 / 1024).toFixed(1)),
  heapBeforeMiB: Number((before.heapUsed / 1024 / 1024).toFixed(1)),
  heapAfterMiB: Number((after.heapUsed / 1024 / 1024).toFixed(1)),
}));
