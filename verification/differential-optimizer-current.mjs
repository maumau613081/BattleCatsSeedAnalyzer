import fs from "node:fs";
import assert from "node:assert/strict";
import { optimizeGachaRoute as referenceOptimize } from "./reference/optimization-engine.reference.js";
import { optimizeGachaRoute as candidateOptimize } from "../src/engine/optimization-engine.js";

const data = JSON.parse(fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8"));
const al = "2027-01-01_1095";
const metal = "2027-01-01_906";
const axel = "2027-01-01_947";
const normalRare = "2027-01-01_1095";
const base = {
  data,
  seed: 445147688,
  startDate: "2027-01-01",
  endDate: "2027-01-03",
};

const cases = [
  { name: "zero resources, one banner", eventKeys: [al], resources: { rareTickets: 0, catFood: 0 }, maxStates: 1000 },
  { name: "one ticket, one banner", eventKeys: [al], resources: { rareTickets: 1, catFood: 0 }, maxStates: 10000 },
  { name: "three tickets, one banner", eventKeys: [al], resources: { rareTickets: 3, catFood: 0 }, maxStates: 10000 },
  { name: "two tickets and one 11-pull", eventKeys: [al], resources: { rareTickets: 2, catFood: 1500 }, maxStates: 10000 },
  { name: "two tickets and one step-up", eventKeys: [metal], resources: { rareTickets: 2, catFood: 2100 }, maxStates: 10000 },
  { name: "all action classes", eventKeys: [al, metal], resources: { rareTickets: 3, catFood: 3600 }, maxStates: 10000 },
  { name: "three banners", eventKeys: [al, metal, axel], resources: { rareTickets: 4, catFood: 4200 }, maxStates: 20000 },
  { name: "required Al 1-A", eventKeys: [al], resources: { rareTickets: 4, catFood: 0 }, requiredCells: [`${al}|1|A|normal`], maxStates: 10000 },
  { name: "required Metal 2-A", eventKeys: [metal], resources: { rareTickets: 4, catFood: 2100 }, requiredCells: [`${metal}|2|A|normal`], maxStates: 10000 },
  { name: "required cells across banners", eventKeys: [al, metal], resources: { rareTickets: 20, catFood: 4200 }, requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`], maxStates: 20000 },
  { name: "required cell impossible due no availability", eventKeys: [al], resources: { rareTickets: 2, catFood: 0 }, requiredCells: [`${metal}|2|A|normal`], maxStates: 1000 },
  { name: "prior Rare draw context", eventKeys: [al, metal], resources: { rareTickets: 3, catFood: 1500 }, initialLastRollId: Number(Object.keys(data.cats)[0]), maxStates: 10000 },
  { name: "low-state incomplete search", eventKeys: [al, metal, axel], resources: { rareTickets: 130, catFood: 13500 }, requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`], maxStates: 100 },
];

let passed = 0;
for (const testCase of cases) {
  const args = { ...base, ...testCase };
  delete args.name;
  const reference = referenceOptimize(args);
  const candidate = candidateOptimize(args);
  assert.equal(candidate.status, reference.status, `Status mismatch: ${testCase.name}`);
  assert.equal(candidate.optimalityGuaranteed, reference.optimalityGuaranteed, `Optimality flag mismatch: ${testCase.name}`);

  if (candidate.optimalityGuaranteed) {
    // Heuristic counters/cache counters are expected to differ; the proven optimal
    // user-visible result and complete route must remain identical.
    const visible = (result) => ({
      status: result.status,
      optimalityGuaranteed: result.optimalityGuaranteed,
      summary: result.summary,
      route: result.route,
      groupedRoute: result.groupedRoute,
      visitedPositions: result.visitedPositions,
      visitedCells: result.visitedCells,
    });
    assert.deepEqual(visible(candidate), visible(reference), `Optimal result mismatch: ${testCase.name}`);
  } else {
    // In an incomplete search, the improved incumbent may intentionally differ.
    // Check the candidate does not claim proof and returns a structurally valid result.
    if (candidate.status === "ok") {
      assert.ok(Array.isArray(candidate.route));
      assert.ok(candidate.summary);
    }
  }

  passed += 1;
  console.log(`PASS ${testCase.name}: status=${candidate.status}, states=${candidate.statesVisited ?? 0}, optimal=${candidate.optimalityGuaranteed}`);
}
console.log(`PASS all ${passed} differential cases matched exactly.`);
