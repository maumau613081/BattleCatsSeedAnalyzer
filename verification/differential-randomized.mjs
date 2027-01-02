import assert from "node:assert/strict";
import fs from "node:fs";
import { advanceSeed, RARITY } from "../src/engine/seed-engine.js";
import {
  optimizeGachaRoute as referenceOptimize,
  simulateGachaAction as referenceSimulate,
} from "./reference/optimization-engine.reference.js";
import {
  optimizeGachaRoute as candidateOptimize,
  simulateGachaAction as candidateSimulate,
} from "../src/engine/optimization-engine.js";

const data = JSON.parse(
  fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8")
);

const eventPool = [
  "2027-01-01_1095", // 幼獣アル参戦
  "2027-01-01_906",  // メタルな敵に効果絶大
  "2027-01-01_947",  // 特命機動アクセル
];
const rareIds = Object.entries(data.cats)
  .filter(([, info]) => Number(info?.rarity) === 2)
  .map(([id]) => Number(id));

// Deterministic PRNG: the exact same generated cases run in every CI execution.
let randomState = 0x5EED2027;
function random() {
  randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
  return randomState / 0x1_0000_0000;
}
function pick(items) {
  return items[Math.floor(random() * items.length)];
}

function visibleObjective(result) {
  return {
    status: result.status,
    optimalityGuaranteed: result.optimalityGuaranteed,
    summary: result.summary,
  };
}

function replayAndValidate(result, args, simulate) {
  if (result.status !== "ok") return;

  let nextRaritySeed = advanceSeed(args.seed);
  let lastCat = args.initialLastRollId == null
    ? null
    : {
        id: Number(args.initialLastRollId),
        rarity: Number(data.cats[String(args.initialLastRollId)]?.rarity),
      };
  let origin = { sequence: 1, track: 0 };
  let rareTickets = args.resources.rareTickets;
  let catFood = args.resources.catFood;
  let pullsUsed = 0;
  const legendIds = new Set();
  const uberIds = new Set();
  const requiredVisited = new Set();

  for (const step of result.route) {
    const actionType = step.action === "rare-ticket-single"
      ? "single"
      : step.action === "cat-food-11-draw"
        ? "eleven"
        : step.action === "step-up"
          ? "step-up"
          : null;
    assert.ok(actionType, `Unknown action ${step.action}`);

    if (actionType === "single") {
      assert.ok(rareTickets > 0, "Route overspends rare tickets");
      rareTickets -= 1;
      pullsUsed += 1;
    } else if (actionType === "eleven") {
      assert.ok(catFood >= 1500, "Route overspends cat food on 11-pull");
      catFood -= 1500;
      pullsUsed += 11;
    } else {
      assert.ok(catFood >= 2100, "Route overspends cat food on step-up");
      catFood -= 2100;
      pullsUsed += 15;
    }

    const replay = simulate({
      data,
      eventKey: step.eventKey,
      nextRaritySeed,
      lastCat,
      origin,
      actionType,
    });
    assert.deepEqual(step.draws, replay.draws, "Route draws do not replay exactly");
    assert.equal(step.pullCount, replay.draws.length, "Action pull count mismatch");

    for (const draw of replay.draws) {
      const info = data.cats[String(draw.id)];
      if (info?.rarity === RARITY.LEGEND_RARE) legendIds.add(draw.id);
      if (info?.rarity === RARITY.UBER_RARE) uberIds.add(draw.id);

      for (const key of args.requiredCells ?? []) {
        const [eventKey, sequenceText, track, type] = key.split("|");
        if (
          eventKey === step.eventKey &&
          Number(sequenceText) === Number(draw.sequence) &&
          track === draw.track &&
          (type === "guaranteed") === Boolean(draw.isGuaranteed)
        ) {
          requiredVisited.add(key);
        }
      }
    }

    nextRaritySeed = replay.nextRaritySeed;
    lastCat = replay.nextLastCat;
    origin = replay.nextOrigin;
  }

  assert.equal(requiredVisited.size, new Set(args.requiredCells ?? []).size, "Route misses a required cell");
  assert.equal(pullsUsed, result.summary.pullsUsed, "Summary pull count mismatch");
  assert.equal(rareTickets, result.summary.remainingResources.rareTickets, "Rare-ticket accounting mismatch");
  assert.equal(catFood, result.summary.remainingResources.catFood, "Cat-food accounting mismatch");
  assert.equal(legendIds.size, result.summary.distinctLegend, "Legend count mismatch");
  assert.equal(uberIds.size, result.summary.distinctUber, "Uber count mismatch");
}

const cases = [];
for (let index = 0; index < 100; index += 1) {
  const selected = eventPool.filter(() => random() < 0.62);
  const eventKeys = selected.length > 0 ? selected : [pick(eventPool)];
  const rareTickets = Math.floor(random() * 6);
  const catFood = pick([0, 1500, 2100, 3000, 3600, 4200]);
  const requiredCells = [];
  const requiredMode = Math.floor(random() * 4);

  if (requiredMode === 1 && eventKeys.length > 0) {
    const eventKey = pick(eventKeys);
    requiredCells.push(`${eventKey}|${1 + Math.floor(random() * 4)}|${pick(["A", "B"])}|normal`);
  } else if (requiredMode >= 2 && eventKeys.length > 1) {
    const firstIndex = Math.floor(random() * eventKeys.length);
    let secondIndex = Math.floor(random() * eventKeys.length);
    if (secondIndex === firstIndex) secondIndex = (secondIndex + 1) % eventKeys.length;
    const first = eventKeys[firstIndex];
    const second = eventKeys[secondIndex];
    requiredCells.push(`${first}|${1 + Math.floor(random() * 3)}|${pick(["A", "B"])}|normal`);
    requiredCells.push(`${second}|${1 + Math.floor(random() * 3)}|${pick(["A", "B"])}|normal`);
  }

  const initialLastRollId = random() < 0.25
    ? pick(rareIds)
    : null;

  cases.push({
    name: `random-${String(index + 1).padStart(2, "0")}`,
    args: {
      data,
      seed: Math.floor(random() * 0x1_0000_0000) >>> 0,
      startDate: "2027-01-01",
      endDate: "2027-01-03",
      eventKeys,
      resources: { rareTickets, catFood },
      initialLastRollId,
      maxStates: 100_000,
      requiredCells,
    },
  });
}

let totalStates = 0;
let completeCases = 0;
for (const testCase of cases) {
  const reference = referenceOptimize(testCase.args);
  const candidate = candidateOptimize(testCase.args);

  assert.equal(
    candidate.status,
    reference.status,
    `${testCase.name}: status mismatch`
  );
  assert.equal(
    candidate.optimalityGuaranteed,
    reference.optimalityGuaranteed,
    `${testCase.name}: optimality flag mismatch`
  );

  if (candidate.optimalityGuaranteed) {
    // Different valid action order/date choices can encode the same optimal draw
    // sequence (for example tickets before or after an 11-draw). Compare the
    // complete objective/resource summary, then replay each route independently.
    assert.deepEqual(
      visibleObjective(candidate),
      visibleObjective(reference),
      `${testCase.name}: fully explored objective mismatch`
    );
    completeCases += 1;
  } else if (candidate.status === "ok") {
    assert.ok(Array.isArray(candidate.route), `${testCase.name}: incomplete result has no route array`);
    assert.ok(candidate.summary, `${testCase.name}: incomplete result has no summary`);
  }

  replayAndValidate(candidate, testCase.args, candidateSimulate);
  replayAndValidate(reference, testCase.args, referenceSimulate);
  totalStates += candidate.statesVisited ?? 0;
}

console.log(JSON.stringify({
  test: "deterministic randomized differential optimizer validation",
  cases: cases.length,
  fullyExploredCases: completeCases,
  totalCandidateStates: totalStates,
  maxStatesPerCase: 100_000,
  result: "all cases matched",
}));
