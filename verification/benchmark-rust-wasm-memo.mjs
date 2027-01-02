import assert from "node:assert/strict";
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const wasmPath = fileURLToPath(
  new URL("../rust/optimizer-core/target/wasm32-unknown-unknown/release/optimizer_core.wasm", import.meta.url)
);
const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), {});
const api = instance.exports;
const count = Number(process.env.BENCH_KEYS ?? 100_000);
const maxKeyWords = 32;
const scratch = new Uint32Array(maxKeyWords);

function pair(value) {
  const n = BigInt(value);
  return [Number(n & 0xFFFF_FFFFn), Number((n >> 32n) & 0xFFFF_FFFFn)];
}

function appendMask(words, mask) {
  const parts = [];
  let value = mask;
  while (value !== 0n) {
    parts.push(Number(value & 0xFFFF_FFFFn));
    value >>= 32n;
  }
  words.push(parts.length, ...parts);
  return mask.toString(36);
}

function fillStateKey(index) {
  const segment = index % 31;
  const seed = Math.imul(index + 1, 0x9E3779B1) >>> 0;
  const rareLast = index % 5 === 0;
  const lastId = rareLast ? 1000 + (index % 300) : 0;
  const lastRarity = rareLast ? 2 : 0;
  const sequence = 1 + ((index * 7919) % 1_000_000);
  const track = index & 1;
  const rareTickets = index % 131;
  const catFood = (index * 1500) % 20_000;

  // Keep the same maximum bit widths as the real dataset while avoiding
  // expensive per-bit loops in the benchmark itself.
  const bigIndex = BigInt(index);
  const low64Mask = (1n << 64n) - 1n;
  const legendMask = (1n << 20n) | (bigIndex & ((1n << 20n) - 1n));
  const uberMask =
    (1n << 347n) |
    (bigIndex << 64n) |
    ((bigIndex * 0x9E3779B97F4A7C15n) & low64Mask);
  const requiredMask = (1n << 31n) | (bigIndex & 0x7FFF_FFFFn);

  const sequencePair = pair(sequence);
  const ticketPair = pair(rareTickets);
  const catFoodPair = pair(catFood);
  const words = [
    segment,
    seed,
    lastId,
    lastRarity,
    sequencePair[0], sequencePair[1],
    track,
    ticketPair[0], ticketPair[1],
    catFoodPair[0], catFoodPair[1],
  ];
  const legendText = appendMask(words, legendMask);
  const uberText = appendMask(words, uberMask);
  const requiredText = appendMask(words, requiredMask);

  const lastPart = rareLast ? `${lastId};${lastRarity};` : "-;-;";
  const stringKey = `${segment};${seed};${lastPart}${sequence};${track};${rareTickets};${catFood};${legendText};${uberText};${requiredText}`;
  assert.ok(words.length <= maxKeyWords, "packed state key scratch buffer is too small");
  scratch.fill(0);
  scratch.set(words);
  return { stringKey, wordCount: words.length };
}

// JavaScript baseline: the same semantic fields rendered as the current engine's string-key shape.
const jsMemo = new Map();
let started = performance.now();
for (let i = 0; i < count; i += 1) {
  const { stringKey } = fillStateKey(i);
  jsMemo.set(stringKey, i);
}
for (let i = 0; i < count; i += 1) {
  const { stringKey } = fillStateKey(i);
  assert.equal(jsMemo.get(stringKey), i);
}
const jsMs = performance.now() - started;

// Rust/WASM baseline: injectively packed equivalent fields and full-key equality.
const table = api.optimizer_memo_create(count);
const pointer = api.optimizer_alloc_words(maxKeyWords);
assert.ok(table > 0 && pointer > 0);
started = performance.now();
for (let i = 0; i < count; i += 1) {
  const { wordCount } = fillStateKey(i);
  new Uint32Array(api.memory.buffer, pointer, wordCount).set(scratch.subarray(0, wordCount));
  assert.equal(api.optimizer_memo_insert(table, pointer, wordCount, i), 1);
}
for (let i = 0; i < count; i += 1) {
  const { wordCount } = fillStateKey(i);
  new Uint32Array(api.memory.buffer, pointer, wordCount).set(scratch.subarray(0, wordCount));
  assert.equal(api.optimizer_memo_get(table, pointer, wordCount), i);
}
const wasmMs = performance.now() - started;
assert.equal(api.optimizer_memo_len(table), count);
api.optimizer_memo_free(table);
api.optimizer_dealloc_words(pointer, maxKeyWords);

console.log(JSON.stringify({
  keys: count,
  keyShape: "segment/seed/lastRare/origin/resources + 21 Legend bits + 348 Uber bits + required-cell mask",
  jsStringMapMs: Number(jsMs.toFixed(2)),
  wasmPackedMemoMs: Number(wasmMs.toFixed(2)),
  wasmVsJs: Number((wasmMs / jsMs).toFixed(3)),
  exactLookups: true,
  note: "Key/memo microbenchmark only. Production optimizer is intentionally not switched to WASM until this and full-route benchmarks justify it.",
}, null, 2));
