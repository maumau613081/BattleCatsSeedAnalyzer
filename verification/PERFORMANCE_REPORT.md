# Optimization Engine — Iteration 2 Performance Report

## Scope

This iteration continues from the GitHub ZIP supplied for BattleCatsSeedAnalyzer. The original optimizer is preserved as `verification/reference/optimization-engine.reference.js` for differential testing only. The production app imports `src/engine/optimization-engine.js`.

Runtime used for measurements: Node.js v22.16.0 on Linux x64. All benchmark variants use the same bundled `public/data/gacha-jp.json`, Seed `445147688`, and the same resource inputs. Timings are local benchmark observations, not guaranteed browser timings.

## Changes in this iteration

1. **Avoid presentation-string work for internal origin transitions.** A minimal `mapLocalOrigin()` now computes only sequence and track. Internal transitions no longer create display-only `cell` and `position` strings that are immediately discarded.
2. **Remove per-call transition wrapper allocation.** `getTransitions()` returns cached local-coordinate transitions. Each consumer maps only the next origin it needs. The common cache-hit path returns the cached action group directly rather than allocating a fresh result object.
3. **Reduce cache-hit allocations.** The action group is only rebuilt on a cache miss; the rare case where the currently used group is evicted while being completed is handled by a temporary fallback group.
4. **Batch BigInt population counts in 64-bit chunks.** Each chunk is split into four 16-bit lookups. A synthetic microbenchmark of 30,000 1,200-bit masks measured 62.7 ms for this implementation versus 157.1 ms for the earlier 16-bit loop (about 60% lower time in this isolated microbenchmark). This is not a claim of a 60% end-to-end speedup.
5. **Remove temporary score arrays from required-route extension sorting.** The two greedy score modes are compared lexicographically without allocating score arrays in each sort comparison.
6. **Retain prior safe changes from Iteration 1.** These include memoized suffix-result sharing under immutable-result rules, scalar internal resource fields, cached rarity-mask strings, cheaper required-cell coordinate matching, and the required-cell candidate extension heuristic.

No search branches were removed as a performance shortcut. The route-extension heuristic only creates a better incumbent; it does not replace exact DFS exploration or confer an optimality proof.

## Differential performance results

### No-required-cell benchmark — exact visible-output comparison

The original reference and current engine were run in paired same-process rounds with identical inputs and identical state limits. The visible result, route, visited positions, and summary matched in every measured round.

| State limit | Reference median | Current median | Measured change | Visible result |
|---:|---:|---:|---:|---|
| 100,000 | 2,057.18 ms | 1,722.81 ms | 16.3% faster | Identical in 3/3 rounds |
| 250,000 | 2,652.42 ms | 2,030.35 ms | 23.5% faster | Identical in 3/3 rounds |

These measurements show an improvement on this benchmark, but they should not be generalized to every seed/banner combination or every browser. CPU contention and garbage-collection timing cause noticeable variance between runs.

### Required-cell benchmark — candidate quality comparison

Input:

- Seed `445147688`
- Period `2027-01-01` only
- Required cells: `幼獣アル 1-A` and `メタルな敵 2-A`
- Resources: 130 rare tickets and 13,500 cat food
- Search limit: 100,000 states

| Metric | Original reference | Current engine |
|---|---:|---:|
| Median time (3 rounds) | 1,340.64 ms | 1,490.02 ms |
| Route actions | 2 | 137 |
| Pulls used | 16 | 219 |
| Distinct Uber types | 1 | 16 |
| Optimality guaranteed | No | No |

The current engine is 11.1% slower by median in this required-cell case because it spends additional work extending the first feasible required-cell route instead of returning immediately after the required cells are satisfied. That trade-off is intentional: the returned incumbent is substantially better (16 distinct Uber types rather than 1). Both runs hit the state limit, so neither result is an optimality proof.

## Route replay validation

For the same required-cell input with a 1,000,000-state limit, the current engine returned (latest full verification run: 5,060.03 ms):

- 137 route actions / 219 pulls
- 16 distinct Uber types and 0 distinct Legend types
- 0 rare tickets and 1,200 cat food remaining
- Both required cells visited
- Every route action replayed through `simulateGachaAction()` successfully
- Draws, pull counts, resource accounting, and unique-character counts all matched
- `optimalityGuaranteed: false` because the state limit was reached

This validates that the candidate route is executable and internally consistent. It does **not** establish that 16 Uber types is the best possible result.

## Latest sampled CPU profile

A V8 CPU profile of the 250,000-state required-cell run showed these sampled self-time shares:

| Function / category | Sample share |
|---|---:|
| `solve` | 44.1% |
| Garbage collector | 20.9% |
| `getTransitions` | 8.3% |
| `collectCharacters` | 6.6% |
| `countSetBits` | 4.6% |
| `collectRequiredMask` | 4.4% |
| `makeStateKey` | 0.4% |

The earlier profile had `makeStateKey` at about 12.4%; cached mask-string fields have reduced it to a minor part of the sampled profile. The remaining large opportunity is the recursive search-state representation and allocation/GC overhead, which is a strong candidate for a native/WASM core.

CPU-profile percentages are samples, not exact wall-clock accounting.

## Verification completed

`npm run verify:all` passed:

- Required-cell coordinate regressions, including cross-banner cases and duplicate required cells
- Search-limit behavior (`search-incomplete` is not reported as impossibility)
- 13 differential optimizer cases; completed cases matched the reference output exactly
- 1,000,000-state required-route replay and resource/unique-character accounting
- JavaScript syntax checks were run separately for the source and verification scripts

## Not yet verified / next stage

- **Vite production build:** not run successfully in this container because the partial `node_modules` tree does not contain the Vite executable. `npm ci` did not complete here. The GitHub Pages workflow now runs `npm run verify:all` before the production build; a successful GitHub Actions run is still needed to verify the full install/build/deploy pipeline.
- **Rust/WebAssembly:** not implemented in this iteration. This environment has no `rustc`, `cargo`, `wasm-pack`, or Emscripten toolchain, so no Rust binary was compiled or benchmarked. The current profile indicates that a Rust port should focus on the DFS/search-state/memoization core rather than only the seed RNG, which is a small share of sampled CPU time.
- **Parallel search:** not implemented yet. Parallelizing exact search requires a complete, disjoint partition of the search tree and a correct incumbent/bound-sharing protocol; it should not be added by simply running duplicate searches in multiple workers.

## Reproduction commands

```sh
npm run verify:all
MAX_STATES=100000 REPEATS=3 npm run benchmark:compare-no-required
MAX_STATES=250000 REPEATS=3 npm run benchmark:compare-no-required
MAX_STATES=100000 REPEATS=3 npm run benchmark:compare-required
```
