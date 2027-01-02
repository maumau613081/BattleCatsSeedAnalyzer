import assert from "node:assert/strict";
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { optimizeGachaRoute as before } from "./reference/optimization-engine.iteration3-before-rust.js";
import { optimizeGachaRoute as after } from "../src/engine/optimization-engine.js";

const data = JSON.parse(fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8"));
const al = "2027-01-01_1095";
const metal = "2027-01-01_906";
const cases = [
  {
    name: "complete-small-cross-banner",
    args: {
      data, seed: 445147688, startDate: "2027-01-01", endDate: "2027-01-03",
      eventKeys: [al, metal], resources: { rareTickets: 20, catFood: 4200 },
      maxStates: 200_000,
      requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`],
    },
  },
  {
    name: "screen-case-partial",
    args: {
      data, seed: 445147688, startDate: "2027-01-01", endDate: "2027-01-03",
      eventKeys: [al, metal], resources: { rareTickets: 130, catFood: 13500 },
      maxStates: 100_000,
      requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`],
    },
  },
  {
    name: "no-required-partial",
    args: {
      data, seed: 445147688, startDate: "2027-01-01", endDate: "2027-01-03",
      eventKeys: [al, metal], resources: { rareTickets: 130, catFood: 13500 },
      maxStates: 100_000,
    },
  },
];

function visible(result) {
  return {
    status: result.status,
    optimalityGuaranteed: result.optimalityGuaranteed,
    summary: result.summary,
    route: result.route,
    groupedRoute: result.groupedRoute,
    requiredCellsCount: result.requiredCellsCount,
  };
}

for (const { name, args } of cases) {
  before(args);
  after(args);
  const beforeTimes = [];
  const afterTimes = [];
  let equal = true;
  let beforeResult;
  let afterResult;
  for (let run = 0; run < 3; run += 1) {
    let t = performance.now();
    beforeResult = before(args);
    beforeTimes.push(performance.now() - t);
    t = performance.now();
    afterResult = after(args);
    afterTimes.push(performance.now() - t);
    equal &&= JSON.stringify(visible(beforeResult)) === JSON.stringify(visible(afterResult));
  }
  assert.ok(equal, `${name}: visible output changed`);
  const median = values => [...values].sort((a, b) => a - b)[1];
  console.log(JSON.stringify({
    name,
    visibleOutputEqual: equal,
    oldMedianMs: Number(median(beforeTimes).toFixed(2)),
    correctedMedianMs: Number(median(afterTimes).toFixed(2)),
    oldStates: beforeResult.statesVisited,
    correctedStates: afterResult.statesVisited,
    oldMemo: beforeResult.statesMemoized,
    correctedMemo: afterResult.statesMemoized,
    optimalityGuaranteed: afterResult.optimalityGuaranteed,
    oldTimesMs: beforeTimes.map(x => Number(x.toFixed(2))),
    correctedTimesMs: afterTimes.map(x => Number(x.toFixed(2))),
  }));
}

console.log("PASS popcount correction preserved visible results in all comparison cases");
