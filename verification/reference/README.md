# 参照実装

- `optimization-engine.reference.js`: 古い探索エンジン。小規模差分テスト用。
- `optimization-engine.iteration2.js`: 第2回改良版。第3回の一時オブジェクト削減と性能を比較するための固定コピー。

いずれも検証専用で、アプリ本体からは読み込まれません。`iteration2` のコピーは `seed-engine.js` を現行 `src/engine/seed-engine.js` から読み込むため、今後Seed Engineまで変更した場合は比較条件を再確認してください。
