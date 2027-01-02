# Battle Cats Seed Analyzer — performance and correctness audit

Date: 2027-01-02  
Source: GitHub `main` ZIP supplied in this conversation  
Runtime: Node.js v22.16.0, linux-x64, 3 visible CPUs

## Changes in this iteration

Removed the early `required-cells-conflict` rejection that compared only the same local `sequence` and `track` across different event keys.

That rejection was unsound: a local coordinate such as `1-A` in two different gacha pools does not prove that the draws occupy the same absolute seed position. Each event has its own transition and the global position depends on the current `origin`. The existing `collectRequiredMask()` path maps the actual draw using that origin and keeps required-cell bits event-specific, so the local-coordinate-only precheck was unnecessary and could reject feasible routes.

No search objective, transition logic, state key, pruning rule, resource accounting, or tie-break was changed in this iteration.

## Correctness verification

Executed:

- `node --check` for all JavaScript and MJS files under `src/` and `verification/`: passed.
- `verification/required-cell-coordinate-regression.mjs`: passed.
  - Two different events requiring the same local `1-A` no longer return the false `required-cells-conflict` status.
  - Three different events requiring the same local coordinate are not rejected by the precheck.
  - Duplicate identical required cells are deduplicated.
  - With `maxStates=1`, the result is `search-incomplete` and `optimalityGuaranteed=false`, not an unsupported impossibility claim.
  - Seed `445147688`, 2027-01-01 through 2027-01-03, 130 rare tickets, 13,500 cat food, required cells `2027-01-01_1095|1|A|normal` (幼獣アル) and `2027-01-01_906|2|A|normal` (メタル) produced a feasible route containing both required draws. The route used an Al single ticket draw at `1A`, then a Metal step-up action whose normal draw included `2A`. `status=ok`; `optimalityGuaranteed=false` because the state limit was reached.
- `retreatSeed(advanceSeed(x)) === x` for 100,000 deterministic uint32 samples: passed.

Important: finding a feasible route does not establish that it is optimal. The 100,000-state test is explicitly not an optimality proof.

## Baseline performance measurement

Command:

```sh
REPEATS=3 MAX_STATES=100000 node verification/benchmark-optimizer.mjs
```

Scenario:

- Seed `445147688`
- Date range `2027-01-01` to `2027-01-03`
- Events: `2027-01-01_1095` (幼獣アル), `2027-01-01_906` (メタル)
- Resources: 130 rare tickets, 13,500 cat food
- Required cells: Al `1-A`, Metal `2-A`
- State limit: 100,000

Observed elapsed times: 1,169.49 ms, 932.49 ms, 847.12 ms. Median: **932.49 ms**.

All three runs visited 100,000 states, memoized 99,866 states, and recorded 103,813 memo hits. The result had `status=ok`, one distinct Uber in the route, and `optimalityGuaranteed=false`.

RSS sampled immediately before/after each run was approximately 36.6/142.9 MB, 143.3/155.3 MB, and 155.3/173.1 MB. These are process RSS snapshots, not isolated per-run peak-memory measurements; the process and V8 heap persist between repetitions.

## CPU profile

A one-run V8 CPU profile was captured using:

```sh
MAX_STATES=100000 REPEATS=1 node --cpu-prof verification/benchmark-optimizer.mjs
```

Self-sampled CPU time distribution from that profile:

| Function | Share |
|---|---:|
| `solve` | 34.1% |
| Garbage collector | 19.9% |
| `makeStateKey` | 12.4% |
| `getTransitions` | 9.0% |
| `collectRequiredMask` | 5.0% |
| `collectCharacters` | 2.1% |
| `cloneResult` | 1.7% |

These are sampled self-time proportions for this specific workload, not universal percentages or wall-clock attribution.

## Conclusions and next work

1. The most promising measured targets are state expansion (`solve`), allocation/GC, state-key creation, and transition lookup.
2. Seed xorshift arithmetic is not the dominant cost in this profile; rewriting only the seed arithmetic in Rust is unlikely to deliver a large speedup.
3. Increasing memo capacity should not be assumed to improve speed. It needs controlled tests of hit rate, lookup cost, GC, and memory together.
4. The next optimization should prototype a compact state representation and lower-allocation memo/transition lookup, then compare against the unchanged baseline with identical inputs and state limits. Any hash-based lookup must verify full state equality on collisions.
5. Rust/WASM migration should follow once the state representation and algorithm boundaries are stable. The current execution environment did not have `rustc`, `cargo`, `wasm-pack`, or `emcc` available.

## Build limitation

`npm ci` did not complete within the 300-second execution limit, so the Vite production build was not verified in this environment. The source-level syntax checks and direct Node regression/benchmark scripts passed. Run `npm ci` and `npm run build` in the user's normal development environment before deploying.
