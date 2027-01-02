# Rustをローカルで実行できない場合の検証方法

ローカルPCにRustをインストールしなくても、GitHub ActionsのUbuntu環境でRustのビルドとテストを実行できます。

## 自動検証の起動

1. このプロジェクトの変更ファイルをGitHubリポジトリへ反映します。
2. `main`へpushするか、`main`向けPull Requestを作成します。
3. GitHubリポジトリの **Actions** タブを開きます。
4. **Rust WASM verification** ワークフローを選択します。
5. 次の2つのjobが両方とも成功することを確認します。
   - `Native Rust tests`
   - `Build and execute WebAssembly`

または、Actionsのワークフロー画面から **Run workflow** を選んで手動実行できます。

## 何を検証するか

- Rust単体テスト: ビット数計算、キーの完全一致、ハッシュ衝突時の区別、容量上限、空キー
- WASMビルド: `wasm32-unknown-unknown` 向けreleaseビルド
- WASM実行: Node.jsで実際の`.wasm`をロードし、検索・insert・重複・容量・clear・popcountを実行
- 性能比較: 現行optimizerの状態キー項目をpacked化し、JavaScript文字列MapとRust/WASM memoの処理時間を比較

性能比較の出力にある `wasmVsJs` は `WASM時間 / JavaScript時間` です。

- `1.0`未満: このmicrobenchmarkではWASM側が速い
- `1.0`より大きい: このmicrobenchmarkではJavaScript側が速い

これはキー生成・メモ化部分のmicrobenchmarkであり、全体のルート探索時間を直接表すものではありません。

## ビルド成果物

`Build and execute WebAssembly` jobのArtifactsから `optimizer-core-wasm` を取得できます。

## 失敗した場合

赤色になったjobを開き、失敗したstepのログを確認します。Rustのコンパイル・型エラーなら該当ログを保存してください。WASM smoke test失敗なら、export名や実行時エラーがログに出ます。

**注意:** このworkflowが成功しても、Rust探索エンジン全体が完成したわけではありません。現在のWebアプリはまだJavaScript探索エンジンを使います。Rustメモ化試作のベンチマークが有利であり、実ルート探索の差分検証が済むまで本番切替は行いません。
