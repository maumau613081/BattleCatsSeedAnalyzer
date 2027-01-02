import assert from "node:assert/strict";
import fs from "node:fs";
import { optimizeGachaRoute } from "../src/engine/optimization-engine.js";

const data = JSON.parse(
  fs.readFileSync(new URL("../public/data/gacha-jp.json", import.meta.url), "utf8")
);

const al = "2027-01-01_1095";
const metal = "2027-01-01_906";
const axel = "2027-01-01_947";

function run(requiredCells, eventKeys) {
  return optimizeGachaRoute({
    data,
    seed: 445147688,
    startDate: "2027-01-01",
    endDate: "2027-01-03",
    eventKeys,
    resources: { rareTickets: 2, catFood: 0 },
    maxStates: 1,
    requiredCells,
  });
}

const cases = [
  {
    name: "幼獣アル1-Aとメタル1-A（同じローカル座標・異なるイベント）",
    events: [al, metal],
    cells: [`${al}|1|A|normal`, `${metal}|1|A|normal`],
  },
  {
    name: "幼獣アル1-A・アクセル1-A・メタル1-A（3イベント）",
    events: [al, axel, metal],
    cells: [
      `${al}|1|A|normal`,
      `${axel}|1|A|normal`,
      `${metal}|1|A|normal`,
    ],
  },
  {
    name: "同一必須セルの重複指定",
    events: [al],
    cells: [`${al}|1|A|normal`, `${al}|1|A|normal`],
  },
];

for (const testCase of cases) {
  const result = run(testCase.cells, testCase.events);
  assert.notEqual(
    result.status,
    "required-cells-conflict",
    `${testCase.name}: ローカル座標だけでイベント間衝突と判定してはいけません。`
  );
  console.log(
    `PASS ${testCase.name}: status=${result.status}, statesVisited=${result.statesVisited ?? 0}`
  );
}

const sameLocalPosition = run(cases[0].cells, cases[0].events);
assert.equal(sameLocalPosition.status, "search-incomplete");
assert.equal(sameLocalPosition.optimalityGuaranteed, false);
console.log("PASS 探索上限時に不可能と断定せず、search-incompleteを返す");

const routeResult = optimizeGachaRoute({
  data,
  seed: 445147688,
  startDate: "2027-01-01",
  endDate: "2027-01-03",
  eventKeys: [al, metal],
  resources: { rareTickets: 130, catFood: 13500 },
  maxStates: 100_000,
  requiredCells: [`${al}|1|A|normal`, `${metal}|2|A|normal`],
});
assert.equal(routeResult.status, "ok");
assert.equal(routeResult.optimalityGuaranteed, false);
assert.ok(routeResult.route.some((step) =>
  step.eventKey === al && step.draws.some((draw) => draw.cell === "1A")
));
assert.ok(routeResult.route.some((step) =>
  step.eventKey === metal && step.draws.some((draw) => draw.cell === "2A")
));
console.log("PASS Seed 445147688で幼獣アル1-Aとメタル2-Aを同時に含む実行可能ルートを発見（最適性は未保証）");
