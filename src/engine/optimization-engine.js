import {
  RARITY,
  advanceSeed,
  retreatSeed,
  simulateTracks,
} from "./seed-engine.js";

// 必須セルのビットマスクをメモ化用の文字列に変換する。
function requiredMaskKey(mask) {
  return mask.toString(36);
}

// 解析時に先の抽選結果を読み込む行数。
const LOOKAHEAD_ROWS = 64;

// 探索する状態数のデフォルト上限。
const DEFAULT_MAX_STATES = 1_000_000;

// 探索状態数の進捗を通知する間隔。
const PROGRESS_INTERVAL_STATES = 10_000;

// 遷移キャッシュはFIFO方式で上限を設け、巨大な探索でメモリが
// 無制限に増えることを防ぐ。キャッシュ削除は再計算を増やすだけで、
// 探索結果や最適性には影響しない。
const MAX_TRANSITION_CACHE_ENTRIES = 20_000;

// メモ化結果とPareto候補の保存数にも上限を設ける。
// 上限後はキャッシュを追加しないだけなので、正確性は変わらない。
const MAX_MEMO_ENTRIES = 250_000;
const MAX_DOMINANCE_ENTRIES = 100_000;

// 必須セルの通過状況は数値またはBigIntのビットマスクで管理する。
// Setの複製・ソート・文字列化を探索状態ごとに行わない。

// ネコカン11連の消費量。
const CAT_FOOD_ELEVEN_COST = 1500;

// ネコカン11連の抽選回数。
const ELEVEN_PULL_COUNT = 11;

// ステップアップの消費ネコカン。
const CAT_FOOD_STEP_UP_COST = 2100;

// ステップアップの抽選回数。
const STEP_UP_PULL_COUNT = 15;

// --------------------------------------------------
// 入力値の検証
// --------------------------------------------------

function assertSeed(seed) {
  const value = Number(seed);

  if (
    !Number.isInteger(value) ||
    value < 0 ||
    value > 0xFFFFFFFF
  ) {
    throw new Error(
      "seed must be an unsigned 32-bit integer."
    );
  }

  return value >>> 0;
}

function assertCount(value, name) {
  const number = Number(value ?? 0);

  if (!Number.isSafeInteger(number) || number < 0) {
    throw new Error(
      `${name} must be a non-negative integer.`
    );
  }

  return number;
}

function isDate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function dateAfter(date) {
  const value = new Date(`${date}T00:00:00Z`);

  value.setUTCDate(value.getUTCDate() + 1);

  return value.toISOString().slice(0, 10);
}

// --------------------------------------------------
// ガチャの利用可否
// --------------------------------------------------

function eventIsUsable(event) {
  // プラチナ・レジェンド専用チケットガチャは除外。
  // ステップアップは利用可能。
  return !event.platinum;
}

function eventHasValidProbabilities(event) {
  const fields = [
    "rare",
    "supa",
    "uber",
    "legend",
  ];

  for (const field of fields) {
    if (
      !Number.isInteger(event[field]) ||
      event[field] < 0
    ) {
      return false;
    }
  }

  return (
    event.rare +
    event.supa +
    event.uber +
    event.legend
  ) === 10000;
}

// --------------------------------------------------
// 開催期間の整理
// --------------------------------------------------

function makeTimeline(
  data,
  startDate,
  endDate,
  eventKeys,
  warnings
) {
  if (
    !isDate(startDate) ||
    !isDate(endDate) ||
    startDate > endDate
  ) {
    throw new Error(
      "startDate and endDate must be valid YYYY-MM-DD dates, with startDate <= endDate."
    );
  }

  if (
    eventKeys !== null &&
    eventKeys !== undefined &&
    !Array.isArray(eventKeys)
  ) {
    throw new Error(
      "eventKeys must be an array of event keys."
    );
  }

  const selectedEvents =
    eventKeys == null
      ? null
      : new Set(eventKeys);

  const candidates = [];

  // 指定期間と重なる、最適化対象として利用可能なガチャを集める。
  for (const [eventKey, event] of Object.entries(
    data.events ?? {}
  )) {
    if (
      selectedEvents &&
      !selectedEvents.has(eventKey)
    ) {
      continue;
    }

    if (
      !isDate(event.start_on) ||
      !isDate(event.end_on)
    ) {
      continue;
    }

    if (
      event.end_on < startDate ||
      event.start_on > endDate
    ) {
      continue;
    }

    if (!eventIsUsable(event)) {
      if (event.platinum) {
        warnings.add(
          `「${event.name ?? eventKey}」は専用チケットが必要なため除外しました。`
        );
      }

      continue;
    }

    if (!eventHasValidProbabilities(event)) {
      warnings.add(
        `「${event.name ?? eventKey}」は抽選確率のデータが不正なため除外しました。`
      );

      continue;
    }

    const pool = data.gacha?.[String(event.id)];

    if (
      !pool ||
      !Array.isArray(pool.cats) ||
      pool.cats.length === 0
    ) {
      continue;
    }

    candidates.push({
      eventKey,
      event,

      // 開催日の境界判定には、指定期間で切り詰める前の
      // 実際の開催開始日・終了日を使う。
      start: event.start_on,
      end: event.end_on,
    });
  }

  // 1日を「切り替わり前」と「切り替わり後」の2区間に分ける。
  //
  // 例：旧ガチャの終了日と新ガチャの開始日が同じ場合
  //   前半：旧ガチャを引ける。新ガチャはまだ引けない。
  //   後半：新ガチャを引ける。旧ガチャはもう引けない。
  //
  // これにより、同じ日付であっても
  // 「新ガチャ → 終了済みの旧ガチャ」という逆順を防ぐ。
  // 開催期間をまたいで継続しているガチャは前半・後半の両方で選べる。
  const dailySegments = [];
  let currentDate = startDate;

  while (currentDate <= endDate) {
    const eventsBeforeChange = candidates
      .filter((candidate) => {
        const isSingleDayEvent =
          candidate.start === currentDate &&
          candidate.end === currentDate;

        return (
          (
            candidate.start < currentDate &&
            candidate.end >= currentDate
          ) ||
          isSingleDayEvent
        );
      })
      .sort((a, b) => {
        return a.eventKey.localeCompare(b.eventKey);
      });

    const eventsAfterChange = candidates
      .filter((candidate) => {
        const isSingleDayEvent =
          candidate.start === currentDate &&
          candidate.end === currentDate;

        return (
          (
            candidate.start <= currentDate &&
            candidate.end > currentDate
          ) ||
          isSingleDayEvent
        );
      })
      .sort((a, b) => {
        return a.eventKey.localeCompare(b.eventKey);
      });

    // 同じ日付の前半を先に追加する。
    dailySegments.push({
      startDate: currentDate,
      endDate: currentDate,
      phase: "before-change",
      events: eventsBeforeChange,
    });

    // 続いて同じ日付の後半を追加する。
    dailySegments.push({
      startDate: currentDate,
      endDate: currentDate,
      phase: "after-change",
      events: eventsAfterChange,
    });

    currentDate = dateAfter(currentDate);
  }

  // 開催ガチャが1件もない区間は空配列として返す。
  const firstActiveIndex = dailySegments.findIndex(
    (segment) => segment.events.length > 0
  );

  if (firstActiveIndex < 0) {
    return [];
  }

  let lastActiveIndex = dailySegments.length - 1;

  while (
    lastActiveIndex >= firstActiveIndex &&
    dailySegments[lastActiveIndex].events.length === 0
  ) {
    lastActiveIndex -= 1;
  }

  // 開催ガチャがない区間も途中では残す。
  // solve()はsegmentIndexを前にしか進めないため、
  // 日付・切り替わり順序が逆転しない。
  return dailySegments.slice(
    firstActiveIndex,
    lastActiveIndex + 1
  );
}

// --------------------------------------------------
// A・Bトラックの位置変換
// --------------------------------------------------

function getNodeExtraLabel(node) {
  // 現行seed-engine.jsのextraLabelを基本として使う。
  // 真偽値フラグだけが設定されている場合も表示ラベルへ反映する。
  let label =
    typeof node.extraLabel === "string"
      ? node.extraLabel
      : "";

  if (node.isRerolled && !label.includes("R")) {
    label += "R";
  }

  if (node.isGuaranteed && !label.includes("G")) {
    label += "G";
  }

  return label;
}

function mapLocalPosition(node, origin) {
  const localSequence = node.sequence ?? 1;
  const localTrack = node.track ?? 0;

  const originalTrack =
    origin.track ^ localTrack;

  const originalSequence =
    origin.sequence +
    localSequence -
    1 +
    (
      origin.track === 1 &&
      localTrack === 1
        ? 1
        : 0
    );

  const trackLabel =
    originalTrack === 0
      ? "A"
      : "B";

  const suffix = getNodeExtraLabel(node);

  return {
    sequence: originalSequence,
    track: originalTrack,
    cell: `${originalSequence}${trackLabel}`,
    position: `${originalSequence}${trackLabel}${suffix}`,
  };
}

// --------------------------------------------------
// 抽選結果の保存形式
// --------------------------------------------------

function serializeDraw(node, origin, data) {
  const mapped = mapLocalPosition(node, origin);

  const info = data.cats?.[String(node.id)];

  const name =
    node.name ??
    (
      Array.isArray(info?.name)
        ? info.name[0]
        : info?.name
    ) ??
    `Unknown #${node.id}`;

  let rarityLabel = "レア";

  if (node.rarity === RARITY.LEGEND_RARE) {
    rarityLabel = "伝説レア";
  } else if (node.rarity === RARITY.UBER_RARE) {
    rarityLabel = "超激レア";
  } else if (node.rarity === RARITY.SUPER_RARE) {
    rarityLabel = "激レア";
  }

  return {
    id: node.id,
    name,
    rarity: node.rarity,
    rarityLabel,

    position: mapped.position,
    cell: mapped.cell,

    sequence: mapped.sequence,

    track:
      mapped.track === 0
        ? "A"
        : "B",

    isRerolled: Boolean(
      node.isRerolled ||
      getNodeExtraLabel(node).includes("R")
    ),

    isGuaranteed: Boolean(
      node.isGuaranteed ||
      getNodeExtraLabel(node).includes("G")
    ),
  };
}

function nextOrigin(node, origin) {
  const mapped = mapLocalPosition(node, origin);

  return {
    sequence: mapped.sequence,
    track: mapped.track,
  };
}

// --------------------------------------------------
// 抽選シミュレーション
// --------------------------------------------------

function buildTransition(
  data,
  eventKey,
  nextRaritySeed,
  lastCat,
  origin,
  actionType
) {
  const initialSeed = retreatSeed(nextRaritySeed);

  const simulation = simulateTracks(
    data,
    eventKey,
    initialSeed,
    LOOKAHEAD_ROWS,
    {
      lastRoll: lastCat,
    }
  );

  const firstBase = simulation?.rows?.[0]?.[0];

  if (!firstBase) {
    throw new Error(
      `Seed simulation returned no first draw for ${eventKey}.`
    );
  }

  const firstActual =
    firstBase.rerolled ?? firstBase;

  const draws = [];

  let finalActual;
  let nextNode;

  // ----------------------------------------------
  // 単発
  // ----------------------------------------------

  if (actionType === "single") {
    if (simulation.event.step_up) {
      throw new Error(
        "Step-up events cannot be simulated as single draws."
      );
    }

    finalActual = firstActual;

    draws.push(finalActual);

    nextNode = finalActual.next;
  }

  // ----------------------------------------------
  // 通常11連
  // ----------------------------------------------

  else if (actionType === "eleven") {
    if (simulation.event.step_up) {
      throw new Error(
        "Step-up events cannot be simulated as ordinary 11-draw actions."
      );
    }

    let current = firstActual;

    // 最初の10回を通常抽選でたどる。
    for (let index = 0; index < 10; index += 1) {
      if (!current) {
        throw new Error(
          `Could not follow 11-draw path for ${eventKey}.`
        );
      }

      draws.push(current);

      current = current.next;
    }

    // 11連確定ガチャの場合。
    if (simulation.event.guaranteed) {
      // 確定枠は最初の抽選結果に紐づいている。
      const guaranteed = firstActual.guaranteed;

      if (!guaranteed) {
        throw new Error(
          `Guaranteed result is missing for ${eventKey}.`
        );
      }

      draws.push(guaranteed);

      finalActual = guaranteed;

      nextNode = guaranteed.next;
    } else {
      // 通常11連の場合は11回目も通常抽選。
      if (!current) {
        throw new Error(
          `Could not find the 11th draw for ${eventKey}.`
        );
      }

      draws.push(current);

      finalActual = current;

      nextNode = current.next;
    }
  }

  // ----------------------------------------------
  // ステップアップ15連
  // ----------------------------------------------

  else if (actionType === "step-up") {
    if (!simulation.event.step_up) {
      throw new Error(
        `Event ${eventKey} is not a step-up event.`
      );
    }

    let current = firstActual;

    // STEP 1・2・3の最初の14回をたどる。
    for (let index = 0; index < 14; index += 1) {
      if (!current) {
        throw new Error(
          `Could not follow 15-draw step-up path for ${eventKey}.`
        );
      }

      draws.push(current);

      current = current.next;
    }

    // seed-engine.jsでは15回目の確定枠が
    // 最初の抽選結果のguaranteedに保存されている。
    const guaranteed = firstActual.guaranteed;

    if (!guaranteed) {
      throw new Error(
        `Step-up guaranteed result is missing for ${eventKey}.`
      );
    }

    // 15回目の超激レア確定枠。
    draws.push(guaranteed);

    finalActual = guaranteed;

    // 確定枠の次の抽選位置に進む。
    nextNode = guaranteed.next;
  }

  // ----------------------------------------------
  // 未知の操作
  // ----------------------------------------------

  else {
    throw new Error(
      `Unknown action type: ${actionType}`
    );
  }

  // ----------------------------------------------
  // 次の抽選位置を確認
  // ----------------------------------------------

  if (!nextNode) {
    throw new Error(
      `Could not determine the next seed position after ${actionType} on ${eventKey}.`
    );
  }

  // 抽選結果を保存用の形式に変換。
  const serializedDraws = draws.map((node) => {
    return serializeDraw(node, origin, data);
  });

  // 次の位置を計算。
  const mappedNext = nextOrigin(nextNode, origin);

  return {
    draws: serializedDraws,

    nextRaritySeed: nextNode.raritySeed >>> 0,

    nextLastCat: {
      id: finalActual.id,
      rarity: finalActual.rarity,
    },

    nextOrigin: mappedNext,

    seedAfter: nextNode.raritySeed >>> 0,
  };
}

// --------------------------------------------------
// 外部から1回の抽選をシミュレーションする関数
// --------------------------------------------------

export function simulateGachaAction({
  data,
  eventKey,
  nextRaritySeed,
  lastCat = null,
  origin = {
    sequence: 1,
    track: 0,
  },
  actionType = "single",
} = {}) {
  const nextSeed = assertSeed(nextRaritySeed);

  if (
    !Number.isInteger(origin.sequence) ||
    origin.sequence < 1 ||
    ![0, 1].includes(origin.track)
  ) {
    throw new Error(
      "origin must contain sequence >= 1 and track 0 or 1."
    );
  }

  return buildTransition(
    data,
    eventKey,
    nextSeed,
    lastCat,
    origin,
    actionType
  );
}

// --------------------------------------------------
// 最適化用の状態管理
// --------------------------------------------------

function makeStateKey(state) {
  // solve()がメモ化するのは「現在状態から先のルート（suffix）」だけ。
  // 呼び出し元の過去ルートはsuffixの候補間で共通の加算項になるため、
  // route.lengthを状態キーに含める必要はない。
  // キャラクターIDは結果の集合なので、順序を固定してキー化する。
  const legends = [...state.legendIds]
    .sort((a, b) => a - b)
    .join(",");

  const ubers = [...state.uberIds]
    .sort((a, b) => a - b)
    .join(",");

  return [
    state.segmentIndex,
    state.nextRaritySeed,
    state.lastCat?.id ?? "-",
    state.lastCat?.rarity ?? "-",
    state.origin.sequence,
    state.origin.track,
    state.rareTickets,
    state.catFood,
    state.catFoodSingles,
    state.elevenDraws,
    legends,
    ubers,

    // 通過状況を短い数値文字列にして状態キーへ含める。
    requiredMaskKey(state.requiredMask),
  ].join(";");
}


// 同じ抽選位置・開催区間にある状態をまとめるキー。
// 必須セルの通過状況・資源・獲得済みキャラクターはPareto比較する。
function makeDominanceKey(state) {
  return [
    state.segmentIndex,
    state.nextRaritySeed,
    state.lastCat?.id ?? "-",
    state.lastCat?.rarity ?? "-",
    state.origin.sequence,
    state.origin.track,
  ].join(";");
}

function isRequiredMaskSuperset(maskA, maskB) {
  // Aの方が多くの必須セルを既に通過している状態なら、
  // Bで残っている条件を満たすルートはAでも必ず条件を満たす。
  return (maskA & maskB) === maskB;
}

function isSuperset(setA, setB) {
  if (setA.size < setB.size) return false;

  for (const value of setB) {
    if (!setA.has(value)) return false;
  }

  return true;
}

// AがB以上の資源・キャラクターを持ち、同じ将来状態にいるなら、
// Bから可能な選択はAからも可能。さらに既存の優先順位もAが劣らない
// 場合に限り、Bの探索を省略できる。
function dominatesState(a, b) {
  return (
    a.rareTickets >= b.rareTickets &&
    a.catFood >= b.catFood &&
    isRequiredMaskSuperset(a.requiredMask, b.requiredMask) &&
    isSuperset(a.legendIds, b.legendIds) &&
    isSuperset(a.uberIds, b.uberIds) &&
    a.catFoodSingles <= b.catFoodSingles &&
    a.elevenDraws >= b.elevenDraws &&
    a.routeLength <= b.routeLength
  );
}

// --------------------------------------------------
// 残り資源から抽選可能回数を計算
// --------------------------------------------------

function maxCatFoodPulls(catFood) {
  // ネコカン単発は使わない。
  // 1500ネコカンの11連と2100ネコカンの
  // ステップアップを組み合わせた最大抽選数を求める。

  let maximum = 0;

  const maxStepUps = Math.floor(
    catFood / CAT_FOOD_STEP_UP_COST
  );

  // ステップアップを5回増やすと、消費ネコカンは10,500。
  // これは通常11連7回分と同額なので、
  // 15連×5回 = 75回に対して11連×7回 = 77回となり、
  // 5回増やした組み合わせの方が必ず2回少なくなる。
  // したがって最大値はstepUps=0～4の範囲に必ず存在する。
  // 所持ネコカンが非常に大きくても、最大5回の計算で済む。
  const searchLimit = Math.min(maxStepUps, 4);

  for (
    let stepUps = 0;
    stepUps <= searchLimit;
    stepUps += 1
  ) {
    const remaining =
      catFood -
      stepUps * CAT_FOOD_STEP_UP_COST;

    const elevenDraws = Math.floor(
      remaining / CAT_FOOD_ELEVEN_COST
    );

    const totalPulls =
      stepUps * STEP_UP_PULL_COUNT +
      elevenDraws * ELEVEN_PULL_COUNT;

    maximum = Math.max(
      maximum,
      totalPulls
    );
  }

  return maximum;
}

function remainingDrawBudget(state) {
  return (
    state.rareTickets +
    maxCatFoodPulls(state.catFood)
  );
}

// --------------------------------------------------
// 最適解の比較
// --------------------------------------------------

function isBetter(candidate, current) {

  // 必須セルをすべて通過したルートを優先する。
  if (candidate.valid !== current.valid) {
    return candidate.valid;
  }

  const candidateTotal =
    candidate.legendIds.size +
    candidate.uberIds.size;

  const currentTotal =
    current.legendIds.size +
    current.uberIds.size;

  // 1. 伝説レアと超激レアの種類数が多い方。
  if (candidateTotal !== currentTotal) {
    return candidateTotal > currentTotal;
  }

  // 2. 同じ種類数なら伝説レアが多い方。
  if (
    candidate.legendIds.size !==
    current.legendIds.size
  ) {
    return (
      candidate.legendIds.size >
      current.legendIds.size
    );
  }

  // 3. 同じならネコカン単発が少ない方。
  if (
    candidate.catFoodSingles !==
    current.catFoodSingles
  ) {
    return (
      candidate.catFoodSingles <
      current.catFoodSingles
    );
  }

  // 4. 同じなら11連の使用回数が多い方。
  if (
    candidate.elevenDraws !==
    current.elevenDraws
  ) {
    return (
      candidate.elevenDraws >
      current.elevenDraws
    );
  }

  // 5. 同じなら残り抽選可能回数が多い方。
  if (
    candidate.remainingDrawBudget !==
    current.remainingDrawBudget
  ) {
    return (
      candidate.remainingDrawBudget >
      current.remainingDrawBudget
    );
  }

  // 6. 同じなら操作回数が少ない方。
  return (
    candidate.route.length <
    current.route.length
  );
}

// --------------------------------------------------
// 結果の複製
// --------------------------------------------------

function cloneResult(result, routePrefix = null) {
  return {
    legendIds: new Set(result.legendIds),
    uberIds: new Set(result.uberIds),

    remainingDrawBudget:
      result.remainingDrawBudget,

    remainingResources: {
      ...result.remainingResources,
    },

    pullsUsed: result.pullsUsed,

    catFoodSingles:
      result.catFoodSingles ?? 0,

    elevenDraws:
      result.elevenDraws ?? 0,

    route: routePrefix
      ? [routePrefix, ...result.route]
      : [...result.route],

    complete: result.complete ?? true,
    valid: result.valid ?? true,
  };
}

// --------------------------------------------------
// 連続する同じ操作をまとめる
// --------------------------------------------------

function groupRoute(route) {
  const grouped = [];

  for (const step of route) {
    const previous = grouped[grouped.length - 1];

    // 同じ操作としてまとめる条件。
    const canMerge =
      previous &&
      previous.date === step.date &&
      previous.eventKey === step.eventKey &&
      previous.action === step.action &&
      previous.actionLabel === step.actionLabel &&
      previous.pullCount === step.pullCount;

    if (canMerge) {
      previous.count += 1;

      previous.totalPullCount += step.pullCount;

      previous.steps.push(step);

      previous.draws.push(...step.draws);
    } else {
      grouped.push({
        date: step.date,

        eventKey: step.eventKey,

        eventName: step.eventName,

        action: step.action,

        actionLabel: step.actionLabel,

        // 1回あたりの抽選回数。
        pullCount: step.pullCount,

        // 同じ操作を何回行ったか。
        count: 1,

        // 合計抽選回数。
        totalPullCount: step.pullCount,

        // 元の操作履歴を保存。
        steps: [step],

        // 抽選結果もすべて保存。
        draws: [...step.draws],
      });
    }
  }

  // 表示用のラベルを作る。
  return grouped.map((group) => {
    return {
      ...group,

      displayLabel:
        `${group.actionLabel} ×${group.count}`,
    };
  });
}

// --------------------------------------------------
// 最適化本体
// --------------------------------------------------
//
// 高速化の要点
// 1. 必須セルの通過状況を数値／BigIntビットマスクで管理。
// 2. 必須セルのガチャ開催期間を探索前に解析。
// 3. 現在の抽選位置より前の必須セルを早期に枝刈り。
// 4. 開催終了後に未通過の必須セルが残る状態を早期に枝刈り。
// 5. 抽選遷移はtransitionCacheで再利用。
// 6. 探索結果は完全に探索できた状態だけmemoに保存する。
// --------------------------------------------------

export function optimizeGachaRoute({
  data,
  seed,
  startDate,
  endDate,
  eventKeys = null,
  resources = {},
  initialLastRollId = null,
  maxStates = DEFAULT_MAX_STATES,
  requiredCells = [],
  onProgress = null,
} = {}) {
  // ----------------------------------------------
  // 入力データの確認
  // ----------------------------------------------

  if (
    !data?.events ||
    !data?.gacha ||
    !data?.cats
  ) {
    throw new Error(
      "data must contain cats, gacha, and events."
    );
  }

  const initialSeed = assertSeed(seed);

  const rareTickets = assertCount(
    resources.rareTickets,
    "resources.rareTickets"
  );

  const catFood = assertCount(
    resources.catFood,
    "resources.catFood"
  );

  const stateLimit = assertCount(
    maxStates,
    "maxStates"
  );

  if (stateLimit < 1) {
    throw new Error(
      "maxStates must be at least 1."
    );
  }

    // ----------------------------------------------
  // 必須通過セルの確認
  // ----------------------------------------------

  if (!Array.isArray(requiredCells)) {
    throw new Error(
      "requiredCells must be an array."
    );
  }

  // 必須セルの重複を取り除き、各セルにビット位置を割り当てる。
  const requiredCellKeys = [...new Set(
    requiredCells.map((key) => {
      if (typeof key !== "string" || key.length === 0) {
        throw new Error(
          "Each required cell must be a non-empty string."
        );
      }

      return key;
    })
  )];

  // 31個までは通常の32ビット整数、それを超える場合はBigIntを使う。
  // 一般的な指定数ではNumberのビット演算の方が軽い。
  const useBigIntMask = requiredCellKeys.length > 31;
  const emptyRequiredMask = useBigIntMask ? 0n : 0;

  const makeRequiredBit = (index) => {
    return useBigIntMask
      ? 1n << BigInt(index)
      : 1 << index;
  };

  const hasRequiredBit = (mask, bit) => {
    return useBigIntMask
      ? (mask & bit) !== 0n
      : (mask & bit) !== 0;
  };

  const addRequiredBit = (mask, bit) => mask | bit;

  const requiredMaskKey = (mask) => {
    return mask.toString(36);
  };

  // key -> bit。抽選結果から必須セルを高速に特定する。
  const requiredBitByKey = new Map();

  // 各必須セルの位置・開催期間を事前解析する。
  const requiredCellInfo = requiredCellKeys.map((key, index) => {
    const parts = key.split("|");

    if (parts.length !== 4) {
      throw new Error(
        `Invalid required cell key: ${key}`
      );
    }

    const [eventKey, sequenceText, track, type] = parts;
    const sequence = Number(sequenceText);

    if (
      !eventKey ||
      !Number.isInteger(sequence) ||
      sequence < 1 ||
      !["A", "B"].includes(track) ||
      !["normal", "guaranteed"].includes(type)
    ) {
      throw new Error(
        `Invalid required cell key: ${key}`
      );
    }

    const bit = makeRequiredBit(index);
    requiredBitByKey.set(key, bit);

    return {
      key,
      eventKey,
      sequence,
      track,
      type,
      bit,
      lastSegmentIndex: -1,
    };
  });

  // すべての必須セルが通過済みかを判定するためのマスク。
  const allRequiredMask =
    requiredCellInfo.length === 0
      ? emptyRequiredMask
      : useBigIntMask
        ? (1n << BigInt(requiredCellInfo.length)) - 1n
        : (2 ** requiredCellInfo.length) - 1;

  // ----------------------------------------------
  // 所持資源から最大抽選回数を計算
  // ----------------------------------------------

  const totalAvailablePulls =
    rareTickets +
    maxCatFoodPulls(catFood);

  // ----------------------------------------------
  // 最初の抽選より前のキャラクター情報
  // ----------------------------------------------

  let lastCat = null;

  if (
    initialLastRollId !== null &&
    initialLastRollId !== undefined
  ) {
    const info =
      data.cats[String(initialLastRollId)];

    if (!info) {
      throw new Error(
        `Initial last-roll character not found: ${initialLastRollId}`
      );
    }

    lastCat = {
      id: Number(initialLastRollId),
      rarity: Number(info.rarity),
    };
  }

  // ----------------------------------------------
  // 開催期間のタイムラインを作成
  // ----------------------------------------------

  const warnings = new Set();

  const segments = makeTimeline(
    data,
    startDate,
    endDate,
    eventKeys,
    warnings
  );

  if (
    segments.length === 0 ||
    segments.every((segment) => segment.events.length === 0)
  ) {
    // 必須セルが指定されている場合、対象ガチャが一つもなければ
    // 条件を満たすルートが存在しないことが確定する。
    if (requiredCellInfo.length > 0) {
      return {
        status: "required-cells-unreachable",

        message:
          "指定期間内に利用できるガチャがないため、指定セルを通過できません。",

        route: [],
        groupedRoute: [],

        statesVisited: 0,
        statesPruned: 0,
        statesMemoized: 0,
        transitionsCached: 0,

        requiredCellsCount: requiredCellInfo.length,

        warnings: [...warnings],

        optimalityGuaranteed: true,
      };
    }

    return {
      status: "no-events",

      message:
        "指定期間内に利用可能なガチャがありません。",

      route: [],

      groupedRoute: [],

      summary: {
        distinctLegend: 0,
        distinctUber: 0,
        distinctTotal: 0,

        legendCharacters: [],
        uberCharacters: [],

        pullsUsed: 0,

        catFoodSingles: 0,

        elevenDraws: 0,

        remainingResources: {
          rareTickets,
          catFood,
        },

        remainingDrawBudget:
          totalAvailablePulls,
      },

      warnings: [...warnings],

      statesVisited: 0,

      optimalityGuaranteed: true,
    };
  }

  // ----------------------------------------------
  // 必須セルの到達可能性を探索前に解析
  // ----------------------------------------------

  // 各必須セルのガチャが、指定期間内のどの区間まで開催されるか調べる。
  const lastSegmentByEvent = new Map();

  for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
    for (const candidate of segments[segmentIndex].events) {
      lastSegmentByEvent.set(candidate.eventKey, segmentIndex);
    }
  }

  for (const info of requiredCellInfo) {
    info.lastSegmentIndex =
      lastSegmentByEvent.get(info.eventKey) ?? -1;

    // 必須セルのガチャが指定期間に一度も開催されないなら、
    // 探索を開始しても絶対に条件を満たせない。
    if (info.lastSegmentIndex < 0) {
      return {
        status: "required-cells-unreachable",
        message:
          `指定セル「${info.key}」のガチャは、指定期間内に利用できません。`,
        route: [],
        groupedRoute: [],
        statesVisited: 0,
        statesMemoized: 0,
        optimalityGuaranteed: true,
        warnings: [...warnings],
      };
    }
  }

  // ----------------------------------------------
  // キャッシュ
  // ----------------------------------------------

  const transitionCache = new Map();

  const memo = new Map();

  // 同じ将来状態に対する、完了済みの非劣状態だけを保持する。
  // 未完了の探索結果を根拠に枝刈りすることはない。
  const dominanceFrontiers = new Map();
  let dominanceEntries = 0;

  let statesVisited = 0;
  let statesPruned = 0;

  // 1万状態ごと、または探索上限に到達した時点で進捗を通知する。
  // 通知処理の失敗によって最適化そのものが止まらないようにする。
  const reportProgress = () => {
    if (typeof onProgress !== "function") {
      return;
    }

    const reachedStateLimit = statesVisited >= stateLimit;

    if (
      statesVisited % PROGRESS_INTERVAL_STATES !== 0 &&
      !reachedStateLimit
    ) {
      return;
    }

    try {
      onProgress({
        statesVisited,
        statesPruned,
        statesMemoized: memo.size,
        maxStates: stateLimit,
        stateLimitReached: reachedStateLimit,
      });
    } catch {
      // 進捗表示側のエラーは探索結果に影響させない。
    }
  };

  // ----------------------------------------------
  // 抽選結果を取得
  // ----------------------------------------------

  const getTransition = (
    state,
    eventKey,
    actionType
  ) => {
    const key = [
      eventKey,

      state.nextRaritySeed,

      state.lastCat?.id ?? "-",
      state.lastCat?.rarity ?? "-",

      state.origin.sequence,
      state.origin.track,

      actionType,
    ].join("|");

    if (!transitionCache.has(key)) {
      const result = buildTransition(
        data,
        eventKey,
        state.nextRaritySeed,
        state.lastCat,
        state.origin,
        actionType
      );

      // Mapは挿入順を保持するため、最も古い項目から削除できる。
      if (transitionCache.size >= MAX_TRANSITION_CACHE_ENTRIES) {
        const oldestKey = transitionCache.keys().next().value;
        transitionCache.delete(oldestKey);
      }

      transitionCache.set(key, result);
    }

    return transitionCache.get(key);
  };

  // ----------------------------------------------
  // 抽選結果から獲得キャラクターを追加
  // ----------------------------------------------

  const collectCharacters = (
    draws,
    legendIds,
    uberIds
  ) => {
    for (const draw of draws) {
      if (draw.id <= 0) continue;

      if (
        draw.rarity === RARITY.LEGEND_RARE
      ) {
        legendIds.add(draw.id);
      }

      if (
        draw.rarity === RARITY.UBER_RARE
      ) {
        uberIds.add(draw.id);
      }
    }
  };

    // ----------------------------------------------
  // 必須セルの通過状況をビットマスクで更新
  // ----------------------------------------------

  const collectRequiredMask = (
    draws,
    eventKey,
    currentMask
  ) => {
    let nextMask = currentMask;

    for (const draw of draws) {
      const type = draw.isGuaranteed
        ? "guaranteed"
        : "normal";

      const key = [
        eventKey,
        draw.sequence,
        draw.track,
        type,
      ].join("|");

      const bit = requiredBitByKey.get(key);

      if (bit !== undefined) {
        nextMask = addRequiredBit(nextMask, bit);
      }
    }

    return nextMask;
  };

  // 未通過の必須セルのうち、現在の状態から既に到達不能なものが
  // 一つでもあれば、この状態から先を探索する必要はない。
  const hasUnreachableRequiredCell = (state) => {
    for (const info of requiredCellInfo) {
      // すでに通過した必須セルは確認しない。
      if (hasRequiredBit(state.requiredMask, info.bit)) {
        continue;
      }

      // 必須セルのガチャ開催期間が終了した場合だけ、
      // 到達不能と判断する。
      if (state.segmentIndex > info.lastSegmentIndex) {
        return true;
      }
    }

    return false;
  };


  // ----------------------------------------------
  // 再帰的に最適ルートを探索
  // ----------------------------------------------

  const solve = (state) => {
    const key = makeStateKey(state);

    // --------------------------------------------
    // メモ化された探索結果を確認
    // --------------------------------------------

    if (memo.has(key)) {
      return cloneResult(memo.get(key));
    }

    // --------------------------------------------
    // 現在の状態で何もしない場合
    // --------------------------------------------

    const terminal = {
      legendIds: new Set(state.legendIds),

      uberIds: new Set(state.uberIds),

      remainingDrawBudget:
        remainingDrawBudget(state),

      remainingResources: {
        rareTickets: state.rareTickets,
        catFood: state.catFood,
      },

      pullsUsed: 0,

      catFoodSingles: 0,

      elevenDraws: 0,

      route: [],

      complete: true,

      // 必須セルのビットがすべて立っているか確認する。
      valid:
        (state.requiredMask & allRequiredMask) === allRequiredMask,
    };

    // --------------------------------------------
    // 完了済み状態による安全なPareto枝刈り
    // --------------------------------------------

    const dominanceKey = makeDominanceKey(state);
    const frontier = dominanceFrontiers.get(dominanceKey);

    if (frontier?.some((knownState) => dominatesState(knownState, state))) {
      statesPruned += 1;
      return terminal;
    }

    // --------------------------------------------
    // 到達不能な状態を早期に枝刈り
    // --------------------------------------------

    if (hasUnreachableRequiredCell(state)) {
      statesPruned += 1;
      return terminal;
    }

    // --------------------------------------------
    // 開催期間の確認
    // --------------------------------------------

    const segment =
      segments[state.segmentIndex];

    // すべての開催期間を通過した場合。
    // この状態は追加の探索が必要ないため、
    // 探索上限に達していても完了扱いにできる。
    if (!segment) {
      if (memo.size < MAX_MEMO_ENTRIES) {
        memo.set(key, cloneResult(terminal));
      }

      return terminal;
    }

    // --------------------------------------------
    // 探索上限の確認
    // --------------------------------------------

    if (statesVisited >= stateLimit) {
      // 現在の状態で終了するルートは実行可能。
      // ただし、先の探索を行っていないため不完全。
      return {
        ...terminal,
        complete: false,
      };
    }

    statesVisited += 1;
    reportProgress();

    // --------------------------------------------
    // 現在の状態を暫定的な最良候補にする
    // --------------------------------------------

    let best = terminal;

    // この状態からの全分岐を調べられたか。
    let allBranchesComplete = true;

    // --------------------------------------------
    // 次の開催期間まで待つ選択肢
    // --------------------------------------------

    if (
      state.segmentIndex + 1 <
      segments.length
    ) {
      const waitResult = solve({
        ...state,

        segmentIndex:
          state.segmentIndex + 1,
      });

      if (!waitResult.complete) {
        allBranchesComplete = false;
      }

      if (isBetter(waitResult, best)) {
        best = cloneResult(waitResult);
      }
    }

    // --------------------------------------------
    // 現在開催中の各ガチャを調べる
    // --------------------------------------------

    for (const candidate of segment.events) {
      const { eventKey, event } = candidate;

      // ==========================================
      // レアチケット単発
      // ==========================================

      // 単発はレアチケットのみ。
      // ステップアップでは使用しない。
      const canSingle =
        !event.step_up &&
        state.rareTickets > 0;

      if (canSingle) {
        const transition = getTransition(
          state,
          eventKey,
          "single"
        );

        const nextLegendIds =
          new Set(state.legendIds);

        const nextUberIds =
          new Set(state.uberIds);

        collectCharacters(
          transition.draws,
          nextLegendIds,
          nextUberIds
        );

        const nextState = {
          ...state,

          routeLength: state.routeLength + 1,

          nextRaritySeed:
            transition.nextRaritySeed,

          lastCat:
            transition.nextLastCat,

          origin:
            transition.nextOrigin,

          rareTickets:
            state.rareTickets - 1,

          legendIds: nextLegendIds,

          uberIds: nextUberIds,

          requiredMask: collectRequiredMask(
            transition.draws,
            eventKey,
            state.requiredMask
          ),
        };

        const future = solve(nextState);

        if (!future.complete) {
          allBranchesComplete = false;
        }

        const step = {
          date: segment.startDate,

          eventKey,

          eventName:
            event.name ?? eventKey,

          action: "rare-ticket-single",

          actionLabel: "レアチケット単発",

          pullCount: 1,

          draws: transition.draws,
        };

        const candidateResult = cloneResult(
          {
            ...future,

            pullsUsed:
              future.pullsUsed + 1,

            catFoodSingles:
              future.catFoodSingles,

            elevenDraws:
              future.elevenDraws,
          },
          step
        );

        if (isBetter(candidateResult, best)) {
          best = candidateResult;
        }
      }

      // ==========================================
      // 通常ネコカン11連
      // ==========================================

      if (
        !event.step_up &&
        state.catFood >= CAT_FOOD_ELEVEN_COST
      ) {
        const transition = getTransition(
          state,
          eventKey,
          "eleven"
        );

        const nextLegendIds =
          new Set(state.legendIds);

        const nextUberIds =
          new Set(state.uberIds);

        collectCharacters(
          transition.draws,
          nextLegendIds,
          nextUberIds
        );

        const nextState = {
          ...state,

          routeLength: state.routeLength + 1,

          nextRaritySeed:
            transition.nextRaritySeed,

          lastCat:
            transition.nextLastCat,

          origin:
            transition.nextOrigin,

          catFood:
            state.catFood -
            CAT_FOOD_ELEVEN_COST,

          elevenDraws:
            state.elevenDraws + 1,

          legendIds: nextLegendIds,

          uberIds: nextUberIds,

          requiredMask: collectRequiredMask(
            transition.draws,
            eventKey,
            state.requiredMask
          ),
        };

        const future = solve(nextState);

        if (!future.complete) {
          allBranchesComplete = false;
        }

        const step = {
          date: segment.startDate,

          eventKey,

          eventName:
            event.name ?? eventKey,

          action: "cat-food-11-draw",

          actionLabel: event.guaranteed
            ? "ネコカン11連（確定枠あり）"
            : "ネコカン11連",

          pullCount: ELEVEN_PULL_COUNT,

          draws: transition.draws,
        };

        const candidateResult = cloneResult(
          {
            ...future,

            pullsUsed:
              future.pullsUsed +
              ELEVEN_PULL_COUNT,

            catFoodSingles:
              future.catFoodSingles,

            elevenDraws:
              future.elevenDraws + 1,
          },
          step
        );

        if (isBetter(candidateResult, best)) {
          best = candidateResult;
        }
      }

      // ==========================================
      // ステップアップ15連
      // ==========================================

      if (
        event.step_up &&
        state.catFood >= CAT_FOOD_STEP_UP_COST
      ) {
        const transition = getTransition(
          state,
          eventKey,
          "step-up"
        );

        const nextLegendIds =
          new Set(state.legendIds);

        const nextUberIds =
          new Set(state.uberIds);

        collectCharacters(
          transition.draws,
          nextLegendIds,
          nextUberIds
        );

        const nextState = {
          ...state,

          routeLength: state.routeLength + 1,

          nextRaritySeed:
            transition.nextRaritySeed,

          lastCat:
            transition.nextLastCat,

          origin:
            transition.nextOrigin,

          catFood:
            state.catFood -
            CAT_FOOD_STEP_UP_COST,

          legendIds: nextLegendIds,

          uberIds: nextUberIds,

          requiredMask: collectRequiredMask(
            transition.draws,
            eventKey,
            state.requiredMask
          ),
        };

        const future = solve(nextState);

        if (!future.complete) {
          allBranchesComplete = false;
        }

        const step = {
          date: segment.startDate,

          eventKey,

          eventName:
            event.name ?? eventKey,

          action: "step-up",

          actionLabel:
            "ステップアップ（3→5→7連）",

          pullCount: STEP_UP_PULL_COUNT,

          draws: transition.draws,
        };

        const candidateResult = cloneResult(
          {
            ...future,

            pullsUsed:
              future.pullsUsed +
              STEP_UP_PULL_COUNT,

            catFoodSingles:
              future.catFoodSingles,

            elevenDraws:
              future.elevenDraws,
          },
          step
        );

        if (isBetter(candidateResult, best)) {
          best = candidateResult;
        }
      }
    }

    // --------------------------------------------
    // 探索完了状態を記録
    // --------------------------------------------

    best.complete = allBranchesComplete;

    // すべての分岐を調べ終わった場合だけ保存する。
    // 不完全な結果はメモ化しない。
    if (allBranchesComplete) {
      if (memo.size < MAX_MEMO_ENTRIES) {
        memo.set(key, cloneResult(best));
      }

      // 完全に探索できた状態だけをPareto候補として登録する。
      // 既存候補を支配する場合は古い候補を取り除き、
      // 非劣候補の集合を小さく保つ。
      if (dominanceEntries < MAX_DOMINANCE_ENTRIES) {
        const currentFrontier =
          dominanceFrontiers.get(dominanceKey) ?? [];

        const survivors = currentFrontier.filter(
          (knownState) => !dominatesState(state, knownState)
        );

        dominanceEntries -=
          currentFrontier.length - survivors.length;

        survivors.push({
          rareTickets: state.rareTickets,
          catFood: state.catFood,
          legendIds: new Set(state.legendIds),
          uberIds: new Set(state.uberIds),
          catFoodSingles: state.catFoodSingles,
          elevenDraws: state.elevenDraws,
          routeLength: state.routeLength,
          requiredMask: state.requiredMask,
        });

        dominanceEntries += 1;
        dominanceFrontiers.set(dominanceKey, survivors);
      }
    }

    return best;
  };

  // ------------------------------------------------
  // 最初の状態を作成
  // ------------------------------------------------

  const initialState = {
    segmentIndex: 0,

    nextRaritySeed: advanceSeed(initialSeed),

    lastCat,

    origin: {
      sequence: 1,
      track: 0,
    },

    rareTickets,

    catFood,

    catFoodSingles: 0,

    elevenDraws: 0,

    routeLength: 0,

    legendIds: new Set(),

    uberIds: new Set(),

    requiredMask: emptyRequiredMask,
  };

    const best = solve(initialState);

  // 必須セルを通過するルートが見つからなかった場合。
  if (!best.valid) {

    // 探索が完了していない場合は、不可能と断定しない。
    if (!best.complete) {
      return {
        status: "search-incomplete",

        message:
          "探索上限に達したため、指定したセルを通るルートが存在するか判定できませんでした。",

        statesVisited,
        statesPruned,
        transitionsCached: transitionCache.size,

        optimalityGuaranteed: false,

        warnings: [...warnings],
      };
    }

    // 探索が完了していて、条件を満たすルートがない場合。
    return {
      status: "required-cells-unreachable",

      message:
        "指定したセルをすべて通るルートは見つかりませんでした。",

      statesVisited,
      statesPruned,
      transitionsCached: transitionCache.size,

      optimalityGuaranteed: true,

      warnings: [...warnings],
    };
  }

  // 全探索が完了したかどうかを最終結果に反映。
  const optimalityGuaranteed = best.complete;

  // ------------------------------------------------
  // キャラクター名を取得
  // ------------------------------------------------

  const namesFor = (ids) => {
    return [...ids]
      .sort((a, b) => a - b)
      .map((id) => {
        const info = data.cats[String(id)];

        const name = Array.isArray(info?.name)
          ? info.name[0]
          : info?.name ?? `Unknown #${id}`;

        return {
          id,
          name,
        };
      });
  };

  // ------------------------------------------------
  // 抽選位置一覧
  // ------------------------------------------------

  const visitedPositions = best.route.flatMap(
    (step) => {
      return step.draws.map(
        (draw) => draw.position
      );
    }
  );

  const visitedCells = [
    ...new Set(
      best.route.flatMap((step) => {
        return step.draws.map(
          (draw) => draw.cell
        );
      })
    ),
  ];

  // ------------------------------------------------
  // 連続操作をまとめたルート
  // ------------------------------------------------

  const groupedRoute = groupRoute(best.route);

  // ------------------------------------------------
  // 最終結果
  // ------------------------------------------------

  return {
    status: "ok",

    optimalityGuaranteed,

    statesVisited,
    statesPruned,

    statesMemoized: memo.size,
    transitionsCached: transitionCache.size,

    requiredCellsCount: requiredCellInfo.length,

    warnings: [...warnings],

    summary: {
      distinctLegend:
        best.legendIds.size,

      distinctUber:
        best.uberIds.size,

      distinctTotal:
        best.legendIds.size +
        best.uberIds.size,

      legendCharacters:
        namesFor(best.legendIds),

      uberCharacters:
        namesFor(best.uberIds),

      pullsUsed:
        best.pullsUsed,

      catFoodSingles:
        best.catFoodSingles,

      elevenDraws:
        best.elevenDraws,

      remainingResources:
        best.remainingResources,

      remainingDrawBudget:
        best.remainingDrawBudget,
    },

    // 従来どおりの詳細ルート。
    route: best.route,

    // ×n形式にまとめた表示用ルート。
    groupedRoute,

    visitedPositions,

    visitedCells,
  };
}
