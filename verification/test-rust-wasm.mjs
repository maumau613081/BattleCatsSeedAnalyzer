import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const wasmPath = fileURLToPath(
  new URL("../rust/optimizer-core/target/wasm32-unknown-unknown/release/optimizer_core.wasm", import.meta.url)
);
const bytes = fs.readFileSync(wasmPath);
const { instance } = await WebAssembly.instantiate(bytes, {});
const api = instance.exports;

for (const name of [
  "memory",
  "optimizer_alloc_words",
  "optimizer_dealloc_words",
  "optimizer_memo_create",
  "optimizer_memo_free",
  "optimizer_memo_get",
  "optimizer_memo_insert",
  "optimizer_memo_len",
  "optimizer_memo_clear",
  "optimizer_popcount_words",
]) {
  assert.ok(api[name] !== undefined, `missing WASM export: ${name}`);
}

const table = api.optimizer_memo_create(2);
assert.ok(table > 0);
const wordCount = 4;
const pointer = api.optimizer_alloc_words(wordCount);
assert.ok(pointer > 0);

function writeWords(words) {
  new Uint32Array(api.memory.buffer, pointer, wordCount).set(words);
}

writeWords([1, 2, 3, 4]);
assert.equal(api.optimizer_memo_get(table, pointer, wordCount), -1);
assert.equal(api.optimizer_memo_insert(table, pointer, wordCount, 41), 1);
assert.equal(api.optimizer_memo_get(table, pointer, wordCount), 41);
assert.equal(api.optimizer_memo_insert(table, pointer, wordCount, 99), 0);
assert.equal(api.optimizer_memo_get(table, pointer, wordCount), 41, "duplicate insert must not overwrite");
assert.equal(api.optimizer_memo_len(table), 1);

writeWords([1, 2, 3, 5]);
assert.equal(api.optimizer_memo_get(table, pointer, wordCount), -1, "different full key must not collide");
assert.equal(api.optimizer_memo_insert(table, pointer, wordCount, 42), 1);
assert.equal(api.optimizer_memo_len(table), 2);

writeWords([9, 9, 9, 9]);
assert.equal(api.optimizer_memo_insert(table, pointer, wordCount, 43), -1, "capacity must be enforced");
assert.equal(api.optimizer_memo_len(table), 2);

writeWords([0xFFFF_FFFF, 0x0000_FFFF, 0, 1]);
assert.equal(api.optimizer_popcount_words(pointer, wordCount), 49);

api.optimizer_memo_clear(table);
assert.equal(api.optimizer_memo_len(table), 0);
api.optimizer_memo_free(table);
api.optimizer_dealloc_words(pointer, wordCount);

console.log("PASS Rust WASM runtime smoke test: exports, exact key lookup, duplicate handling, capacity, popcount, clear");
