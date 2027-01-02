import fs from "node:fs";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { advanceSeed, RARITY } from "../src/engine/seed-engine.js";
import { optimizeGachaRoute, simulateGachaAction } from "../src/engine/optimization-engine.js";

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
  maxStates: Number(process.env.MAX_STATES ?? 1_000_000),
  requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`],
};

const startedAt = performance.now();
const result = optimizeGachaRoute(args);
const elapsedMs = performance.now() - startedAt;
assert.equal(result.status, "ok");
assert.equal(result.requiredCellsCount, 2);

let nextRaritySeed = advanceSeed(args.seed);
let lastCat = null;
let origin = { sequence: 1, track: 0 };
let rareTickets = args.resources.rareTickets;
let catFood = args.resources.catFood;
let pullsUsed = 0;
const legendIds = new Set();
const uberIds = new Set();
const visitedRequired = new Set();

for (const step of result.route) {
  const actionType = step.action === "rare-ticket-single"
    ? "single"
    : step.action === "cat-food-11-draw"
      ? "eleven"
      : step.action === "step-up"
        ? "step-up"
        : null;
  assert.ok(actionType, `Unknown action: ${step.action}`);

  if (actionType === "single") {
    assert.ok(rareTickets > 0, "Route spends more rare tickets than owned");
    rareTickets -= 1;
    pullsUsed += 1;
  } else if (actionType === "eleven") {
    assert.ok(catFood >= 1500, "Route spends more cat food than owned");
    catFood -= 1500;
    pullsUsed += 11;
  } else {
    assert.ok(catFood >= 2100, "Route spends more cat food than owned");
    catFood -= 2100;
    pullsUsed += 15;
  }

  const replay = simulateGachaAction({
    data,
    eventKey: step.eventKey,
    nextRaritySeed,
    lastCat,
    origin,
    actionType,
  });
  assert.deepEqual(step.draws, replay.draws, `Draw replay mismatch at ${step.eventKey}/${step.action}`);
  assert.equal(step.pullCount, replay.draws.length, "Pull count differs from actual draws");

  for (const draw of replay.draws) {
    const info = data.cats[String(draw.id)];
    if (info?.rarity === RARITY.LEGEND_RARE) legendIds.add(draw.id);
    if (info?.rarity === RARITY.UBER_RARE) uberIds.add(draw.id);
    if (step.eventKey === al && draw.position === "1A") visitedRequired.add(`${al}|1|A|normal`);
    if (step.eventKey === metal && draw.position === "2A") visitedRequired.add(`${metal}|2|A|normal`);
  }

  nextRaritySeed = replay.nextRaritySeed;
  lastCat = replay.nextLastCat;
  origin = replay.nextOrigin;
}

assert.equal(visitedRequired.size, 2, "Not all required cells were visited");
assert.equal(pullsUsed, result.summary.pullsUsed, "Summary pull count mismatch");
assert.equal(rareTickets, result.summary.remainingResources.rareTickets, "Rare ticket accounting mismatch");
assert.equal(catFood, result.summary.remainingResources.catFood, "Cat food accounting mismatch");
assert.equal(legendIds.size, result.summary.distinctLegend, "Legend type count mismatch");
assert.equal(uberIds.size, result.summary.distinctUber, "Uber type count mismatch");

console.log(JSON.stringify({
  elapsedMs: Number(elapsedMs.toFixed(2)),
  status: result.status,
  optimalityGuaranteed: result.optimalityGuaranteed,
  statesVisited: result.statesVisited,
  routeActions: result.route.length,
  pullsUsed,
  distinctLegend: legendIds.size,
  distinctUber: uberIds.size,
  remainingRareTickets: rareTickets,
  remainingCatFood: catFood,
  requiredCellsVerified: visitedRequired.size,
  routeReplay: "passed",
  resourceAccounting: "passed",
  uniqueCharacterCounts: "passed",
}));
