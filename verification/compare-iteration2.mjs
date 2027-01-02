import fs from "node:fs";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { optimizeGachaRoute as previousOptimize } from "../src/engine/optimization-engine.iteration2.js";
import { optimizeGachaRoute as candidateOptimize } from "../src/engine/optimization-engine.js";

const data = JSON.parse(fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8"));
const al = "2027-01-01_1095";
const metal = "2027-01-01_906";
const maxStates = Number(process.env.MAX_STATES ?? 100000);
const repeats = Number(process.env.REPEATS ?? 5);
const required = process.env.REQUIRED !== "0";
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
const measure = (fn) => {
  const start = performance.now();
  const result = fn(args);
  return { ms: performance.now() - start, result };
};
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const previousTimes = [];
const candidateTimes = [];
const visible = (result) => ({
  status: result.status,
  optimalityGuaranteed: result.optimalityGuaranteed,
  summary: result.summary,
  route: result.route,
  groupedRoute: result.groupedRoute,
  visitedPositions: result.visitedPositions,
  visitedCells: result.visitedCells,
});
for (let i = 0; i < repeats + 1; i += 1) {
  if (globalThis.gc) globalThis.gc();
  const previous = measure(previousOptimize);
  if (globalThis.gc) globalThis.gc();
  const candidate = measure(candidateOptimize);
  if (i > 0) {
    previousTimes.push(previous.ms);
    candidateTimes.push(candidate.ms);
  }
  assert.deepEqual(visible(candidate.result), visible(previous.result), `visible output mismatch round ${i + 1}`);
  console.log(JSON.stringify({
    round: i + 1,
    warmup: i === 0,
    previousMs: +previous.ms.toFixed(2),
    candidateMs: +candidate.ms.toFixed(2),
    previousStates: previous.result.statesVisited,
    candidateStates: candidate.result.statesVisited,
    previousMemoHits: previous.result.memoHits,
    candidateMemoHits: candidate.result.memoHits,
    previousMemoized: previous.result.statesMemoized,
    candidateMemoized: candidate.result.statesMemoized,
    sameVisibleResult: true,
  }));
}
const p = median(previousTimes);
const c = median(candidateTimes);
console.log(JSON.stringify({
  benchmark: "iteration2 vs hashed-state-memo",
  maxStates,
  required,
  repeats,
  previousMedianMs: +p.toFixed(2),
  candidateMedianMs: +c.toFixed(2),
  improvementPercent: +((1 - c / p) * 100).toFixed(1),
  allVisibleResultsIdentical: true,
}));
