# 検証・性能測定

リポジトリのルートで実行します。

```sh
npm run verify:required-cells
npm run verify:differential
npm run verify:screen-route
npm run verify:all
```

`verify:all` は必須セル回帰テスト、13ケースの旧版差分テスト、実ルートの再生・資源収支検証を順番に実行します。

性能比較:

```sh
npm run benchmark:compare-no-required
npm run benchmark:compare-required
```

各比較は `MAX_STATES` と `REPEATS` の環境変数で探索上限・反復回数を変更できます。例:

```sh
MAX_STATES=250000 REPEATS=3 npm run benchmark:compare-no-required
```

Windows PowerShell では、必要なら先に環境変数を設定してから実行してください。例:

```powershell
$env:MAX_STATES = "250000"
$env:REPEATS = "3"
npm run benchmark:compare-no-required
```

探索上限に到達した場合、見つかったルートは暫定解です。`optimalityGuaranteed: false` を最適解の証明と取り違えないでください。

`reference/optimization-engine.reference.js` は差分検証専用の原版です。アプリ本体からは読み込まれません。
詳細は `PERFORMANCE_REPORT.md` を参照してください。`PERFORMANCE_AUDIT_ITERATION1.md` は前回調査の履歴で、今回の最新結果ではありません。


第3回の状態生成削減の比較:

```sh
MAX_STATES=250000 REPEATS=3 REQUIRED=0 npm run benchmark:compare-state-allocation
MAX_STATES=250000 REPEATS=3 REQUIRED=1 npm run benchmark:compare-state-allocation
```

`reference/optimization-engine.iteration2.js` は第2回改良版の保存コピーで、比較専用です。アプリ本体からは読み込まれません。第3回版では、探索状態を作った後にキャラクター獲得マスクをその状態へ直接反映し、分岐ごとに一時的な `collected` オブジェクトを生成する処理を削減しています。


## 第4段階: BigInt popcount と Rust/WASM 実験コア

JavaScript側の `countSetBits()` にあった64ビット上位ワードの重複加算を修正しました。過大評価は安全側ではあるものの、将来獲得可能キャラクター数の上界を不必要に緩めていました。`npm run verify:popcount` は64/128/256/512ビット境界と10,000件の決定的ランダム入力で厳密なビット数を検証します。

Rust側には、可変長の `u32` キーを完全一致で保持する実験用メモ化テーブルを追加しました。これはまだ本番のJavaScript探索エンジンには接続していません。WASMとの関数呼び出し・メモリ転送がJSの文字列Mapより速いとは限らないためです。

Rustコンパイラが手元にない場合は、GitHubへこのブランチをpushするかPull Requestを作ると、`.github/workflows/rust-wasm.yml` がGitHub側のUbuntu環境で次を自動実行します。

1. `cargo test --release` でRustの単体テストを実行
2. `wasm32-unknown-unknown` 向けに最適化ビルド
3. Node.js上で生成したWASMを実際にロードし、キー検索・重複処理・容量制限・popcountを実行
4. 現行 `makeStateKey()` と同じ意味を持つキー項目（segment、Seed、直前Rare、origin、資源、21 Legend bits、348 Uber bits、必須セルbitset）でJavaScript文字列MapとWASMメモ化テーブルの速度を比較
5. 生成した `.wasm` をActions artifactとして保存

このCIでコンパイル・単体テスト・WASM実行を確認できます。ただし、このRustメモ化試作のテスト合格は、探索エンジン全体のRust移植が完成したことや、最適解保証がJavaScript版と一致したことを意味しません。実運用への接続は、実測で高速化が確認され、JS版との完全な差分検証が終わってから行います。
