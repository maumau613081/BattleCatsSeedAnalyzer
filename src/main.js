// シード解析エンジンを読み込む
import { calculateTracks } from "./engine/seed-engine.js";

// ガチャデータを保存する変数
let gameData = null;

// 限定キャラクターのIDを保存するSet
let limitedCatIds = new Set();

// 最適化ルートで引くセルを保存するSet
let optimizedRouteCells = new Set();

// 必ず通過するセルを保存するSet
let requiredRouteCells = new Set();

// 最適化条件に追加する未所持キャラクターのID
let requiredCatIds = new Set();

// 最後に計算した最適化結果と、そのときの条件
let latestOptimizationResult = null;
let latestOptimizationSettings = null;

// 未所持キャラクター登録の保存キー
const UNOWNED_CATS_STORAGE_KEY = "battleCatsAnalyzer.unownedCatIds.v1";
const SAVED_CONDITIONS_STORAGE_KEY = "battleCatsAnalyzer.savedConditions.v1";


// --------------------------------------------------
// HTMLの各要素を取得
// --------------------------------------------------

// ガチャ選択用のHTML要素を取得する
const eventSelect = document.getElementById("eventKey");
const seedInput = document.getElementById("seed");
const countInput = document.getElementById("count");
const analyzeButton = document.getElementById("analyzeButton");
const message = document.getElementById("message");
const gachaList = document.getElementById("gachaList");

// 日付検索用のHTML要素を取得する
const searchStartDate = document.getElementById("searchStartDate");
const searchEndDate = document.getElementById("searchEndDate");
const searchDateButton = document.getElementById("searchDateButton");
const dateEventList = document.getElementById("dateEventList");
const dateSearchMessage = document.getElementById("dateSearchMessage");

// 予算最適化用のHTML要素を取得する
const rareTicketsInput = document.getElementById("rareTickets");
const catFoodInput = document.getElementById("catFood");
const maxStatesInput = document.getElementById("maxStates");
const optimizeButton = document.getElementById("optimizeButton");
const optimizationMessage = document.getElementById("optimizationMessage");

// 最適化結果を表示する領域を作成する
const optimizationResults = document.createElement("div");

// 結果表示領域にIDを設定する
optimizationResults.id = "optimizationResults";

// 結果表示領域を最適化メッセージの直後に配置する
optimizationMessage.insertAdjacentElement(
  "afterend",
  optimizationResults
);


// --------------------------------------------------
// 追加機能の操作パネル（条件保存・未所持登録・出力）
// --------------------------------------------------

const featurePanel = document.createElement("section");
featurePanel.id = "optimizationFeaturePanel";
featurePanel.style.margin = "18px 0";
featurePanel.style.padding = "14px";
featurePanel.style.border = "1px solid #ccc";
featurePanel.style.borderRadius = "10px";

const featureTitle = document.createElement("h3");
featureTitle.textContent = "便利機能";

const unownedTitle = document.createElement("h4");
unownedTitle.textContent = "未所持キャラクターの登録";

const unownedDescription = document.createElement("p");
unownedDescription.textContent =
  "未所持の伝説レア・超激レアを登録できます。チェックを付けたキャラクターは、すべて獲得することが最適化の必須条件になります。";

const unownedSelect = document.createElement("select");
unownedSelect.id = "unownedCatSelect";
unownedSelect.setAttribute("aria-label", "未所持キャラクター");
unownedSelect.style.maxWidth = "100%";

const addUnownedButton = document.createElement("button");
addUnownedButton.type = "button";
addUnownedButton.textContent = "未所持に登録";
addUnownedButton.style.marginLeft = "8px";

const unownedList = document.createElement("div");
unownedList.id = "unownedCatList";
unownedList.style.marginTop = "10px";

const savedTitle = document.createElement("h4");
savedTitle.textContent = "最適化条件の保存・読み込み";

const savedNameInput = document.createElement("input");
savedNameInput.type = "text";
savedNameInput.placeholder = "保存する条件の名前";
savedNameInput.maxLength = 80;
savedNameInput.setAttribute("aria-label", "保存する条件の名前");

const saveConditionButton = document.createElement("button");
saveConditionButton.type = "button";
saveConditionButton.textContent = "現在の条件を保存";
saveConditionButton.style.marginLeft = "8px";

const savedConditionsSelect = document.createElement("select");
savedConditionsSelect.setAttribute("aria-label", "保存済み条件");
savedConditionsSelect.style.display = "block";
savedConditionsSelect.style.marginTop = "8px";
savedConditionsSelect.style.maxWidth = "100%";

const loadConditionButton = document.createElement("button");
loadConditionButton.type = "button";
loadConditionButton.textContent = "読み込む";
loadConditionButton.style.marginTop = "8px";

const deleteConditionButton = document.createElement("button");
deleteConditionButton.type = "button";
deleteConditionButton.textContent = "削除";
deleteConditionButton.style.margin = "8px 0 0 8px";

const exportConditionsButton = document.createElement("button");
exportConditionsButton.type = "button";
exportConditionsButton.textContent = "条件をJSON出力";
exportConditionsButton.style.margin = "8px 0 0 8px";

const importConditionsButton = document.createElement("button");
importConditionsButton.type = "button";
importConditionsButton.textContent = "JSONを読み込む";
importConditionsButton.style.margin = "8px 0 0 8px";

const importConditionsInput = document.createElement("input");
importConditionsInput.type = "file";
importConditionsInput.accept = "application/json,.json";
importConditionsInput.hidden = true;

const featureMessage = document.createElement("p");
featureMessage.id = "optimizationFeatureMessage";
featureMessage.setAttribute("aria-live", "polite");

featurePanel.append(
  featureTitle,
  unownedTitle,
  unownedDescription,
  unownedSelect,
  addUnownedButton,
  unownedList,
  savedTitle,
  savedNameInput,
  saveConditionButton,
  savedConditionsSelect,
  loadConditionButton,
  deleteConditionButton,
  exportConditionsButton,
  importConditionsButton,
  importConditionsInput,
  featureMessage
);

optimizationResults.insertAdjacentElement("afterend", featurePanel);

// --------------------------------------------------
// 最適化を別スレッドで実行する準備
// --------------------------------------------------

// 現在実行中のWorkerを保存する
let activeOptimizationWorker = null;

// 実行中の最適化を中止する関数を保存する
let cancelActiveOptimization = null;

// 探索中止ボタンを作成する
const cancelOptimizationButton = document.createElement("button");

cancelOptimizationButton.type = "button";
cancelOptimizationButton.textContent = "探索を中止";
cancelOptimizationButton.hidden = true;
cancelOptimizationButton.className = optimizeButton.className;
cancelOptimizationButton.style.marginLeft = "8px";

// 最適化ボタンの隣に中止ボタンを配置する
optimizeButton.insertAdjacentElement(
  "afterend",
  cancelOptimizationButton
);

// 中止ボタンが押されたらWorkerを終了する
cancelOptimizationButton.addEventListener("click", () => {
  if (cancelActiveOptimization) {
    cancelActiveOptimization();
  }
});


// --------------------------------------------------
// 追加機能で使う共通処理
// --------------------------------------------------

function getCatName(cat) {
  if (Array.isArray(cat?.name)) return String(cat.name[0] ?? "");
  return String(cat?.name ?? "");
}

function getEligibleTargetCats() {
  if (!gameData?.cats) return [];

  return Object.entries(gameData.cats)
    .map(([id, cat]) => ({ ...cat, id: String(id) }))
    .filter(cat => Number(cat.rarity) === 4 || Number(cat.rarity) === 5)
    .sort((a, b) => getCatName(a).localeCompare(getCatName(b), "ja"));
}

function readStoredUnownedIds() {
  try {
    const value = JSON.parse(localStorage.getItem(UNOWNED_CATS_STORAGE_KEY) ?? "[]");
    return new Set(Array.isArray(value) ? value.map(String) : []);
  } catch {
    return new Set();
  }
}

function saveStoredUnownedIds() {
  try {
    localStorage.setItem(
      UNOWNED_CATS_STORAGE_KEY,
      JSON.stringify([...registeredUnownedCatIds])
    );
  } catch (error) {
    featureMessage.textContent = `未所持キャラクターを保存できませんでした：${error.message}`;
  }
}

const registeredUnownedCatIds = readStoredUnownedIds();

function renderUnownedCatSelector() {
  unownedSelect.replaceChildren();

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "キャラクターを選択";
  unownedSelect.appendChild(placeholder);

  for (const cat of getEligibleTargetCats()) {
    if (registeredUnownedCatIds.has(cat.id)) continue;

    const option = document.createElement("option");
    option.value = cat.id;
    option.textContent = `${Number(cat.rarity) === 5 ? "伝説レア" : "超激レア"}：${getCatName(cat)}（ID：${cat.id}）`;
    unownedSelect.appendChild(option);
  }
}

function renderUnownedCatList() {
  unownedList.replaceChildren();
  const catsById = new Map(getEligibleTargetCats().map(cat => [cat.id, cat]));

  if (registeredUnownedCatIds.size === 0) {
    const empty = document.createElement("p");
    empty.textContent = "未所持キャラクターはまだ登録されていません。";
    unownedList.appendChild(empty);
    return;
  }

  for (const id of [...registeredUnownedCatIds].sort((a, b) => Number(a) - Number(b))) {
    const cat = catsById.get(id);
    if (!cat) continue;

    const row = document.createElement("div");
    row.style.display = "flex";
    row.style.flexWrap = "wrap";
    row.style.alignItems = "center";
    row.style.gap = "8px";
    row.style.margin = "6px 0";

    const conditionLabel = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = requiredCatIds.has(id);
    checkbox.dataset.requiredCatId = id;
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) requiredCatIds.add(id);
      else requiredCatIds.delete(id);
      featureMessage.textContent = checkbox.checked
        ? `${getCatName(cat)}を最適化条件に追加しました。`
        : `${getCatName(cat)}を最適化条件から外しました。`;
    });

    conditionLabel.append(checkbox, document.createTextNode(
      ` 条件に追加：${Number(cat.rarity) === 5 ? "伝説レア" : "超激レア"} ${getCatName(cat)}`
    ));

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.textContent = "登録解除";
    removeButton.addEventListener("click", () => {
      registeredUnownedCatIds.delete(id);
      requiredCatIds.delete(id);
      saveStoredUnownedIds();
      renderUnownedCatSelector();
      renderUnownedCatList();
    });

    row.append(conditionLabel, removeButton);
    unownedList.appendChild(row);
  }
}

function getCurrentOptimizationSettings() {
  const eventKeys = [...new Set([
    ...Array.from(eventSelect.selectedOptions).map(option => option.value),
    ...Array.from(dateEventList.selectedOptions).map(option => option.value),
  ])].filter(Boolean);

  return {
    version: 1,
    seed: seedInput.value,
    startDate: searchStartDate.value,
    endDate: searchEndDate.value,
    eventKeys,
    rareTickets: rareTicketsInput.value,
    catFood: catFoodInput.value,
    maxStates: maxStatesInput.value,
    requiredCells: [...requiredRouteCells],
    requiredCatIds: [...requiredCatIds],
  };
}

function readSavedConditions() {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_CONDITIONS_STORAGE_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter(item => item && typeof item.name === "string" && item.settings) : [];
  } catch {
    return [];
  }
}

function writeSavedConditions(saved) {
  localStorage.setItem(SAVED_CONDITIONS_STORAGE_KEY, JSON.stringify(saved));
}

function renderSavedConditions() {
  savedConditionsSelect.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "保存済みの条件を選択";
  savedConditionsSelect.appendChild(placeholder);

  for (const [index, item] of readSavedConditions().entries()) {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = item.name;
    savedConditionsSelect.appendChild(option);
  }
}

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function applyOptimizationSettings(settings) {
  if (!settings || typeof settings !== "object") {
    throw new Error("保存データの形式が正しくありません。");
  }

  seedInput.value = settings.seed ?? "";
  searchStartDate.value = settings.startDate ?? "";
  searchEndDate.value = settings.endDate ?? "";
  rareTicketsInput.value = settings.rareTickets ?? "0";
  catFoodInput.value = settings.catFood ?? "0";
  maxStatesInput.value = settings.maxStates ?? maxStatesInput.value;

  const selectedKeys = new Set((settings.eventKeys ?? []).map(String));
  for (const option of eventSelect.options) option.selected = selectedKeys.has(option.value);
  for (const option of dateEventList.options) option.selected = selectedKeys.has(option.value);

  requiredRouteCells = new Set((settings.requiredCells ?? []).map(String));
  requiredCatIds = new Set((settings.requiredCatIds ?? []).map(String));
  const availableTargetIds = new Set(getEligibleTargetCats().map(cat => cat.id));
  const invalidTargetIds = [...requiredCatIds].filter(id => !availableTargetIds.has(id));
  if (invalidTargetIds.length > 0) {
    throw new Error(`現在のキャラクターデータに存在しないIDが含まれています：${invalidTargetIds.join(", ")}`);
  }
  for (const id of requiredCatIds) registeredUnownedCatIds.add(id);
  saveStoredUnownedIds();
  renderUnownedCatSelector();
  renderUnownedCatList();

  const cells = gachaList.querySelectorAll("td[data-route-key]");
  for (const cell of cells) updateRouteCellAppearance(cell);
}


// --------------------------------------------------
// 選択されたガチャに必要なデータだけを取り出す
// --------------------------------------------------

function createOptimizationData(eventKeys, extraCatIds = []) {
  const events = {};
  const gacha = {};
  const cats = {};

  for (const eventKey of eventKeys) {
    const event = gameData.events?.[eventKey];

    if (!event) {
      continue;
    }

    events[eventKey] = event;

    const poolKey = String(event.id);
    const pool = gameData.gacha?.[poolKey];

    if (!pool || !Array.isArray(pool.cats)) {
      continue;
    }

    gacha[poolKey] = pool;

    for (const catId of pool.cats) {
      const cat = gameData.cats?.[String(catId)];

      if (cat) {
        cats[String(catId)] = cat;
      }
    }
  }

  // 必須獲得キャラクターは、選択ガチャの排出対象外でも
  // エンジン側で「選択ガチャに含まれるか」を判定できるよう追加する。
  for (const catId of extraCatIds) {
    const cat = gameData.cats?.[String(catId)];
    if (cat) cats[String(catId)] = cat;
  }

  return {
    events,
    gacha,
    cats,
  };
}


// --------------------------------------------------
// Web Workerで最適化を実行
// --------------------------------------------------

function runOptimizationInWorker(options, onProgress = null) {
  return new Promise((resolve, reject) => {
    // ES Modules形式のWorkerを作成する
    const worker = new Worker(
      new URL("./engine/optimization-worker.js", import.meta.url),
      { type: "module" }
    );

    let finished = false;

    // 成功・失敗・中止のいずれでも共通して後片付けを行う
    function finish(callback, value) {
      if (finished) {
        return;
      }

      finished = true;

      worker.terminate();

      if (activeOptimizationWorker === worker) {
        activeOptimizationWorker = null;
      }

      if (cancelActiveOptimization === cancelThisWorker) {
        cancelActiveOptimization = null;
      }

      cancelOptimizationButton.hidden = true;

      callback(value);
    }

    // このWorker専用の中止処理
    const cancelThisWorker = () => {
      finish(
        reject,
        new Error("最適化の探索を中止しました。")
      );
    };

    activeOptimizationWorker = worker;
    cancelActiveOptimization = cancelThisWorker;
    cancelOptimizationButton.hidden = false;

    // Workerから計算結果またはエラーを受け取る
    worker.addEventListener("message", (event) => {
      const response = event.data;

      if (response?.type === "progress") {
        // 探索中の状態数上限使用率を画面に表示する。
        if (typeof onProgress === "function") {
          onProgress(response.progress);
        }
        return;
      }

      if (response?.type === "result") {
        finish(resolve, response.result);
      } else if (response?.type === "error") {
        finish(
          reject,
          new Error(response.message ?? "最適化に失敗しました。")
        );
      }
    });

    // Worker自体で予期しないエラーが発生した場合
    worker.addEventListener("error", (event) => {
      event.preventDefault();

      finish(
        reject,
        new Error(
          event.message || "最適化Workerでエラーが発生しました。"
        )
      );
    });

    // Workerとのメッセージ受け渡しに失敗した場合
    worker.addEventListener("messageerror", () => {
      finish(
        reject,
        new Error("Workerとのデータ受け渡しに失敗しました。")
      );
    });

    try {
      // 選択ガチャに必要なデータと探索条件をWorkerへ送る
      worker.postMessage(options);
    } catch (error) {
      finish(reject, error);
    }
  });
}


// --------------------------------------------------
// セル位置を識別するキーを作成
// --------------------------------------------------

function createRouteCellKey(eventKey, sequence, track, type) {
  return `${eventKey}|${sequence}|${track}|${type}`;
}


// --------------------------------------------------
// セルの表示状態を更新
// --------------------------------------------------

function updateRouteCellAppearance(cell) {
  const key = cell.dataset.routeKey;

  if (!key) {
    return;
  }

  // 最適化ルートに含まれるセルは灰色の網掛けにする
  cell.classList.toggle(
    "optimized-cell",
    optimizedRouteCells.has(key)
  );

  // 必須通過セルは太枠にする
  cell.classList.toggle(
    "required-route-cell",
    requiredRouteCells.has(key)
  );
}


// --------------------------------------------------
// 表のセルに識別キーと表示状態を設定
// --------------------------------------------------

function applyRouteHighlight(cell, eventKey, sequence, track, type) {
  const key = createRouteCellKey(
    eventKey,
    sequence,
    track,
    type
  );

  // セルに識別用のキーを保存する
  cell.dataset.routeKey = key;

  // 灰色表示と必須セルの太枠を反映する
  updateRouteCellAppearance(cell);
}


// --------------------------------------------------
// 必須通過セルの選択・解除
// --------------------------------------------------

function toggleRequiredRouteCell(cell) {
  const key = cell.dataset.routeKey;

  // 識別キーがないセルは処理しない
  if (!key) {
    return;
  }

  // すでに選択されている場合は解除する
  if (requiredRouteCells.has(key)) {
    requiredRouteCells.delete(key);
  } else {
    // 選択されていない場合は必須セルに追加する
    requiredRouteCells.add(key);
  }

  // 必須セルの選択を変更したので、以前の最適化結果を無効にする
  optimizedRouteCells.clear();

  // 表示中のすべてのセルの見た目を更新する
  const cells = gachaList.querySelectorAll("[data-route-key]");

  for (const targetCell of cells) {
    updateRouteCellAppearance(targetCell);
  }

  // 前回の最適化結果を消す
  optimizationResults.replaceChildren();

  // 選択中のセル数を表示する
  optimizationMessage.textContent =
    requiredRouteCells.size > 0
      ? `必須通過セル：${requiredRouteCells.size}個選択中。最適化を実行してください。`
      : "必須通過セルの指定を解除しました。最適化を実行してください。";
}


// --------------------------------------------------
// セルクリックのイベント処理
// --------------------------------------------------

// gachaList全体にクリックイベントを設定する
// 個々のセルではなく親要素に設定することで、
// 解析結果を再描画した後のセルにも対応できる
gachaList.addEventListener("click", (event) => {
  // クリックされた場所から、最も近いセルを探す
  const cell = event.target.closest("td[data-route-key]");

  // セル以外をクリックした場合は何もしない
  if (!cell || !gachaList.contains(cell)) {
    return;
  }

  // 必須通過セルの選択・解除を行う
  toggleRequiredRouteCell(cell);
});


// --------------------------------------------------
// ガチャデータの読み込み
// --------------------------------------------------

async function loadGameData() {
  try {
    // Viteの公開ベースURLを使って、ガチャデータの場所を組み立てる。
    // GitHub Pagesのようにサイトがサブフォルダーで公開されていても、
    // 正しい場所からJSONファイルを読み込める。
    const dataBaseUrl = import.meta.env.BASE_URL;

    // ガチャデータを読み込む
    const response = await fetch(
      `${dataBaseUrl}data/gacha-jp.json`
    );

    if (!response.ok) {
      throw new Error(
        `ガチャデータを読み込めませんでした（HTTP ${response.status}）。` 
      );
    }

    // JSON形式のデータを読み込む。
    const loadedGameData = await response.json();

    // JSONの中身がnull、または必要なデータを持たない場合はここで止める。
    // これにより、後の処理で「nullのeventsを読み取る」エラーになるのを防ぐ。
    if (
      !loadedGameData ||
      typeof loadedGameData !== "object" ||
      !loadedGameData.events ||
      typeof loadedGameData.events !== "object" ||
      !loadedGameData.gacha ||
      typeof loadedGameData.gacha !== "object" ||
      !loadedGameData.cats ||
      typeof loadedGameData.cats !== "object"
    ) {
      throw new Error(
        "ガチャデータの内容が正しくありません。public/data/gacha-jp.jsonを確認してください。"
      );
    }

    // 必要なデータがそろっていることを確認してから使用する。
    gameData = loadedGameData;

    // 限定キャラクターのデータを読み込む
    const limitedResponse = await fetch(
      `${dataBaseUrl}data/limited-cats-jp.json`
    );

    if (!limitedResponse.ok) {
      throw new Error(
        "限定キャラクターのデータを読み込めませんでした。"
      );
    }

    const limitedData = await limitedResponse.json();

    // 季節限定・祭限定・選抜限定のIDを集める
    const limitedCats = [
      ...limitedData.categories.seasonal,
      ...limitedData.categories.festival,
      ...limitedData.categories.selection
    ];

    // IDをSetに保存する
    limitedCatIds = new Set(
      limitedCats.map(cat => String(cat.id))
    );

    // ガチャ一覧を作成する
    createEventOptions();

    message.textContent =
      "ガチャデータの読み込みが完了しました。";

  } catch (error) {
    message.textContent = error.message;
    console.error(error);
  }
}


// --------------------------------------------------
// ガチャの選択肢を作成
// --------------------------------------------------

function createEventOptions() {
  const events = Object.entries(gameData.events).reverse();

  for (const [eventKey, eventData] of events) {
    const option = document.createElement("option");

    option.value = eventKey;

    const startDate = eventData.start_on
      ? eventData.start_on.replaceAll("-", "/")
      : "開始日不明";

    const endDate = eventData.end_on
      ? eventData.end_on.replaceAll("-", "/")
      : "終了日不明";

    option.textContent =
      `${eventData.name}（${startDate} ～ ${endDate}）`;

    eventSelect.appendChild(option);
  }
}


// --------------------------------------------------
// 指定期間に開催されているガチャを検索
// --------------------------------------------------

function searchEventsByDate() {
  try {
    const startDate = searchStartDate.value;
    const endDate = searchEndDate.value;

    if (startDate === "") {
      throw new Error("開催開始日を選択してください。");
    }

    if (endDate === "") {
      throw new Error("開催終了日を選択してください。");
    }

    if (startDate > endDate) {
      throw new Error(
        "終了日は開始日以降の日付にしてください。"
      );
    }

    dateEventList.replaceChildren();

    const normalEvents = [];
    const platinumEvents = [];
    const legendEvents = [];

    const events = Object.entries(gameData.events);

    for (const [eventKey, eventData] of events) {
      if (!eventData.start_on || !eventData.end_on) {
        continue;
      }

      const overlaps =
        eventData.start_on <= endDate &&
        eventData.end_on >= startDate;

      if (!overlaps) {
        continue;
      }

      if (eventData.platinum === "platinum") {
        platinumEvents.push([eventKey, eventData]);
      } else if (eventData.platinum === "legend") {
        legendEvents.push([eventKey, eventData]);
      } else {
        normalEvents.push([eventKey, eventData]);
      }
    }

    // 最新開催日のガチャだけを残す
    function getLatestEvents(eventList) {
      if (eventList.length === 0) {
        return [];
      }

      const latestDate = eventList.reduce(
        (latest, [, eventData]) => {
          return eventData.start_on > latest
            ? eventData.start_on
            : latest;
        },
        eventList[0][1].start_on
      );

      return eventList.filter(
        ([, eventData]) => eventData.start_on === latestDate
      );
    }

    const resultEvents = [
      ...normalEvents,
      ...getLatestEvents(platinumEvents),
      ...getLatestEvents(legendEvents)
    ];

    resultEvents.sort((a, b) => {
      return b[1].start_on.localeCompare(a[1].start_on);
    });

    for (const [eventKey, eventData] of resultEvents) {
      const option = document.createElement("option");

      option.value = eventKey;
      option.selected = true;

      const eventStart = eventData.start_on.replaceAll("-", "/");
      const eventEnd = eventData.end_on.replaceAll("-", "/");

      option.textContent =
        `${eventData.name}（${eventStart} ～ ${eventEnd}）`;

      dateEventList.appendChild(option);
    }

    dateSearchMessage.textContent =
      `${resultEvents.length}件のガチャが見つかりました。`;

    if (resultEvents.length === 0) {
      dateSearchMessage.textContent =
        "指定した期間に該当するガチャはありませんでした。";
    }

  } catch (error) {
    dateSearchMessage.textContent = error.message;
    dateEventList.replaceChildren();
  }
}


// --------------------------------------------------
// レア度に応じたCSSクラスを取得
// --------------------------------------------------

function getRarityClass(rarity) {
  if (rarity === 2) {
    return "rare";
  } else if (rarity === 3) {
    return "super";
  } else if (rarity === 4) {
    return "uber";
  } else if (rarity === 5) {
    return "legend";
  }

  return "";
}


// --------------------------------------------------
// 限定キャラクターかどうかを判定
// --------------------------------------------------

function isLimitedCat(cat) {
  if (!cat || cat.id === undefined || cat.id === null) {
    return false;
  }

  return limitedCatIds.has(String(cat.id));
}


// --------------------------------------------------
// キャラクター名と特殊移動を表示するセルを作成
// --------------------------------------------------

function createCatCell(cat, position, eventKey, track, sequence) {
  const cell = document.createElement("td");

  cell.className = getRarityClass(cat.rarity);

  // 通常枠のセルとして登録する
  applyRouteHighlight(
    cell,
    eventKey,
    sequence,
    track,
    "normal"
  );

  const name = document.createElement("div");

  name.textContent = cat.name;

  if (isLimitedCat(cat)) {
    name.classList.add("limited");
  }

  cell.appendChild(name);

  if (cat.rerolled) {
    const movement = document.createElement("div");

    movement.className = "move";

    movement.textContent =
      `${position} → ${cat.rerolled.destination}（${cat.rerolled.name}）`;

    cell.appendChild(movement);
  }

  return cell;
}


// --------------------------------------------------
// 確定キャラクターを表示するセルを作成
// --------------------------------------------------

function createGuaranteedCell(cat, eventKey, track, sequence) {
  const cell = document.createElement("td");

  // 確定キャラクターが存在しない場合は空セルにする
  if (!cat.guaranteed) {
    return cell;
  }

  cell.className = getRarityClass(cat.guaranteed.rarity);

  // 確定枠のセルとして登録する
  applyRouteHighlight(
    cell,
    eventKey,
    sequence,
    track,
    "guaranteed"
  );

  const name = document.createElement("div");

  name.textContent = cat.guaranteed.name;

  if (isLimitedCat(cat.guaranteed)) {
    name.classList.add("limited");
  }

  cell.appendChild(name);

  if (cat.guaranteed.nextPosition) {
    const movement = document.createElement("div");

    movement.className = "move";

    movement.textContent =
      `→ ${cat.guaranteed.nextPosition}`;

    cell.appendChild(movement);
  }

  return cell;
}

// --------------------------------------------------
// ガチャの更新日から表示期間を作成
// --------------------------------------------------

function addOneDay(date) {
  const nextDate = new Date(`${date}T00:00:00`);

  nextDate.setDate(nextDate.getDate() + 1);

  return [
    nextDate.getFullYear(),
    String(nextDate.getMonth() + 1).padStart(2, "0"),
    String(nextDate.getDate()).padStart(2, "0")
  ].join("-");
}


// 更新日を境界にして期間を作成する
function createUpdatePeriods(startDate, endDate) {

  // 検索終了日の翌日を取得する
  const endExclusive = addOneDay(endDate);

  // 全ガチャの開催開始日を集める
  const updateDates = [
    ...new Set(
      Object.values(gameData.events)
        .map(event => event.start_on)
        .filter(date =>
          date &&
          date > startDate &&
          date < endExclusive
        )
    )
  ];

  // 更新日を古い順に並べる
  updateDates.sort();

  // 期間の境界となる日付をまとめる
  const boundaries = [
    startDate,
    ...updateDates,
    endExclusive
  ];

  // 境界から期間を作る
  const periods = [];

  for (let i = 0; i < boundaries.length - 1; i++) {

    periods.push({
      startDate: boundaries[i],
      endExclusive: boundaries[i + 1],
      displayEnd: boundaries[i + 1] === endExclusive
        ? endDate
        : boundaries[i + 1]
    });

  }

  return periods;
}


// --------------------------------------------------
// ガチャが指定期間に開催されているか判定
// --------------------------------------------------

function isEventActiveInPeriod(eventData, period) {

  // 期間の終了時点より前に開催開始しているか
  const startsBeforeEnd =
    eventData.start_on < period.endExclusive;

  // 期間の開始時点より後まで開催しているか
  const endsAfterStart =
    eventData.end_on > period.startDate;

  // 開始日と終了日が同じ1日限定のガチャ
  const isOneDayEvent =
    eventData.start_on === eventData.end_on &&
    eventData.start_on === period.startDate;

  return (
    startsBeforeEnd &&
    (endsAfterStart || isOneDayEvent)
  );
}

// --------------------------------------------------
// 通常の解析結果をガチャごとのカードに表示
// --------------------------------------------------

function renderResults(
  result,
  eventName,
  eventKey,
  targetContainer = gachaList
) {
  const card = document.createElement("div");

  card.className = "gacha-card";

  const title = document.createElement("h3");

  title.textContent = eventName;

  card.appendChild(title);

  const hasGuaranteed = result.guaranteedRolls > 0;

  const table = document.createElement("table");

  table.className = hasGuaranteed
    ? "track-table guaranteed-table"
    : "track-table normal-table";

  const thead = document.createElement("thead");

  const headerRow = document.createElement("tr");

  const headers = hasGuaranteed
    ? ["回数", "Aトラック", "A確定枠", "Bトラック", "B確定枠"]
    : ["回数", "Aトラック", "Bトラック"];

  for (const header of headers) {
    const th = document.createElement("th");

    th.textContent = header;

    headerRow.appendChild(th);
  }

  thead.appendChild(headerRow);

  table.appendChild(thead);

  const tbody = document.createElement("tbody");

  result.rows.forEach((row, index) => {
    const tr = document.createElement("tr");

    const numberCell = document.createElement("td");

    numberCell.textContent = index + 1;

    tr.appendChild(numberCell);

    const sequence = index + 1;

    const cellA = createCatCell(
      row.A,
      row.positionA,
      eventKey,
      "A",
      sequence
    );

    const cellB = createCatCell(
      row.B,
      row.positionB,
      eventKey,
      "B",
      sequence
    );

    tr.appendChild(cellA);

    if (hasGuaranteed) {
      tr.appendChild(
        createGuaranteedCell(
          row.A,
          eventKey,
          "A",
          sequence
        )
      );
    }

    tr.appendChild(cellB);

    if (hasGuaranteed) {
      tr.appendChild(
        createGuaranteedCell(
          row.B,
          eventKey,
          "B",
          sequence
        )
      );
    }

    tbody.appendChild(tr);
  });

  table.appendChild(tbody);

  card.appendChild(table);

  targetContainer.appendChild(card);

  const tableWidth = table.offsetWidth;
}

// --------------------------------------------------
// 通常のSeed解析
// --------------------------------------------------

function analyze() {

  try {

    // ガチャ名から選択されたイベントキーを取得する
    const directEventKeys = Array.from(
      eventSelect.selectedOptions
    ).map(option => option.value);

    // 日付検索結果から選択されたイベントキーを取得する
    const dateEventKeys = Array.from(
      dateEventList.selectedOptions
    ).map(option => option.value);

    // 選択されたガチャを統合し、重複を取り除く
    const selectedEventKeys = [
      ...new Set([
        ...directEventKeys,
        ...dateEventKeys
      ])
    ];

    // Seedの入力値を取得する
    const seed = Number(seedInput.value);

    // 解析回数を取得する
    const count = Number(countInput.value);

    // Seedが入力されているか確認する
    if (seedInput.value.trim() === "") {
      throw new Error("Seedを入力してください。");
    }

    // Seedの範囲を確認する
    if (
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed > 0xffffffff
    ) {
      throw new Error(
        "Seedは0以上4294967295以下の整数にしてください。"
      );
    }

    // ガチャが選択されているか確認する
    if (selectedEventKeys.length === 0) {
      throw new Error("ガチャを1つ以上選択してください。");
    }

    // 解析回数を確認する
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > 1000
    ) {
      throw new Error(
        "解析回数は1以上1000以下にしてください。"
      );
    }

    // 表示する期間を取得する
    let startDate = searchStartDate.value;
    let endDate = searchEndDate.value;

    // 日付が両方入力されていない場合は選択ガチャから範囲を決める
    if (!startDate && !endDate) {

      const selectedEvents = selectedEventKeys
        .map(key => gameData.events[key])
        .filter(event =>
          event &&
          event.start_on &&
          event.end_on
        );

      if (selectedEvents.length === 0) {
        throw new Error(
          "表示するガチャの開催期間を取得できませんでした。"
        );
      }

      startDate = selectedEvents.reduce(
        (minimum, event) =>
          event.start_on < minimum
            ? event.start_on
            : minimum,
        selectedEvents[0].start_on
      );

      endDate = selectedEvents.reduce(
        (maximum, event) =>
          event.end_on > maximum
            ? event.end_on
            : maximum,
        selectedEvents[0].end_on
      );

    } else if (!startDate || !endDate) {

      throw new Error(
        "開催開始日と開催終了日の両方を入力してください。"
      );

    }

    // 日付の順番を確認する
    if (startDate > endDate) {
      throw new Error(
        "終了日は開始日以降の日付にしてください。"
      );
    }

    // 前回の解析結果を消す
    gachaList.replaceChildren();

    // 更新日ごとの表示期間を作成する
    const periods = createUpdatePeriods(
      startDate,
      endDate
    );

    // ガチャごとの解析結果を保存する
    const resultCache = new Map();

    // 実際に表示したガチャの数
    let displayedCount = 0;

    // ガチャを表示した期間の数
    let displayedPeriodCount = 0;

    // 期間を古い順に処理する
    for (const period of periods) {

      // この期間全体の表示領域を作成する
      const periodContainer = document.createElement("div");

      periodContainer.className = "gacha-period";

      // ガチャカードを横並びにする領域を作成する
      const cardsContainer = document.createElement("div");

      cardsContainer.className = "gacha-period-cards";

      // 期間の見出しを作成する
      const periodTitle = document.createElement("h2");

      const displayStart =
        period.startDate.replaceAll("-", "/");

      const displayEnd =
        period.displayEnd.replaceAll("-", "/");

      periodTitle.textContent =
        `${displayStart} ～ ${displayEnd}`;

      periodContainer.appendChild(periodTitle);

      // この期間にガチャが存在するか確認する
      let hasEvent = false;

      // 選択されたガチャを確認する
      for (const eventKey of selectedEventKeys) {

        // ガチャのデータを取得する
        const eventData = gameData.events[eventKey];

        // 開催期間が不明なガチャは除外する
        if (
          !eventData ||
          !eventData.start_on ||
          !eventData.end_on
        ) {
          continue;
        }

        // この期間に開催されていない場合は除外する
        if (!isEventActiveInPeriod(eventData, period)) {
          continue;
        }

        // まだ解析していないガチャの場合
        if (!resultCache.has(eventKey)) {

          // Seed解析を実行する
          const result = calculateTracks({
            seed: seed,
            eventKey: eventKey,
            gameData: gameData,
            count: count
          });

          // 解析結果を保存する
          resultCache.set(eventKey, result);

        }

        // 保存済みの解析結果を取得する
        const result = resultCache.get(eventKey);

        // ガチャの表をこの期間の領域に追加する
        renderResults(
          result,
          eventData.name,
          eventKey,
          cardsContainer
        );

        // 表示数を増やす
        displayedCount++;

        hasEvent = true;

      }

      // この期間にガチャが存在する場合だけ画面に追加する
      if (hasEvent) {

        // ガチャカードの領域を期間全体に追加する
        periodContainer.appendChild(cardsContainer);

        // 期間全体を画面に追加する
        gachaList.appendChild(periodContainer);

        displayedPeriodCount++;

      }

    }

    // 一つも表示できなかった場合
    if (displayedCount === 0) {
      throw new Error(
        "指定された期間に表示できるガチャはありませんでした。"
      );
    }

    // 表示済みのセルの見た目を更新する
    const cells = gachaList.querySelectorAll(
      "[data-route-key]"
    );

    for (const cell of cells) {
      updateRouteCellAppearance(cell);
    }

    // 完了メッセージを表示する
    message.textContent =
      `${displayedCount}件のガチャを` +
      `${displayedPeriodCount}期間に分けて表示しました。`;

  } catch (error) {

    // 表示済みの結果を消す
    gachaList.replaceChildren();

    // エラーメッセージを表示する
    message.textContent = error.message;

    // エラーの詳細をコンソールに表示する
    console.error(error);

  }

}


// --------------------------------------------------
// 最適化ルートの連続した同じ引き方をまとめる
// --------------------------------------------------

function groupConsecutiveSteps(route) {
  const groups = [];

  for (const step of route) {
    const previousGroup = groups[groups.length - 1];

    const canGroup =
      previousGroup &&
      previousGroup.eventKey === step.eventKey &&
      previousGroup.date === step.date &&
      previousGroup.action === step.action &&
      previousGroup.actionLabel === step.actionLabel;

    if (canGroup) {
      previousGroup.steps.push(step);
    } else {
      groups.push({
        eventKey: step.eventKey,
        eventName: step.eventName,
        date: step.date,
        action: step.action,
        actionLabel: step.actionLabel,
        steps: [step],
      });
    }
  }

  return groups;
}


// --------------------------------------------------
// 最適化ルートのセルを灰色表示の対象に登録
// --------------------------------------------------

function applyOptimizationRouteHighlights(result) {
  // 前回の最適化ルートを消す
  optimizedRouteCells.clear();

  // 成功した最適化結果だけを灰色表示の対象にする
  if (result.status === "ok") {
    for (const step of result.route ?? []) {
      for (const draw of step.draws ?? []) {
        const sequence = Number(draw.sequence);

        const track = draw.track;

        const type = draw.isGuaranteed
          ? "guaranteed"
          : "normal";

        if (
          !Number.isInteger(sequence) ||
          sequence < 1 ||
          (track !== "A" && track !== "B")
        ) {
          continue;
        }

        const key = createRouteCellKey(
          step.eventKey,
          sequence,
          track,
          type
        );

        optimizedRouteCells.add(key);
      }
    }
  }

  // 表示中のすべてのセルに表示状態を反映する
  const cells = gachaList.querySelectorAll(
    "[data-route-key]"
  );

  for (const cell of cells) {
    updateRouteCellAppearance(cell);
  }
}


// --------------------------------------------------
// 最適化結果を画面に表示
// --------------------------------------------------

function renderOptimizationResults(result) {
  optimizationResults.replaceChildren();

  // ----------------------------------------------
  // 必須セルを通るルートが見つからなかった場合
  // ----------------------------------------------

  if (result.status === "required-conditions-unreachable" || result.status === "required-characters-unreachable") {
    const errorText = document.createElement("p");
    errorText.textContent = result.message ?? "指定したキャラクターを獲得できるルートは見つかりませんでした。";
    optimizationResults.appendChild(errorText);
    return;
  }

  if (result.status === "required-cells-unreachable") {
    const errorText = document.createElement("p");

    errorText.textContent =
      "指定したセルをすべて通るルートは見つかりませんでした。";

    optimizationResults.appendChild(errorText);

    return;
  }

  if (result.status === "required-cells-conflict") {
    const errorText = document.createElement("p");
    errorText.textContent = result.message ??
      "同じSeed位置に、異なるガチャの必須セルが指定されています。";
    optimizationResults.appendChild(errorText);
    return;
  }

  // ----------------------------------------------
  // 探索上限に達して判定できなかった場合
  // ----------------------------------------------

  if (result.status === "search-incomplete") {
    const errorText = document.createElement("p");

    errorText.textContent =
      "探索上限に達したため、指定した必須条件を満たすルートが存在するか判定できませんでした。探索上限を増やして再実行してください。";

    optimizationResults.appendChild(errorText);

    return;
  }

  // ----------------------------------------------
  // 対象となるガチャがない場合
  // ----------------------------------------------

  if (result.status === "no-events") {
    const emptyMessage = document.createElement("p");

    emptyMessage.textContent = result.message;

    optimizationResults.appendChild(emptyMessage);

    return;
  }

  // ----------------------------------------------
  // 結果が正常でない場合
  // ----------------------------------------------

  if (result.status !== "ok") {
    const errorText = document.createElement("p");

    errorText.textContent =
      result.message ?? "最適化に失敗しました。";

    optimizationResults.appendChild(errorText);

    return;
  }

  // ----------------------------------------------
  // 結果の概要
  // ----------------------------------------------

  const summaryTitle = document.createElement("h3");

  summaryTitle.textContent = "最適化結果";

  optimizationResults.appendChild(summaryTitle);

  const countText = document.createElement("p");

  countText.textContent =
    `獲得種類数：合計 ${result.summary.distinctTotal}種類 ` +
    `（伝説レア ${result.summary.distinctLegend}種類、` +
    `超激レア ${result.summary.distinctUber}種類）`;

  optimizationResults.appendChild(countText);

  const resourceText = document.createElement("p");

  resourceText.textContent =
    `使用回数：${result.summary.pullsUsed}回 ／ ` +
    `残りレアチケット：${result.summary.remainingResources.rareTickets}枚 ／ ` +
    `残りネコカン：${result.summary.remainingResources.catFood}個 ／ ` +
    `残り資源で可能な追加抽選：最大${result.summary.remainingDrawBudget}回`;

  optimizationResults.appendChild(resourceText);

  const singleText = document.createElement("p");

  singleText.textContent =
    `ネコカン単発使用回数：${result.summary.catFoodSingles}回`;

  optimizationResults.appendChild(singleText);

  const accuracyText = document.createElement("p");

  accuracyText.textContent = result.optimalityGuaranteed
    ? `最適解を確認済み（探索状態数：${result.statesVisited}）`
    : `探索上限に達したため、最適解は保証されません（探索状態数：${result.statesVisited}）`;

  optimizationResults.appendChild(accuracyText);

  // 必須セルを指定していた場合は、その条件を満たしたことを表示する
  if (requiredRouteCells.size > 0) {
    const requiredText = document.createElement("p");

    requiredText.textContent =
      `指定した必須通過セル ${requiredRouteCells.size}個をすべて通るルートです。`;

    optimizationResults.appendChild(requiredText);
  }

  // ----------------------------------------------
  // 獲得予定キャラクター
  // ----------------------------------------------

  const characterTitle = document.createElement("h4");

  characterTitle.textContent = "獲得予定キャラクター";

  optimizationResults.appendChild(characterTitle);

  const characterList = document.createElement("ul");

  for (const cat of [
    ...result.summary.legendCharacters.map(cat => ({
      ...cat,
      label: "伝説レア"
    })),

    ...result.summary.uberCharacters.map(cat => ({
      ...cat,
      label: "超激レア"
    }))
  ]) {
    const item = document.createElement("li");

    item.textContent =
      `${cat.label}：${cat.name}（ID：${cat.id}）`;

    characterList.appendChild(item);
  }

  if (characterList.children.length === 0) {
    const item = document.createElement("li");

    item.textContent =
      "伝説レア・超激レアの獲得予定はありません。";

    characterList.appendChild(item);
  }

  optimizationResults.appendChild(characterList);

  // ----------------------------------------------
  // 最適ルート
  // ----------------------------------------------

  const routeTitle = document.createElement("h4");

  routeTitle.textContent = "最適ルート";

  optimizationResults.appendChild(routeTitle);

  const groupedRoute = groupConsecutiveSteps(result.route);

  const routeList = document.createElement("ol");

  for (const group of groupedRoute) {
    const stepItem = document.createElement("li");

    const repeatCount = group.steps.length;

    const repeatLabel = repeatCount > 1
      ? ` ×${repeatCount}`
      : "";

    const totalPullCount = group.steps.reduce(
      (total, step) => {
        return total + step.pullCount;
      },
      0
    );

    const stepTitle = document.createElement("p");

    stepTitle.textContent =
      `${group.date} ／ ${group.eventName} ／ ` +
      `${group.actionLabel}${repeatLabel} ` +
      `（合計${totalPullCount}回抽選）`;

    stepItem.appendChild(stepTitle);

    const drawList = document.createElement("ul");

    group.steps.forEach((step, stepIndex) => {
      for (const draw of step.draws) {
        if (
          draw.rarityLabel !== "伝説レア" &&
          draw.rarityLabel !== "超激レア"
        ) {
          continue;
        }

        const drawItem = document.createElement("li");

        const labels = [];

        if (draw.isRerolled) {
          labels.push("再抽選");
        }

        if (draw.isGuaranteed) {
          labels.push("確定枠");
        }

        const repeatNumber = repeatCount > 1
          ? `［${stepIndex + 1}回目］`
          : "";

        drawItem.textContent =
          `${repeatNumber}${draw.position}：` +
          `${draw.name}（${draw.rarityLabel}）` +
          (labels.length
            ? `［${labels.join("・")}］`
            : "");

        drawList.appendChild(drawItem);
      }
    });

    if (drawList.children.length > 0) {
      stepItem.appendChild(drawList);
    }

    routeList.appendChild(stepItem);
  }

  optimizationResults.appendChild(routeList);

  // ----------------------------------------------
  // 注意事項
  // ----------------------------------------------

  if (result.warnings?.length) {
    const warningTitle = document.createElement("h4");

    warningTitle.textContent = "注意事項";

    optimizationResults.appendChild(warningTitle);

    const warningList = document.createElement("ul");

    for (const warning of result.warnings) {
      const item = document.createElement("li");

      item.textContent = warning;

      warningList.appendChild(item);
    }

    optimizationResults.appendChild(warningList);
  }

  // ----------------------------------------------
  // CSV・PDF・共有の出力ボタン
  // ----------------------------------------------

  const outputTitle = document.createElement("h4");
  outputTitle.textContent = "結果の出力・共有";
  optimizationResults.appendChild(outputTitle);

  const outputButtons = document.createElement("div");
  outputButtons.style.display = "flex";
  outputButtons.style.flexWrap = "wrap";
  outputButtons.style.gap = "8px";

  const csvButton = document.createElement("button");
  csvButton.type = "button";
  csvButton.textContent = "CSVで保存";
  csvButton.addEventListener("click", exportLatestResultCsv);

  const pdfButton = document.createElement("button");
  pdfButton.type = "button";
  pdfButton.textContent = "PDFとして保存・印刷";
  pdfButton.addEventListener("click", printLatestResult);

  const shareButton = document.createElement("button");
  shareButton.type = "button";
  shareButton.textContent = "結果を共有";
  shareButton.addEventListener("click", shareLatestResult);

  outputButtons.append(csvButton, pdfButton, shareButton);
  optimizationResults.appendChild(outputButtons);
}


// --------------------------------------------------
// 予算内で最適なガチャルートを計算
// --------------------------------------------------

async function optimizeRoute() {
  try {
    if (!gameData) {
      throw new Error(
        "ガチャデータを読み込んでから実行してください。"
      );
    }

    const seedText = seedInput.value.trim();

    const seed = Number(seedText);

    if (
      seedText === "" ||
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed > 0xffffffff
    ) {
      throw new Error(
        "Seedは0以上4294967295以下の整数にしてください。"
      );
    }

    const startDate = searchStartDate.value;

    const endDate = searchEndDate.value;

    if (!startDate || !endDate) {
      throw new Error(
        "最適化する開催開始日と開催終了日を選択してください。"
      );
    }

    if (startDate > endDate) {
      throw new Error(
        "開催終了日は開始日以降の日付にしてください。"
      );
    }

    // 画面上で通常選択されているガチャを取得する。
    const selectedEventKeys = [
      ...new Set([
        ...Array.from(eventSelect.selectedOptions)
          .map(option => option.value),

        ...Array.from(dateEventList.selectedOptions)
          .map(option => option.value)
      ])
    ].filter(Boolean);

    // 必須セルのキーは「ガチャキー|抽選番号|トラック|枠種別」。
    // 必須セルのガチャは、画面上で未選択でも探索対象へ追加する。
    const requiredEventKeys = [...new Set(
      [...requiredRouteCells].map((key) => {
        const separatorIndex = key.indexOf("|");

        if (separatorIndex <= 0) {
          throw new Error(
            `必須通過セルのキーが不正です：${key}`
          );
        }

        return key.slice(0, separatorIndex);
      })
    )];

    // 必須セルが参照しているガチャがデータに存在するか確認する。
    const missingRequiredEventKeys = requiredEventKeys.filter(
      eventKey => !gameData.events?.[eventKey]
    );

    if (missingRequiredEventKeys.length > 0) {
      throw new Error(
        "必須セルに指定されたガチャのデータが見つかりません：" +
        missingRequiredEventKeys.join("、")
      );
    }

    // 通常選択したガチャと必須セルのガチャを統合する。
    const selectedEventKeySet = new Set(selectedEventKeys);
    const optimizationEventKeys = [...new Set([
      ...selectedEventKeys,
      ...requiredEventKeys,
    ])];

    // 自動追加されたガチャが分かるよう、画面にも名前を表示する。
    const autoAddedEventNames = requiredEventKeys
      .filter(eventKey => !selectedEventKeySet.has(eventKey))
      .map(eventKey => gameData.events[eventKey].name ?? eventKey);

    const autoAddedEventNotice = autoAddedEventNames.length > 0
      ? `必須セルに指定された未選択ガチャを自動追加しました：${autoAddedEventNames.join("、")}\n`
      : "";

    // 通常選択も必須セル指定もない場合だけエラーにする。
    if (optimizationEventKeys.length === 0) {
      throw new Error(
        "最適化するガチャを選択するか、必須通過セルを1つ以上指定してください。"
      );
    }

    const rareTickets = Number(rareTicketsInput.value);

    const catFood = Number(catFoodInput.value);

    // 探索状態数の上限を取得する
    const maxStates = Number(maxStatesInput.value);

    if (
      !Number.isSafeInteger(rareTickets) ||
      rareTickets < 0
    ) {
      throw new Error(
        "レアチケットは0以上の整数にしてください。"
      );
    }

    if (
      !Number.isSafeInteger(catFood) ||
      catFood < 0
    ) {
      throw new Error(
        "ネコカンは0以上の整数にしてください。"
      );
    }


    // 探索状態数の上限を確認する
    if (
      !Number.isSafeInteger(maxStates) ||
      maxStates < 1
    ) {
      throw new Error(
        "探索状態数の上限は1以上の整数にしてください。"
      );
    }

    optimizeButton.disabled = true;

    optimizationMessage.textContent =
      autoAddedEventNotice +
      (requiredRouteCells.size > 0
        ? `必須通過セル${requiredRouteCells.size}個を通るルートを探索しています……\n`
        : "最適ルートを計算しています……\n") +
      `状態数上限の使用率：0.0%（0 / ${maxStates.toLocaleString()} 状態）\n` +
      "※100%は探索上限への到達を示し、最適解の確定を意味しません。";

    optimizationResults.replaceChildren();

    // ブラウザに計算中の表示を更新させる
    await new Promise(resolve => setTimeout(resolve, 0));

    // 最適化エンジンをWorkerで実行する
const result = await runOptimizationInWorker({
  data: createOptimizationData(optimizationEventKeys, [...requiredCatIds]),

  seed: seed,

  startDate: startDate,

  endDate: endDate,

  eventKeys: optimizationEventKeys,

  resources: {
    rareTickets: rareTickets,
    catFood: catFood
  },

  maxStates: maxStates,

  // 選択された必須通過セルと、獲得したいキャラクターを渡す。
  requiredCells: [...requiredRouteCells],
  requiredCatIds: [...requiredCatIds]
}, (progress) => {
  // 進捗率は「探索状態数 ÷ 設定した状態数上限」で計算する。
  // 100%は状態数上限に到達した意味であり、最適解の確定を意味しない。
  const percentage = Math.min(
    100,
    (progress.statesVisited / progress.maxStates) * 100
  );

  // 上限に到達する前に、丸めによって100.0%と表示されないようにする。
  const displayedPercentage = progress.stateLimitReached
    ? "100.0"
    : Math.min(99.9, Math.floor(percentage * 10) / 10).toFixed(1);

  const progressText =
    `状態数上限の使用率：${displayedPercentage}% ` +
    `（${progress.statesVisited.toLocaleString()} / ` +
    `${progress.maxStates.toLocaleString()} 状態）\n` +
    "※100%は探索上限への到達を示し、最適解の確定を意味しません。";

  optimizationMessage.textContent =
    autoAddedEventNotice +
    (requiredRouteCells.size > 0
      ? `必須通過セル${requiredRouteCells.size}個を通るルートを探索しています……\n`
      : "最適ルートを計算しています……\n") +
    progressText;
});

    // 出力機能で使うため、計算結果と条件を保存する。
    latestOptimizationResult = result;
    latestOptimizationSettings = getCurrentOptimizationSettings();

    // 最適化ルートに含まれるセルを灰色表示の対象にする
    applyOptimizationRouteHighlights(result);

    // 計算結果を画面に表示する
    renderOptimizationResults(result);

    // 結果の状態に応じてメッセージを変更する
    if (result.status === "ok") {
      optimizationMessage.textContent =
        autoAddedEventNotice +
        (requiredRouteCells.size > 0
          ? `最適化が完了しました。指定した必須通過セル${requiredRouteCells.size}個をすべて通過します。`
          : "最適ルートの計算が完了しました。");

    } else if (result.status === "required-cells-unreachable") {
      optimizationMessage.textContent =
        autoAddedEventNotice +
        "指定したセルをすべて通るルートは見つかりませんでした。";

    } else if (result.status === "required-cells-conflict") {
      optimizationMessage.textContent =
        autoAddedEventNotice +
        (result.message ?? "同じSeed位置に、異なるガチャの必須セルが指定されています。");

    } else if (result.status === "search-incomplete") {
      optimizationMessage.textContent =
        autoAddedEventNotice +
        "探索上限に達したため、必須セルを通るルートが存在するか判定できませんでした。";

    } else {
      optimizationMessage.textContent =
        autoAddedEventNotice +
        (result.message ?? "最適化を完了できませんでした。");
    }

  } catch (error) {
    optimizationMessage.textContent = error.message;

    optimizationResults.replaceChildren();

    console.error(error);

  } finally {
    optimizeButton.disabled = false;
  }
}


// --------------------------------------------------
// 最適化結果のCSV出力
// --------------------------------------------------

function exportLatestResultCsv() {
  const result = latestOptimizationResult;
  if (!result || result.status !== "ok") return;

  const rows = [
    ["項目", "内容"],
    ["Seed", latestOptimizationSettings?.seed ?? ""],
    ["獲得種類数", result.summary.distinctTotal],
    ["伝説レア種類数", result.summary.distinctLegend],
    ["超激レア種類数", result.summary.distinctUber],
    ["使用抽選回数", result.summary.pullsUsed],
    ["ネコカン単発回数", result.summary.catFoodSingles],
    ["11連回数", result.summary.elevenDraws],
    ["残りレアチケット", result.summary.remainingResources.rareTickets],
    ["残りネコカン", result.summary.remainingResources.catFood],
    [],
    ["日付", "ガチャ", "操作", "抽選位置", "キャラクター", "レア度", "トラック", "確定枠"],
  ];

  for (const step of result.route ?? []) {
    for (const draw of step.draws ?? []) {
      rows.push([
        step.date, step.eventName, step.actionLabel, draw.position,
        draw.name, draw.rarityLabel, draw.track ?? "", draw.isGuaranteed ? "はい" : "いいえ",
      ]);
    }
  }

  const csv = "\uFEFF" + rows.map(row => row.map(value => {
    const text = String(value ?? "");
    return `"${text.replaceAll('"', '""')}"`;
  }).join(",")).join("\r\n");

  downloadTextFile("battle-cats-optimization-result.csv", csv, "text/csv;charset=utf-8");
}

// --------------------------------------------------
// 最適化結果の印刷・PDF保存
// --------------------------------------------------

function printLatestResult() {
  if (!latestOptimizationResult || latestOptimizationResult.status !== "ok") return;

  const popup = window.open("", "_blank");
  if (!popup) {
    featureMessage.textContent = "印刷画面を開けませんでした。ブラウザのポップアップ許可を確認してください。";
    return;
  }

  const content = optimizationResults.innerHTML;
  popup.document.open();
  popup.document.write(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>にゃんこ大戦争 最適化結果</title><style>body{font-family:sans-serif;line-height:1.6;margin:28px;color:#222}button{display:none}h3,h4{margin-top:1.4em}li{margin:4px 0}@media print{body{margin:12mm}}</style></head><body><h1>にゃんこ大戦争 最適化結果</h1>${content}</body></html>`);
  popup.document.close();
  popup.focus();
  // 一部ブラウザではloadイベントが先に発火するため、少し待って印刷する。
  setTimeout(() => popup.print(), 300);
}

// --------------------------------------------------
// 最適化結果の共有
// --------------------------------------------------

async function shareLatestResult() {
  const result = latestOptimizationResult;
  if (!result || result.status !== "ok") return;

  const characters = [
    ...result.summary.legendCharacters.map(cat => `伝説レア：${cat.name}`),
    ...result.summary.uberCharacters.map(cat => `超激レア：${cat.name}`),
  ];

  const shareText = [
    "にゃんこ大戦争 最適化結果",
    `Seed：${latestOptimizationSettings?.seed ?? ""}`,
    `獲得種類数：${result.summary.distinctTotal}種類（伝説レア${result.summary.distinctLegend}・超激レア${result.summary.distinctUber}）`,
    `使用抽選回数：${result.summary.pullsUsed}回`,
    `残りレアチケット：${result.summary.remainingResources.rareTickets}枚`,
    `残りネコカン：${result.summary.remainingResources.catFood}個`,
    "獲得予定キャラクター：",
    ...characters,
    "最適ルート：",
    ...(result.route ?? []).map(step => `${step.date}／${step.eventName}／${step.actionLabel}`),
  ].join("\n");

  try {
    if (navigator.share) {
      await navigator.share({ title: "にゃんこ大戦争 最適化結果", text: shareText });
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(shareText);
      featureMessage.textContent = "共有用の結果をクリップボードにコピーしました。";
    } else {
      downloadTextFile("battle-cats-optimization-result.txt", shareText, "text/plain;charset=utf-8");
    }
  } catch (error) {
    if (error.name !== "AbortError") {
      featureMessage.textContent = `共有に失敗しました：${error.message}`;
    }
  }
}

// --------------------------------------------------
// 追加機能のボタン処理
// --------------------------------------------------

addUnownedButton.addEventListener("click", () => {
  const id = unownedSelect.value;
  if (!id) {
    featureMessage.textContent = "登録するキャラクターを選択してください。";
    return;
  }
  registeredUnownedCatIds.add(String(id));
  saveStoredUnownedIds();
  renderUnownedCatSelector();
  renderUnownedCatList();
  featureMessage.textContent = "未所持キャラクターに登録しました。必要な場合は「条件に追加」にチェックしてください。";
});

saveConditionButton.addEventListener("click", () => {
  const name = savedNameInput.value.trim();
  if (!name) {
    featureMessage.textContent = "保存する条件の名前を入力してください。";
    return;
  }
  const saved = readSavedConditions();
  saved.push({ name, savedAt: new Date().toISOString(), settings: getCurrentOptimizationSettings() });
  try {
    writeSavedConditions(saved);
    renderSavedConditions();
    savedNameInput.value = "";
    featureMessage.textContent = `「${name}」を保存しました。`;
  } catch (error) {
    featureMessage.textContent = `条件を保存できませんでした：${error.message}`;
  }
});

loadConditionButton.addEventListener("click", () => {
  const index = Number(savedConditionsSelect.value);
  const saved = readSavedConditions();
  if (!savedConditionsSelect.value || !saved[index]) {
    featureMessage.textContent = "読み込む条件を選択してください。";
    return;
  }
  try {
    applyOptimizationSettings(saved[index].settings);
    featureMessage.textContent = `「${saved[index].name}」を読み込みました。`;
  } catch (error) {
    featureMessage.textContent = error.message;
  }
});

deleteConditionButton.addEventListener("click", () => {
  const index = Number(savedConditionsSelect.value);
  const saved = readSavedConditions();
  if (!savedConditionsSelect.value || !saved[index]) {
    featureMessage.textContent = "削除する条件を選択してください。";
    return;
  }
  const removed = saved.splice(index, 1)[0];
  writeSavedConditions(saved);
  renderSavedConditions();
  featureMessage.textContent = `「${removed.name}」を削除しました。`;
});

exportConditionsButton.addEventListener("click", () => {
  const payload = {
    app: "BattleCatsSeedAnalyzer",
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    conditions: readSavedConditions(),
    registeredUnownedCatIds: [...registeredUnownedCatIds],
  };
  downloadTextFile("battle-cats-saved-conditions.json", JSON.stringify(payload, null, 2), "application/json;charset=utf-8");
});

importConditionsButton.addEventListener("click", () => importConditionsInput.click());

importConditionsInput.addEventListener("change", async () => {
  const file = importConditionsInput.files?.[0];
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    if (!payload || payload.app !== "BattleCatsSeedAnalyzer" || !Array.isArray(payload.conditions)) {
      throw new Error("このサイトの条件ファイルではありません。");
    }
    const current = readSavedConditions();
    const incoming = payload.conditions.filter(item => item && typeof item.name === "string" && item.settings);
    writeSavedConditions([...current, ...incoming]);
    for (const id of payload.registeredUnownedCatIds ?? []) {
      registeredUnownedCatIds.add(String(id));
    }
    saveStoredUnownedIds();
    renderSavedConditions();
    renderUnownedCatSelector();
    renderUnownedCatList();
    featureMessage.textContent = `${incoming.length}件の条件を読み込みました。`;
  } catch (error) {
    featureMessage.textContent = `JSONを読み込めませんでした：${error.message}`;
  } finally {
    importConditionsInput.value = "";
  }
});

// --------------------------------------------------
// カレンダーボタン
// --------------------------------------------------

document.querySelectorAll(".calendar-button").forEach(button => {
  button.addEventListener("click", () => {
    const targetId = button.dataset.target;

    const dateInput = document.getElementById(targetId);

    if (typeof dateInput.showPicker === "function") {
      dateInput.showPicker();
    } else {
      dateInput.focus();

      dateInput.click();
    }
  });
});


// --------------------------------------------------
// ボタンのイベント登録
// --------------------------------------------------

searchDateButton.addEventListener(
  "click",
  searchEventsByDate
);

analyzeButton.addEventListener(
  "click",
  analyze
);

optimizeButton.addEventListener(
  "click",
  optimizeRoute
);


// --------------------------------------------------
// ページ読み込み時の処理
// --------------------------------------------------

loadGameData();
