import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { optimizeGachaRoute } from "../src/engine/optimization-engine.js";
const maxStates = Number(process.env.MAX_STATES ?? 100_000);
const data = JSON.parse(fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8"));
const al = "2027-01-01_1095";
const metal = "2027-01-01_906";
const args = {
  data, seed: 445147688,
  startDate: "2027-01-01", endDate: "2027-01-01",
  eventKeys: [al, metal],
  resources: { rareTickets: 130, catFood: 13500 },
  maxStates,
  requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`],
};
const started = performance.now();
const result = optimizeGachaRoute(args);
const elapsedMs = performance.now() - started;
console.log(JSON.stringify({
  elapsedMs: Number(elapsedMs.toFixed(2)),
  status: result.status,
  statesVisited: result.statesVisited,
  statesPruned: result.statesPruned,
  statesMemoized: result.statesMemoized,
  memoHits: result.memoHits,
  routeLength: result.route?.length ?? 0,
  pullsUsed: result.summary?.pullsUsed ?? null,
  distinctLegend: result.summary?.distinctLegend ?? null,
  distinctUber: result.summary?.distinctUber ?? null,
  requiredCellsCount: result.requiredCellsCount,
  optimalityGuaranteed: result.optimalityGuaranteed,
  remainingResources: result.summary?.remainingResources ?? null,
}));
