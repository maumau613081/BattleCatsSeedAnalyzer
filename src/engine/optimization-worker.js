// 最適化エンジンを別スレッドで実行するWeb Worker
import { optimizeGachaRoute } from "./optimization-engine.js";

self.addEventListener("message", (event) => {
  try {
    // メイン画面から受け取った条件で最適化を実行する。
    // 進捗通知用の関数はWorker内で作成し、画面側へ数値だけを送る。
    const result = optimizeGachaRoute({
      ...event.data,
      onProgress: (progress) => {
        self.postMessage({
          type: "progress",
          progress,
        });
      },
    });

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
