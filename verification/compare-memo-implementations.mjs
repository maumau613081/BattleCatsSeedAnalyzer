import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { optimizeGachaRoute as baselineOptimize } from "../src/engine/optimization-engine.baseline.js";
import { optimizeGachaRoute as candidateOptimize } from "../src/engine/optimization-engine.js";

const maxStates = Number(process.env.MAX_STATES ?? 100_000);
const repeats = Number(process.env.REPEATS ?? 3);
const data = JSON.parse(fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8"));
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

const timed = (fn) => {
  const start = performance.now();
  const result = fn(args);
  return { elapsedMs: performance.now() - start, result };
};

// Warm both implementations before measuring.
timed(baselineOptimize);
timed(candidateOptimize);
const baselineTimes = [];
const candidateTimes = [];
let outputEqual = true;

for (let i = 0; i < repeats; i += 1) {
  if (globalThis.gc) globalThis.gc();
  const baseline = timed(baselineOptimize);
  if (globalThis.gc) globalThis.gc();
  const candidate = timed(candidateOptimize);
  baselineTimes.push(baseline.elapsedMs);
  candidateTimes.push(candidate.elapsedMs);
  if (JSON.stringify(baseline.result) !== JSON.stringify(candidate.result)) {
    outputEqual = false;
    fs.writeFileSync(`/tmp/memo-diff-${i + 1}.json`, JSON.stringify({ baseline: baseline.result, candidate: candidate.result }, null, 2));
  }
  console.log(JSON.stringify({
    round: i + 1,
    baselineMs: Number(baseline.elapsedMs.toFixed(2)),
    candidateMs: Number(candidate.elapsedMs.toFixed(2)),
    baselineStates: baseline.result.statesVisited,
    candidateStates: candidate.result.statesVisited,
    outputEqualThisRound: JSON.stringify(baseline.result) === JSON.stringify(candidate.result),
  }));
}
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
console.log(JSON.stringify({
  maxStates,
  repeats,
  baselineMedianMs: Number(median(baselineTimes).toFixed(2)),
  candidateMedianMs: Number(median(candidateTimes).toFixed(2)),
  changePercent: Number(((median(candidateTimes) / median(baselineTimes) - 1) * 100).toFixed(1)),
  outputEqual,
}));
