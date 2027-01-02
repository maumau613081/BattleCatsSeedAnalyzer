import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const maxStates = Number(process.env.MAX_STATES ?? 250000);
const repeats = Number(process.env.REPEATS ?? 3);
const required = process.env.REQUIRED !== "0";
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function run(version) {
  const child = spawnSync(
    process.execPath,
    ["--expose-gc", "verification/benchmark-state-allocation-once.mjs"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        ENGINE_VERSION: version,
        MAX_STATES: String(maxStates),
        REQUIRED: required ? "1" : "0",
      },
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  if (child.status !== 0) {
    throw new Error(`${version} benchmark failed:\n${child.stderr}\n${child.stdout}`);
  }
  const line = child.stdout.trim().split(/\r?\n/).at(-1);
  return JSON.parse(line);
}

const previousTimes = [];
const candidateTimes = [];
const previousRss = [];
const candidateRss = [];
for (let round = 1; round <= repeats; round += 1) {
  const previous = run("previous");
  const candidate = run("candidate");
  assert.equal(candidate.resultHash, previous.resultHash, `Visible result mismatch at round ${round}`);
  assert.equal(candidate.statesVisited, previous.statesVisited, `State count mismatch at round ${round}`);
  previousTimes.push(previous.elapsedMs);
  candidateTimes.push(candidate.elapsedMs);
  previousRss.push(previous.rssAfterMiB);
  candidateRss.push(candidate.rssAfterMiB);
  console.log(JSON.stringify({
    round,
    previousMs: previous.elapsedMs,
    candidateMs: candidate.elapsedMs,
    previousRssAfterMiB: previous.rssAfterMiB,
    candidateRssAfterMiB: candidate.rssAfterMiB,
    previousHeapAfterMiB: previous.heapAfterMiB,
    candidateHeapAfterMiB: candidate.heapAfterMiB,
    statesVisited: candidate.statesVisited,
    statesMemoized: candidate.statesMemoized,
    memoHits: candidate.memoHits,
    visibleResultIdentical: true,
  }));
}
const previousMedianMs = median(previousTimes);
const candidateMedianMs = median(candidateTimes);
console.log(JSON.stringify({
  benchmark: "iteration2 vs iteration3 collectCharactersInto",
  node: process.version,
  maxStates,
  required,
  repeats,
  previousMedianMs,
  candidateMedianMs,
  improvementPercent: Number(((1 - candidateMedianMs / previousMedianMs) * 100).toFixed(1)),
  previousMedianRssAfterMiB: median(previousRss),
  candidateMedianRssAfterMiB: median(candidateRss),
  allVisibleResultsIdentical: true,
}));
