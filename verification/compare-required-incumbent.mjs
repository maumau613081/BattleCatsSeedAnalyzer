import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { optimizeGachaRoute as referenceOptimize } from "./reference/optimization-engine.reference.js";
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
  endDate: "2027-01-01",
  eventKeys: [al, metal],
  resources: { rareTickets: 130, catFood: 13500 },
  maxStates,
  requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`],
};

const run = (fn) => {
  const start = performance.now();
  const result = fn(args);
  return { ms: performance.now() - start, result };
};
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const referenceTimes = [];
const candidateTimes = [];
let referenceQuality = null;
let candidateQuality = null;

// Warm both implementations before paired measurements.
run(referenceOptimize);
run(candidateOptimize);

for (let i = 0; i < repeats; i += 1) {
  if (globalThis.gc) globalThis.gc();
  const reference = run(referenceOptimize);
  if (globalThis.gc) globalThis.gc();
  const candidate = run(candidateOptimize);
  referenceTimes.push(reference.ms);
  candidateTimes.push(candidate.ms);
  referenceQuality = {
    statesVisited: reference.result.statesVisited,
    optimalityGuaranteed: reference.result.optimalityGuaranteed,
    routeActions: reference.result.route?.length ?? 0,
    pullsUsed: reference.result.summary?.pullsUsed ?? 0,
    distinctLegend: reference.result.summary?.distinctLegend ?? 0,
    distinctUber: reference.result.summary?.distinctUber ?? 0,
    remainingResources: reference.result.summary?.remainingResources ?? null,
  };
  candidateQuality = {
    statesVisited: candidate.result.statesVisited,
    optimalityGuaranteed: candidate.result.optimalityGuaranteed,
    routeActions: candidate.result.route?.length ?? 0,
    pullsUsed: candidate.result.summary?.pullsUsed ?? 0,
    distinctLegend: candidate.result.summary?.distinctLegend ?? 0,
    distinctUber: candidate.result.summary?.distinctUber ?? 0,
    remainingResources: candidate.result.summary?.remainingResources ?? null,
  };
  console.log(JSON.stringify({
    round: i + 1,
    referenceMs: Number(reference.ms.toFixed(2)),
    candidateMs: Number(candidate.ms.toFixed(2)),
    referenceQuality,
    candidateQuality,
  }));
}

const referenceMedianMs = median(referenceTimes);
const candidateMedianMs = median(candidateTimes);
console.log(JSON.stringify({
  maxStates,
  repeats,
  referenceMedianMs: Number(referenceMedianMs.toFixed(2)),
  candidateMedianMs: Number(candidateMedianMs.toFixed(2)),
  timeChangePercent: Number(((candidateMedianMs / referenceMedianMs - 1) * 100).toFixed(1)),
  referenceQuality,
  candidateQuality,
  note: "Search did not prove optimality because the configured state limit was reached.",
}));
