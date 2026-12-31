// 最適化エンジンを別スレッドで実行するWeb Worker
import { optimizeGachaRoute } from "./optimization-engine.js";

self.addEventListener("message", (event) => {
  try {
    // メイン画面から受け取った条件で最適化を実行する。
    // この処理はWorker内で動くため、画面の操作を妨げない。
    const result = optimizeGachaRoute(event.data);

    // 計算結果をメイン画面へ返す。
    self.postMessage({
      type: "result",
      result,
    });
  } catch (error) {
    // エラー内容だけをメイン画面へ返す。
    self.postMessage({
      type: "error",
      message: error instanceof Error
        ? error.message
        : String(error),
    });
  }
});
