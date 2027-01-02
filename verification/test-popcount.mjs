import assert from "node:assert/strict";
import { countSetBits } from "../src/engine/optimization-engine.js";

const cases = [
  [0n, 0],
  [1n, 1],
  [(1n << 64n) - 1n, 64],
  [1n << 64n, 1],
  [0xFFFFn << 32n, 16],
  [0xFFFFn << 48n, 16],
  [(0xFFFFn << 32n) | (0xFFFFn << 48n), 32],
  [(1n << 127n) | (1n << 96n) | (1n << 65n) | (1n << 33n) | (1n << 1n), 5],
  [((1n << 257n) - 1n), 257],
  [((1n << 512n) - 1n), 512],
];

for (const [mask, expected] of cases) {
  assert.equal(countSetBits(mask), expected, `mask=${mask.toString(16)}`);
}

// Deterministic randomized differential checks against a simple reference.
let state = 0x12345678;
for (let index = 0; index < 10_000; index += 1) {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  const chunks = 1 + (state % 20);
  let mask = 0n;
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    mask |= BigInt(state) << BigInt(chunk * 32);
  }
  let reference = 0;
  for (let value = mask; value !== 0n; value &= value - 1n) reference += 1;
  assert.equal(countSetBits(mask), reference, `random case ${index}`);
}

console.log(`PASS exact BigInt popcount: ${cases.length} boundary cases + 10000 randomized cases`);
