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
  endDate: "2027-01-03",
  eventKeys: [al, metal],
  resources: { rareTickets: 130, catFood: 13500 },
  maxStates,
};
const timed = (fn) => { const t = performance.now(); const result = fn(args); return { ms: performance.now() - t, result }; };
timed(referenceOptimize); timed(candidateOptimize);
const refMs=[]; const candMs=[]; let visibleEqual=true;
const visible = r => ({status:r.status,optimalityGuaranteed:r.optimalityGuaranteed,summary:r.summary,route:r.route,groupedRoute:r.groupedRoute,visitedPositions:r.visitedPositions,visitedCells:r.visitedCells});
for(let i=0;i<repeats;i++){
  if(globalThis.gc)globalThis.gc(); const ref=timed(referenceOptimize);
  if(globalThis.gc)globalThis.gc(); const cand=timed(candidateOptimize);
  refMs.push(ref.ms);candMs.push(cand.ms);
  const equal=JSON.stringify(visible(ref.result))===JSON.stringify(visible(cand.result));
  visibleEqual &&= equal;
  console.log(JSON.stringify({round:i+1,referenceMs:+ref.ms.toFixed(2),candidateMs:+cand.ms.toFixed(2),referenceStates:ref.result.statesVisited,candidateStates:cand.result.statesVisited,referenceUber:ref.result.summary?.distinctUber,candidateUber:cand.result.summary?.distinctUber,visibleEqual:equal}));
}
const med=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
console.log(JSON.stringify({maxStates,repeats,referenceMedianMs:+med(refMs).toFixed(2),candidateMedianMs:+med(candMs).toFixed(2),changePercent:+((med(candMs)/med(refMs)-1)*100).toFixed(1),visibleEqual}));
