import assert from "node:assert/strict";
import fs from "node:fs";
import { advanceSeed, RARITY } from "../src/engine/seed-engine.js";
import {
  optimizeGachaRoute,
  simulateGachaAction,
} from "../src/engine/optimization-engine.js";

const data = JSON.parse(
  fs.readFileSync(
    new URL("../public/data/gacha-jp.json", import.meta.url),
    "utf8"
  )
);

const al = "2027-01-01_1095";
const metal = "2027-01-01_906";

function verifyRoute(catFood) {
  const args = {
    data,
    seed: 445147688,
    startDate: "2027-01-01",
    endDate: "2027-01-03",
    eventKeys: [al, metal],
    resources: {
      rareTickets: 20,
      catFood,
    },
    maxStates: 200_000,
    requiredCells: [
      `${al}|1|A|normal`,
      `${metal}|2|A|normal`,
    ],
  };

  const result = optimizeGachaRoute(args);

  assert.equal(result.status, "ok", "A feasible 20-ticket route must be found");
  assert.equal(result.optimalityGuaranteed, true, "This bounded regression case should finish completely");
  assert.equal(result.requiredCellsCount, 2);
  assert.ok(result.statesVisited < args.maxStates, "The regression case must not hit its state limit");

  let nextRaritySeed = advanceSeed(args.seed);
  let lastCat = null;
  let origin = { sequence: 1, track: 0 };
  let rareTickets = args.resources.rareTickets;
  let remainingCatFood = args.resources.catFood;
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

    assert.ok(actionType, `Unknown route action: ${step.action}`);

    if (actionType === "single") {
      assert.ok(rareTickets > 0, "Route spends more rare tickets than owned");
      rareTickets -= 1;
      pullsUsed += 1;
    } else if (actionType === "eleven") {
      assert.ok(remainingCatFood >= 1500, "Route spends more cat food than owned");
      remainingCatFood -= 1500;
      pullsUsed += 11;
    } else {
      assert.ok(remainingCatFood >= 2100, "Route spends more cat food than owned");
      remainingCatFood -= 2100;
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

    assert.deepEqual(
      step.draws,
      replay.draws,
      `Draw replay mismatch at ${step.eventKey}/${step.action}`
    );
    assert.equal(step.pullCount, replay.draws.length, "Pull count differs from replayed draws");

    for (const draw of replay.draws) {
      const info = data.cats[String(draw.id)];
      if (info?.rarity === RARITY.LEGEND_RARE) legendIds.add(draw.id);
      if (info?.rarity === RARITY.UBER_RARE) uberIds.add(draw.id);

      if (step.eventKey === al && draw.position === "1A") {
        visitedRequired.add(`${al}|1|A|normal`);
      }
      if (step.eventKey === metal && draw.position === "2A") {
        visitedRequired.add(`${metal}|2|A|normal`);
      }
    }

    nextRaritySeed = replay.nextRaritySeed;
    lastCat = replay.nextLastCat;
    origin = replay.nextOrigin;
  }

  assert.equal(visitedRequired.size, 2, "Both required cells must be visited");
  assert.equal(pullsUsed, result.summary.pullsUsed, "Pull count summary mismatch");
  assert.equal(rareTickets, result.summary.remainingResources.rareTickets, "Rare-ticket accounting mismatch");
  assert.equal(remainingCatFood, result.summary.remainingResources.catFood, "Cat-food accounting mismatch");
  assert.equal(legendIds.size, result.summary.distinctLegend, "Legend count mismatch");
  assert.equal(uberIds.size, result.summary.distinctUber, "Uber count mismatch");

  console.log(JSON.stringify({
    test: `20 rare tickets + ${catFood.toLocaleString("en-US")} cat food, Al 1-A + Metal 2-A`,
    status: result.status,
    optimalityGuaranteed: result.optimalityGuaranteed,
    statesVisited: result.statesVisited,
    routeActions: result.route.length,
    pullsUsed,
    distinctLegend: legendIds.size,
    distinctUber: uberIds.size,
    remainingRareTickets: rareTickets,
    remainingCatFood,
    requiredCellsVerified: visitedRequired.size,
    routeReplay: "passed",
    resourceAccounting: "passed",
    uniqueCharacterCounts: "passed",
  }));
}

// Test tickets alone and tickets combined with step-up-capable cat-food resources.
verifyRoute(0);
verifyRoute(4200);
