# 第4段階: popcountの厳密化とRust/WASM検証基盤

## 対象

`BattleCatsSeedAnalyzer_iteration3.zip` を展開したソースを基準に変更。
画面、Seed Engine、ガチャ遷移、抽選アクション、探索順序は変更していない。

## 1. JavaScript側の修正

`countSetBits()` の64ビット処理で、上位32ビットの下位16ビットを二重に加算していた。

修正前:

- lower 32-bit word: 16-bit lookupを2回
- upper 32-bit word: 16-bit lookupを3回（下位16-bitが重複）

修正後:

- lower 32-bit word: 16-bit lookupを2回
- upper 32-bit word: 16-bit lookupを2回

旧処理はビット数を過大評価するため、将来獲得可能数の上界を必要以上に緩めていた。上界として過大評価する方向なので直接の過小評価枝刈りにはつながらないが、上界値が正確ではなかったため修正した。

`countSetBits()` をテスト可能なexportにし、64/128/256/512ビット境界を含む10ケースと、決定的に生成した10,000個のBigIntマスクを単純なBrian-Kernighan法と照合した。すべて一致。

## 2. JavaScriptの回帰・差分検証

`npm run verify:all` 成功。

- popcount境界10ケース + ランダム10,000ケース: 合格
- 必須セル座標回帰テスト: 合格
- 旧版との差分テスト: 13/13ケース一致
- 実ルート再生: 合格
- 2必須セルの通過、抽選結果、資源収支、獲得種類数: 合格

画面条件の再生テスト:

- Seed: `445147688`
- 期間: 2027-01-01～2027-01-03
- 対象: 幼獣アル参戦、メタルな敵に効果絶大
- 必須セル: 幼獣アル1-A、メタル2-A
- チケット: 130
- ネコカン: 13,500
- maxStates: 1,000,000
- 結果: 219回の暫定ルート、超激レア16種類、必須セル2個通過
- ルート再生: 成功
- 資源収支: 成功
- `optimalityGuaranteed`: false（探索上限到達のため最適性未保証）

## 3. popcount修正前後の比較

修正前コピーと修正版を同一プロセスでウォームアップ後、同じ入力を3回実行した中央値。

| ケース | 修正前 | 修正後 | 結果一致 |
|---|---:|---:|---|
| 小規模・全探索 18,541 states | 223.21 ms | 228.41 ms | はい |
| 必須セルあり・上限10万 | 1,074.22 ms | 990.35 ms | はい |
| 必須セルなし・上限10万 | 1,006.72 ms | 1,034.83 ms | はい |

速度差は条件によって逆転しており、今回の修正で全体が高速化したとは結論づけない。今回の主目的は上界のビット数を正確にすること。少なくとも観測した3条件では表示結果・ルート・最適性保証状態は一致した。

## 4. Rust/WASM試作

`rust/optimizer-core` に実験用Rustコアを追加。

- 可変長 `u32` 配列を完全一致で管理するメモ化テーブル
- bare WASMでOS乱数ソースに依存しない決定的なFNV-1a 64-bit hasher（衝突時は全キー比較）
- `HashMap<Vec<u32>, u32>` を採用
- lookupは `&[u32]` のborrowed lookupとし、検索ごとのキーVec確保を避ける
- ハッシュ値が衝突してもキー全体のEq比較を行う
- メモ化容量上限をサポート
- Worker/インスタンスごとに独立したテーブルハンドルを発行
- WASM向けのraw ABI、メモリ確保・解放、popcountを用意
- Rust単体テスト5件（popcount、borrowed lookup、容量、hash collision、空キー）

**重要:** このRust試作はまだ本番の `optimization-engine.js` には接続していない。現状の探索は引き続きJavaScriptで実行する。JS/WASM境界を1状態ごとに往復するコストが文字列Mapより大きい可能性があるため、いきなり本番へ切り替えず、実データに近いキー形状でmicrobenchmarkを行う。

## 5. Rustがローカルで動かない場合の検証

この作業環境には `rustc`、`cargo`、`rustup` がなく、Rust公式配布元へのDNS接続もできなかった。そのためRustコードはローカルでコンパイル・実行していない。コンパイル成功やWASM実行成功とは報告しない。

代替として `.github/workflows/rust-wasm.yml` を追加した。GitHub上のUbuntu runnerがRust toolchainをセットアップし、次を実行する。

1. `cargo test --release` でRust単体テストを実行
2. `wasm32-unknown-unknown` ターゲットへrelease build
3. Node.jsで生成WASMをinstantiate
4. WASMのキー検索、重複insert、容量上限、clear、popcountを実行
5. JavaScript文字列キーMapと、現行optimizerの状態キー項目をpacked化したWASMテーブルを比較
6. 成果物 `.wasm` をActions artifactとして保存

workflowはRust関連ファイルをmainへpushしたとき、関連ファイルを含むPull Request、またはActionsの手動実行で起動する。詳しい操作は `verification/RUST_WASM_VALIDATION.md` に記載。

### GitHub上での確認方法

1. ZIPを解凍して、含まれるファイルをGitHubリポジトリの対応する場所へ反映する。
2. 変更を`main`へpushする（またはPull Requestを作る）。
3. GitHubの`Actions`タブを開く。
4. `Rust WASM verification`を選ぶ。
5. `Native Rust tests`と`Build and execute WebAssembly`の両方が緑色で完了することを確認する。
6. `Build and execute WebAssembly`のログにbenchmark JSONが出る。`wasmVsJs`が1未満なら、その合成ベンチマークではWASMの方が速い。1以上ならJSの方が速い。
7. 必要に応じてArtifactsから`optimizer-core-wasm`を取得する。

Rust単体テストとWASM smoke testの両方が成功すれば、RustコードのコンパイルとWASMの基本動作をGitHub環境で確認できる。ただし、それだけで探索エンジン全体の移植や最適性保証の一致を証明したことにはならない。

## 6. 未完了・未検証

- Rustコンパイル・Rust unit tests: ローカル未実行。GitHub Actionsで要確認。
- WASM runtime smoke test: ローカル未実行。GitHub Actionsで要確認。
- Rust/WASM memo microbenchmark: WASMビルド後にGitHub Actionsで初回測定。
- Rustへの探索本体移植: 未実施。
- JavaScript版とRust版の完全探索結果の差分: 未実施（探索本体の移植後に実施）。
- Vite本番ビルド: npm依存がローカルキャッシュになく、`npm ci --offline` は `zod@4.6.7` 未キャッシュで失敗。GitHub Actions側の既存Deploy workflowがネットワーク付きでビルドするまで未確認。

## 結論

今回確実に完了したのは、JavaScript側のpopcount修正と回帰検証、Rust/WASM実験コア・GitHub側検証手順の準備まで。本番探索エンジンはまだJavaScript版のままであり、Rustによる高速化は未確認。Rust版のmicrobenchmarkと完全な探索コア移植・差分検証が終わるまで、本番の探索経路は切り替えない。
