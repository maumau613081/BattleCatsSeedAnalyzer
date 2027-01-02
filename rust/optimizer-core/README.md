# Rust optimizer core (experimental)

This crate is a measured-migration prototype, not the production optimizer.

## What it contains

- Exact `Vec<u32>` state-key storage in a Rust `HashMap`.
- Borrowed-slice lookups (`get::<[u32]>`) so a lookup does not allocate a second key vector.
- Full-key equality after hashing; hash collisions cannot merge different states.
- A small raw WebAssembly ABI that exposes one memo-table handle per Worker/module instance.
- Exact popcount for `u32` bitset words.

## Why it is not yet used by the site

The current route search still runs in JavaScript. Crossing the JS/WASM boundary once for every memo lookup can cost more than JavaScript's own `Map`, especially while the key is still assembled in JavaScript. The included benchmark measures a packed representation of the optimizer's current state-key fields against the current string-key approach. The site should switch only if realistic end-to-end tests show a net gain.

## Tests

On a machine with Rust installed:

```sh
cargo test --manifest-path rust/optimizer-core/Cargo.toml --release
rustup target add wasm32-unknown-unknown
cargo build --manifest-path rust/optimizer-core/Cargo.toml --release --target wasm32-unknown-unknown
node verification/test-rust-wasm.mjs
node verification/benchmark-rust-wasm-memo.mjs
```

The GitHub Actions workflow `.github/workflows/rust-wasm.yml` runs these checks on GitHub-hosted Ubuntu runners, so the developer's local machine does not need Rust installed.
