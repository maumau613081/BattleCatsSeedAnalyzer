import {
  RARITY,
  advanceSeed,
  retreatSeed,
  simulateTracks,
} from "../../src/engine/seed-engine.js";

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

// メモ化結果の保存数に上限を設ける。
// 上限後は新しい結果を保存しないだけなので、正確性は変わらない。
const MAX_MEMO_ENTRIES = 250_000;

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

  // イベントの開始日・終了日だけを境界として扱う。
  // 境界のない日では「前半」は前日の「後半」と同じ集合になり、
  // 「後半」も翌日の「前半」と同じ集合になるため、毎日生成する必要はない。
  // これにより、開催期間が長くても日数に比例した区間を作らずに済む。
  const boundaryDates = new Set([startDate, endDate]);

  for (const candidate of candidates) {
    if (candidate.start >= startDate && candidate.start <= endDate) {
      boundaryDates.add(candidate.start);
    }

    if (candidate.end >= startDate && candidate.end <= endDate) {
      boundaryDates.add(candidate.end);
    }
  }

  const orderedBoundaryDates = [...boundaryDates].sort();
  const rawSegments = [];

  for (const currentDate of orderedBoundaryDates) {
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
      .sort((a, b) => a.eventKey.localeCompare(b.eventKey));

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
      .sort((a, b) => a.eventKey.localeCompare(b.eventKey));

    rawSegments.push({
      startDate: currentDate,
      endDate: currentDate,
      phase: "before-change",
      events: eventsBeforeChange,
    });

    rawSegments.push({
      startDate: currentDate,
      endDate: currentDate,
      phase: "after-change",
      events: eventsAfterChange,
    });
  }

  // 隣り合う区間で利用可能なガチャ集合が完全に同じなら統合する。
  // 同じ集合の期間内では日ごとの行動制限がないため、操作を最初の日に
  // まとめても、抽選順・利用可能ガチャ・必須セル到達性は変わらない。
  const timeline = [];

  for (const segment of rawSegments) {
    const previous = timeline[timeline.length - 1];
    const sameEventSet =
      previous &&
      previous.events.length === segment.events.length &&
      previous.events.every((event, index) => {
        return event.eventKey === segment.events[index].eventKey;
      });

    if (sameEventSet) {
      previous.endDate = segment.endDate;
      previous.phase = segment.phase;
    } else {
      timeline.push({ ...segment });
    }
  }

  // 開催ガチャが1件もない区間は空配列として返す。
  const firstActiveIndex = timeline.findIndex(
    (segment) => segment.events.length > 0
  );

  if (firstActiveIndex < 0) {
    return [];
  }

  let lastActiveIndex = timeline.length - 1;

  while (
    lastActiveIndex >= firstActiveIndex &&
    timeline[lastActiveIndex].events.length === 0
  ) {
    lastActiveIndex -= 1;
  }

  // ガチャのない期間も途中には1区間として残す。
  // 空期間を飛ばすのではなく、待機操作でその先へ進められるようにする。
  return timeline.slice(firstActiveIndex, lastActiveIndex + 1);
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

function mapLocalOrigin(node, origin) {
  const localSequence = node.sequence ?? 1;
  const localTrack = node.track ?? 0;

  return {
    sequence:
      origin.sequence +
      localSequence -
      1 +
      (origin.track === 1 && localTrack === 1 ? 1 : 0),
    track: origin.track ^ localTrack,
  };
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
  actionType,
  suppliedSimulation = null
) {
  const simulation = suppliedSimulation ?? simulateTracks(
    data,
    eventKey,
    retreatSeed(nextRaritySeed),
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
    // ステップアップ開催中でも、通常のレアチケット単発は可能。
    // ただし、ステップアップの3→5→7連そのものは別アクションとして
    // 15回分をまとめて処理し、途中に単発を挟めないようにする。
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
  // 直前キャラがRareの場合だけ、次のガチャで同IDのRare重複再抽選に影響する。
  // 非Rareの直前キャラは、次の抽選がRareで同IDになることがないためキーから除外する。
  // 累積タイブレーク値はsuffix探索の結果に影響しないため含めない。
  // マスク文字列は状態遷移時にマスクが変化した場合だけ更新し、各探索状態での
  // BigInt.toString(36)の再実行を避ける。
  const lastCatPart = state.lastCat?.rarity === RARITY.RARE
    ? `${state.lastCat.id};${state.lastCat.rarity};`
    : "-;-;";
  return `${state.segmentIndex};${state.nextRaritySeed};${lastCatPart}${state.origin.sequence};${state.origin.track};${state.rareTickets};${state.catFood};${state.legendMaskKey};${state.uberMaskKey};${requiredMaskKey(state.requiredMask)}`;
}

const POPCOUNT_16 = new Uint8Array(1 << 16);

for (let value = 1; value < POPCOUNT_16.length; value += 1) {
  POPCOUNT_16[value] =
    POPCOUNT_16[value >>> 1] + (value & 1);
}

function countSetBits(mask) {
  let value = mask;
  let count = 0;

  // 64ビットごとに4つの16ビットlookupへ分解する。
  // 1ビットずつ消す方式よりBigInt反復回数を大幅に減らし、
  // 16ビット単位の単純ループよりループ回数も4分の1にする。
  while (value !== 0n) {
    const low = Number(value & 0xFFFFFFFFn);
    const high = Number((value >> 32n) & 0xFFFFFFFFn);
    count +=
      POPCOUNT_16[low & 0xFFFF] +
      POPCOUNT_16[low >>> 16] +
      POPCOUNT_16[high & 0xFFFF] +
      POPCOUNT_16[high >>> 16];
    value >>= 64n;
  }

  return count;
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
    candidate.legendCount +
    candidate.uberCount;

  const currentTotal =
    current.legendCount +
    current.uberCount;

  // 1. 伝説レアと超激レアの種類数が多い方。
  if (candidateTotal !== currentTotal) {
    return candidateTotal > currentTotal;
  }

  // 2. 同じ種類数なら伝説レアが多い方。
  if (candidate.legendCount !== current.legendCount) {
    return candidate.legendCount > current.legendCount;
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
  return candidate.routeLength < current.routeLength;
}

// 次の1操作を前置した候補を、結果オブジェクトを生成せずに比較する。
// 非採用候補についてstep/routeNode/resultを作らず、探索中のGC負荷を抑える。
function isBetterWithActionPrefix(future, current, addedElevenDraws = 0) {
  if (future.valid !== current.valid) {
    return future.valid;
  }

  const candidateTotal = future.legendCount + future.uberCount;
  const currentTotal = current.legendCount + current.uberCount;
  if (candidateTotal !== currentTotal) {
    return candidateTotal > currentTotal;
  }

  if (future.legendCount !== current.legendCount) {
    return future.legendCount > current.legendCount;
  }

  const candidateCatFoodSingles = future.catFoodSingles ?? 0;
  const currentCatFoodSingles = current.catFoodSingles ?? 0;
  if (candidateCatFoodSingles !== currentCatFoodSingles) {
    return candidateCatFoodSingles < currentCatFoodSingles;
  }

  const candidateElevenDraws = (future.elevenDraws ?? 0) + addedElevenDraws;
  const currentElevenDraws = current.elevenDraws ?? 0;
  if (candidateElevenDraws !== currentElevenDraws) {
    return candidateElevenDraws > currentElevenDraws;
  }

  if (future.remainingDrawBudget !== current.remainingDrawBudget) {
    return future.remainingDrawBudget > current.remainingDrawBudget;
  }

  return (future.routeLength ?? 0) + 1 < (current.routeLength ?? 0);
}

// --------------------------------------------------
// 結果の複製
// --------------------------------------------------

function cloneResult(result, routePrefix = null) {
  return {
    legendMask: result.legendMask,
    uberMask: result.uberMask,
    legendCount: result.legendCount,
    uberCount: result.uberCount,

    remainingDrawBudget:
      result.remainingDrawBudget,

    remainingRareTickets:
      result.remainingRareTickets ?? result.remainingResources?.rareTickets ?? 0,

    remainingCatFood:
      result.remainingCatFood ?? result.remainingResources?.catFood ?? 0,

    pullsUsed: result.pullsUsed,

    catFoodSingles:
      result.catFoodSingles ?? 0,

    elevenDraws:
      result.elevenDraws ?? 0,

    // ルート配列を毎回複製せず、永続リンクとして共有する。
    // 各ノードは不変なので、メモ化結果間で共有しても安全。
    routeNode: routePrefix
      ? { step: routePrefix, next: result.routeNode ?? null }
      : (result.routeNode ?? null),

    routeLength:
      (result.routeLength ?? 0) + (routePrefix ? 1 : 0),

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
// 5. 抽選遷移はtransitionCacheで再利用し、単発／11連の共通計算を共有。
// 6. 探索全体で暫定最良解を共有し、資源量と将来poolの上界で安全に枝刈り。
// 7. コストの大きいPareto frontierを使わず、完全状態のmemo化で重複を再利用。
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



  const addRequiredBit = (mask, bit) => mask | bit;

  const requiredMaskKey = (mask) => {
    return mask.toString(36);
  };

  // eventKey -> (数値化した抽選位置 -> bit)。
  // 各Drawごとに長い文字列を生成しないようにする。
  const requiredBitsByEvent = new Map();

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
      !Number.isSafeInteger(sequence) ||
      sequence < 1 ||
      sequence > Math.floor((Number.MAX_SAFE_INTEGER - 3) / 4) ||
      !["A", "B"].includes(track) ||
      !["normal", "guaranteed"].includes(type)
    ) {
      throw new Error(
        `Invalid required cell key: ${key}`
      );
    }

    const bit = makeRequiredBit(index);
    let eventBits = requiredBitsByEvent.get(eventKey);

    if (!eventBits) {
      eventBits = new Map();
      requiredBitsByEvent.set(eventKey, eventBits);
    }

    const positionCode =
      sequence * 4 +
      (track === "B" ? 2 : 0) +
      (type === "guaranteed" ? 1 : 0);

    eventBits.set(positionCode, bit);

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

  // 注意：異なるイベントの同じローカルsequence/trackは、同じ絶対Seed位置とは限らない。
  // ガチャごとにoriginとSeed遷移が異なるため、ここでイベント間の衝突を事前判定しない。
  // 実際に各イベントを引いたとき、collectRequiredMask()がoriginを使って
  // ローカル位置を絶対位置へ変換し、イベント固有の必須セルだけを通過扱いにする。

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
  // 伝説レア・超激レアIDのビット位置を事前に割り当てる
  // ----------------------------------------------

  const legendIdSet = new Set();
  const uberIdSet = new Set();
  const legendIdsByBit = [];
  const uberIdsByBit = [];
  const legendBitById = new Map();
  const uberBitById = new Map();

  for (const [idText, info] of Object.entries(data.cats)) {
    const id = Number(idText);

    if (!Number.isSafeInteger(id) || id <= 0) {
      continue;
    }

    const rarity = Number(info?.rarity);

    if (rarity === RARITY.LEGEND_RARE) {
      legendIdSet.add(id);
    } else if (rarity === RARITY.UBER_RARE) {
      uberIdSet.add(id);
    }
  }

  // cats情報が欠けているIDでも、抽選結果側がLegend/Uberを返したときに
  // 従来のSet方式と同じく種類数へ含められるよう、全poolの未知IDも登録する。
  for (const pool of Object.values(data.gacha)) {
    if (!Array.isArray(pool?.cats)) {
      continue;
    }

    for (const poolId of pool.cats) {
      const id = Number(poolId);

      if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        data.cats[String(id)]
      ) {
        continue;
      }

      legendIdSet.add(id);
      uberIdSet.add(id);
    }
  }

  legendIdsByBit.push(...legendIdSet);
  uberIdsByBit.push(...uberIdSet);

  // ID順に並べてからビット番号を割り当て、結果表示も安定させる。
  legendIdsByBit.sort((a, b) => a - b);
  uberIdsByBit.sort((a, b) => a - b);

  for (let index = 0; index < legendIdsByBit.length; index += 1) {
    legendBitById.set(
      legendIdsByBit[index],
      1n << BigInt(index)
    );
  }

  for (let index = 0; index < uberIdsByBit.length; index += 1) {
    uberBitById.set(
      uberIdsByBit[index],
      1n << BigInt(index)
    );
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


  // 各区間以降に通常ガチャ／ステップアップが一度でも開催されるかを
  // 後ろから集計する。上界計算専用で、実際の選択可能期間は変更しない。
  const suffixActionAvailability = Array(segments.length + 1);
  suffixActionAvailability[segments.length] = {
    hasNormal: false,
    hasStepUp: false,
  };

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    let hasNormal = suffixActionAvailability[index + 1].hasNormal;
    let hasStepUp = suffixActionAvailability[index + 1].hasStepUp;

    for (const candidate of segments[index].events) {
      if (candidate.event.step_up) {
        hasStepUp = true;
      } else {
        hasNormal = true;
      }
    }

    suffixActionAvailability[index] = { hasNormal, hasStepUp };
  }

  // 各必須セルの開催期限をビットマスク化する。
  // segmentIndexに入った時点で、lastSegmentIndex < segmentIndex のセルは
  // 未通過なら到達不能になる。探索状態ごとの全件走査をなくす。
  const requiredExpiryBits = Array.from(
    { length: segments.length + 1 },
    () => []
  );

  for (const info of requiredCellInfo) {
    requiredExpiryBits[info.lastSegmentIndex + 1].push(info.bit);
  }

  const expiredRequiredMaskBySegment = Array(segments.length + 1);
  let expiredRequiredMask = emptyRequiredMask;

  for (let index = 0; index <= segments.length; index += 1) {
    for (const bit of requiredExpiryBits[index]) {
      expiredRequiredMask |= bit;
    }

    expiredRequiredMaskBySegment[index] = expiredRequiredMask;
  }

  // ----------------------------------------------
  // 将来獲得し得るLegend/Uberの安全な上界を事前計算
  // ----------------------------------------------

  // 各区間に含まれる全ガチャpoolの対象キャラクターを集める。
  // Seedによる実際の当選可否は絞り込まず、可能性を広く見積もることで
  // 上界が実際の最大獲得数を下回らないようにする。
  const eventPotentialMasks = new Map();

  const getEventPotentialMasks = (candidate) => {
    const cached = eventPotentialMasks.get(candidate.eventKey);

    if (cached) {
      return cached;
    }

    const pool = data.gacha[String(candidate.event.id)];
    let legendMask = 0n;
    let uberMask = 0n;

    for (const poolId of pool?.cats ?? []) {
      const id = Number(poolId);
      const info = data.cats[String(id)];

      if (!info) {
        legendMask |= legendBitById.get(id) ?? 0n;
        uberMask |= uberBitById.get(id) ?? 0n;
        continue;
      }

      const rarity = Number(info.rarity);

      if (rarity === RARITY.LEGEND_RARE) {
        legendMask |= legendBitById.get(id) ?? 0n;
      } else if (rarity === RARITY.UBER_RARE) {
        uberMask |= uberBitById.get(id) ?? 0n;
      }
    }

    const result = { legendMask, uberMask };
    eventPotentialMasks.set(candidate.eventKey, result);
    return result;
  };

  const futurePotentialMasks = Array(segments.length + 1);
  futurePotentialMasks[segments.length] = {
    legendMask: 0n,
    uberMask: 0n,
  };

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    let legendMask = futurePotentialMasks[index + 1].legendMask;
    let uberMask = futurePotentialMasks[index + 1].uberMask;

    for (const candidate of segments[index].events) {
      const potential = getEventPotentialMasks(candidate);
      legendMask |= potential.legendMask;
      uberMask |= potential.uberMask;
    }

    futurePotentialMasks[index] = {
      legendMask,
      uberMask,
    };
  }

  // ----------------------------------------------
  // キャッシュ
  // ----------------------------------------------

  // ローカル座標の遷移キャッシュ。originが異なる状態間でも抽選結果を共有する。
  // イベント・Seed・直前Rareキャラクターごとに操作別遷移をまとめる。
  // actionごとの文字列キー生成を減らす。容量はactionエントリ数で管理する。
  const transitionCache = new Map();
  let transitionCacheEntries = 0;
  let transitionCacheHits = 0;
  let transitionSimulations = 0;
  let transitionActionsBuilt = 0;
  let memoHits = 0;

  const memo = new Map();


  let statesVisited = 0;
  let statesPruned = 0;
  let statesBoundPruned = 0;
  let statesGlobalBoundPruned = 0;
  let requiredExpiryChecks = 0;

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
        statesBoundPruned,
        statesMemoized: memo.size,
        memoHits,
        transitionCacheHits,
        transitionSimulations,
        transitionActionsBuilt,
        statesGlobalBoundPruned,
        timelineSegments: segments.length,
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

  // 同じイベント・Seed・直前キャラクターからの単発／11連は、
  // 抽選シミュレーション自体が同一。利用可能な操作分を一度の
  // simulateTracks() からまとめて構築し、重複シミュレーションを避ける。
  const getTransitions = (state, eventKey, actionTypes) => {
    const relevantLastCat = state.lastCat?.rarity === RARITY.RARE
      ? state.lastCat
      : null;
    const keyPrefix = `${eventKey}|${state.nextRaritySeed}|${relevantLastCat?.id ?? "-"}|${relevantLastCat?.rarity ?? "-"}`;
    let cachedGroup = transitionCache.get(keyPrefix);
    let missingActionTypes = null;

    if (cachedGroup) {
      for (const actionType of actionTypes) {
        if (cachedGroup[actionType]) {
          transitionCacheHits += 1;
        } else {
          (missingActionTypes ??= []).push(actionType);
        }
      }

      // 通常のキャッシュヒットでは結果オブジェクトを新しく作らず、
      // キャッシュ済みグループそのものを返す。
      if (missingActionTypes === null) {
        return cachedGroup;
      }
    } else {
      missingActionTypes = actionTypes;
    }

    const originalGroup = cachedGroup;
    let fallbackGroup = null;
    const simulation = simulateTracks(
      data,
      eventKey,
      retreatSeed(state.nextRaritySeed),
      LOOKAHEAD_ROWS,
      { lastRoll: relevantLastCat }
    );
    transitionSimulations += 1;

    for (const actionType of missingActionTypes) {
      const localTransition = buildTransition(
        data,
        eventKey,
        state.nextRaritySeed,
        relevantLastCat,
        { sequence: 1, track: 0 },
        actionType,
        simulation
      );

      // 古いグループをまとめてFIFO削除する。削除後の再計算は結果を変えない。
      while (transitionCacheEntries >= MAX_TRANSITION_CACHE_ENTRIES) {
        const oldestKey = transitionCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestGroup = transitionCache.get(oldestKey);
        transitionCacheEntries -= Object.keys(oldestGroup ?? {}).length;
        transitionCache.delete(oldestKey);
        if (oldestKey === keyPrefix) {
          cachedGroup = null;
          // 現在のキー自身が追い出された特殊ケースだけ、既存分を
          // 一時グループに退避する。通常経路ではこの配列を作らない。
          if (fallbackGroup === null) {
            fallbackGroup = Object.create(null);
            for (const requestedAction of actionTypes) {
              const previous = originalGroup?.[requestedAction];
              if (previous) fallbackGroup[requestedAction] = previous;
            }
          }
        }
      }

      if (!cachedGroup || !transitionCache.has(keyPrefix)) {
        cachedGroup = Object.create(null);
        transitionCache.set(keyPrefix, cachedGroup);
      }
      cachedGroup[actionType] = localTransition;
      transitionCacheEntries += 1;
      if (fallbackGroup) fallbackGroup[actionType] = localTransition;
      transitionActionsBuilt += 1;
    }

    // キャッシュ値はローカル座標のまま返す。
    // origin変換は各分岐がnextStateを作る段階で行う。
    return fallbackGroup ?? cachedGroup;
  };

  // ----------------------------------------------
  // 抽選結果から獲得キャラクターを追加
  // ----------------------------------------------

  const collectCharacters = (
    draws,
    legendMask,
    uberMask,
    legendCount,
    uberCount,
    legendMaskKey,
    uberMaskKey
  ) => {
    const originalLegendMask = legendMask;
    const originalUberMask = uberMask;

    for (const draw of draws) {
      if (draw.id <= 0) continue;

      if (draw.rarity === RARITY.LEGEND_RARE) {
        const bit = legendBitById.get(draw.id);

        if (bit !== undefined && (legendMask & bit) === 0n) {
          legendMask |= bit;
          legendCount += 1;
        }
      } else if (draw.rarity === RARITY.UBER_RARE) {
        const bit = uberBitById.get(draw.id);

        if (bit !== undefined && (uberMask & bit) === 0n) {
          uberMask |= bit;
          uberCount += 1;
        }
      }
    }

    return {
      legendMask,
      uberMask,
      legendCount,
      uberCount,
      legendMaskKey: legendMask === originalLegendMask
        ? legendMaskKey
        : legendMask.toString(36),
      uberMaskKey: uberMask === originalUberMask
        ? uberMaskKey
        : uberMask.toString(36),
    };
  };

    // ----------------------------------------------
  // 必須セルの通過状況をビットマスクで更新
  // ----------------------------------------------

  const collectRequiredMask = (
    draws,
    eventKey,
    currentMask,
    origin
  ) => {
    let nextMask = currentMask;
    const eventBits = requiredBitsByEvent.get(eventKey);

    if (!eventBits) {
      return nextMask;
    }

    for (const draw of draws) {
      // mapLocalPosition()は表示用cell/position文字列も生成するため、
      // 必須セル照合では座標変換の整数演算だけを直接行う。
      const localSequence = draw.sequence ?? 1;
      const localTrack = draw.track === "B" ? 1 : 0;
      const mappedTrack = origin.track ^ localTrack;
      const mappedSequence =
        origin.sequence +
        localSequence -
        1 +
        (origin.track === 1 && localTrack === 1 ? 1 : 0);

      const positionCode =
        mappedSequence * 4 +
        (mappedTrack === 1 ? 2 : 0) +
        (draw.isGuaranteed ? 1 : 0);
      const bit = eventBits.get(positionCode);

      if (bit !== undefined) {
        nextMask = addRequiredBit(nextMask, bit);
      }
    }

    return nextMask;
  };

  // 未通過の必須セルのうち、現在の状態から既に到達不能なものが
  // 一つでもあれば、この状態から先を探索する必要はない。
  const hasUnreachableRequiredCell = (state) => {
    if (requiredCellInfo.length === 0) {
      return false;
    }

    requiredExpiryChecks += 1;

    const expiredMask =
      expiredRequiredMaskBySegment[state.segmentIndex] ??
      expiredRequiredMaskBySegment[segments.length];

    // 期限切れセルのうち、まだ通過していないビットが1つでもあれば到達不能。
    return useBigIntMask
      ? (expiredMask & ~state.requiredMask) !== 0n
      : (expiredMask & ~state.requiredMask) !== 0;
  };


  // 残り開催区間で実際に存在する操作種別だけを用いた、安全側の抽選上界。
  // 通常ガチャとステップアップが別々の期間に存在していても、資源を
  // 自由に組み合わせられるものとして数えるため、実現可能数を過小評価しない。
  const remainingDrawUpperBound = (state) => {
    const availability =
      suffixActionAvailability[state.segmentIndex] ??
      suffixActionAvailability[segments.length];

    if (!availability.hasNormal && !availability.hasStepUp) {
      return 0;
    }

    let maximum = availability.hasNormal
      ? state.rareTickets
      : 0;

    if (availability.hasNormal && availability.hasStepUp) {
      maximum += maxCatFoodPulls(state.catFood);
    } else if (availability.hasNormal) {
      maximum +=
        Math.floor(state.catFood / CAT_FOOD_ELEVEN_COST) *
        ELEVEN_PULL_COUNT;
    } else {
      maximum +=
        Math.floor(state.catFood / CAT_FOOD_STEP_UP_COST) *
        STEP_UP_PULL_COUNT;
    }

    return maximum;
  };

  // 現在のbestを超える可能性がない状態は、このsolve内の枝から省略できる。
  // bestが有効な解である場合に限り、primary / legendの上界が厳密に劣る
  // ときだけ枝刈りする。同点の場合は既存のタイブレークを調べるため探索する。
  // DFS全体で共有する実行可能解の下界。
  // 同点時のタイブレークは枝刈りに使わず、primary objectiveが
  // 厳密に劣ることを証明できる場合だけグローバル枝刈りする。
  let globalBestTotal = -1;
  let globalBestLegend = -1;

  const updateGlobalIncumbent = (state, valid) => {
    if (!valid) return;

    const total = state.legendCount + state.uberCount;
    if (
      total > globalBestTotal ||
      (total === globalBestTotal && state.legendCount > globalBestLegend)
    ) {
      globalBestTotal = total;
      globalBestLegend = state.legendCount;
    }
  };



  // 親側の分岐判定で一度だけ上界を計算し、global incumbentと
  // solve内bestの両方を検査する。先に資源だけの軽い上界を使い、
  // 必要な場合に限ってBigIntのpopcountを行う。
  const canPotentiallyBeat = (state, best) => {
    const currentTotal = state.legendCount + state.uberCount;
    const globalNeedsCheck =
      globalBestTotal >= 0 &&
      (
        currentTotal < globalBestTotal ||
        (
          currentTotal === globalBestTotal &&
          state.legendCount < globalBestLegend
        )
      );

    // 最良解がなく、global incumbentもこの状態より強くないなら、
    // 上界計算自体を省略できる。
    if (!best.valid && !globalNeedsCheck) {
      return true;
    }

    const drawBudget = remainingDrawUpperBound(state);
    const resourceOnlyUpperTotal = currentTotal + drawBudget;

    if (
      globalNeedsCheck &&
      resourceOnlyUpperTotal < globalBestTotal
    ) {
      statesGlobalBoundPruned += 1;
      return false;
    }

    const bestTotal = best.valid
      ? best.legendCount + best.uberCount
      : -1;

    if (
      best.valid &&
      resourceOnlyUpperTotal < bestTotal
    ) {
      return false;
    }

    // 今後1回も抽選できない場合は、pool maskやBigIntを調べなくても
    // 現在の獲得数だけで上界が確定する。
    if (drawBudget === 0) {
      if (
        globalNeedsCheck &&
        currentTotal === globalBestTotal &&
        state.legendCount < globalBestLegend
      ) {
        statesGlobalBoundPruned += 1;
        return false;
      }

      if (
        best.valid &&
        (
          currentTotal < bestTotal ||
          (
            currentTotal === bestTotal &&
            state.legendCount < best.legendCount
          )
        )
      ) {
        return false;
      }

      return true;
    }

    const potential =
      futurePotentialMasks[state.segmentIndex] ??
      futurePotentialMasks[segments.length];

    const possibleNewLegends = countSetBits(
      potential.legendMask & ~state.legendMask
    );
    const possibleNewUbers = countSetBits(
      potential.uberMask & ~state.uberMask
    );

    const upperTotal = currentTotal + Math.min(
      possibleNewLegends + possibleNewUbers,
      drawBudget
    );
    const upperLegend = state.legendCount + Math.min(
      possibleNewLegends,
      drawBudget
    );

    // poolに存在しない種類は獲得できないことも考慮したグローバル上界。
    // totalまたは伝説レア数で既知の実行可能解を厳密に下回る場合のみ枝刈り。
    if (
      globalNeedsCheck &&
      (
        upperTotal < globalBestTotal ||
        (
          upperTotal === globalBestTotal &&
          upperLegend < globalBestLegend
        )
      )
    ) {
      statesGlobalBoundPruned += 1;
      return false;
    }

    if (
      best.valid &&
      (
        upperTotal < bestTotal ||
        (
          upperTotal === bestTotal &&
          upperLegend < best.legendCount
        )
      )
    ) {
      return false;
    }

    return true;
  };




  // ----------------------------------------------
  // 再帰的に最適ルートを探索
  // ----------------------------------------------

  const solve = (state, isRoot = false) => {
    const key = makeStateKey(state);

    // --------------------------------------------
    // メモ化された探索結果を確認
    // --------------------------------------------

    const memoizedResult = memo.get(key);
    if (memoizedResult !== undefined) {
      memoHits += 1;
      // 保存済みsuffix結果は不変として扱う。親が採用する場合だけ複製する。
      return memoizedResult;
    }

    // --------------------------------------------
    // 現在の状態で何もしない場合
    // --------------------------------------------

    const terminal = {
      legendMask: state.legendMask,
      uberMask: state.uberMask,
      legendCount: state.legendCount,
      uberCount: state.uberCount,

      remainingDrawBudget:
        remainingDrawBudget(state),

      remainingRareTickets: state.rareTickets,
      remainingCatFood: state.catFood,

      pullsUsed: 0,

      catFoodSingles: 0,

      elevenDraws: 0,

      routeNode: null,
      routeLength: 0,

      complete: true,

      // 必須セルのビットがすべて立っているか確認する。
      valid:
        (state.requiredMask & allRequiredMask) === allRequiredMask,
    };

    // 必須条件をすべて満たした状態は、その時点で終了しても実行可能。
    // これを全探索共通のincumbentとして保持する。
    updateGlobalIncumbent(state, terminal.valid);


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
        memo.set(key, terminal);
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

    // 探索開始前に作成した実行可能な初期候補をrootのbestへ反映する。
    // これは枝刈り用のincumbentであり、厳密探索の分岐はすべて残す。
    if (isRoot && initialHeuristicResult && isBetter(initialHeuristicResult, best)) {
      best = cloneResult(initialHeuristicResult);
    }

    // この状態からの全分岐を調べられたか。
    let allBranchesComplete = true;

    // --------------------------------------------
    // 次の開催期間まで待つ選択肢
    // --------------------------------------------

    if (
      state.segmentIndex + 1 <
      segments.length
    ) {
      const waitState = {
        ...state,
        segmentIndex: state.segmentIndex + 1,
      };

      if (canPotentiallyBeat(waitState, best)) {
        const waitResult = solve(waitState);

        if (!waitResult.complete) {
          allBranchesComplete = false;
        }

        if (isBetter(waitResult, best)) {
          best = cloneResult(waitResult);
        }
      } else {
        statesPruned += 1;
        statesBoundPruned += 1;
      }
    }

    // --------------------------------------------
    // 現在開催中の各ガチャを調べる
    // --------------------------------------------

    for (const candidate of segment.events) {
      const { eventKey, event } = candidate;

      const canSingle =
        state.rareTickets > 0;

      const canEleven =
        !event.step_up &&
        state.catFood >= CAT_FOOD_ELEVEN_COST;

      const canStepUp =
        event.step_up &&
        state.catFood >= CAT_FOOD_STEP_UP_COST;

      const actionTypes = [];
      if (canSingle) actionTypes.push("single");
      if (canEleven) actionTypes.push("eleven");
      if (canStepUp) actionTypes.push("step-up");

      const transitions = actionTypes.length > 0
        ? getTransitions(state, eventKey, actionTypes)
        : null;

      // ==========================================
      // レアチケット単発
      // ==========================================

      // 単発はレアチケットのみ。
      // ステップアップ開催中でも単発は可能だが、3→5→7連の途中には挟めない。
      if (canSingle) {
        const transition = transitions.single;

        const collected = collectCharacters(
          transition.draws,
          state.legendMask,
          state.uberMask,
          state.legendCount,
          state.uberCount,
          state.legendMaskKey,
          state.uberMaskKey
        );

        const nextState = {
          ...state,

          routeLength: state.routeLength + 1,

          nextRaritySeed:
            transition.nextRaritySeed,

          lastCat:
            transition.nextLastCat,

          origin:
            mapLocalOrigin(transition.nextOrigin, state.origin),

          rareTickets:
            state.rareTickets - 1,

          ...collected,

          requiredMask: collectRequiredMask(
            transition.draws,
            eventKey,
            state.requiredMask,
            state.origin
          ),
        };

        if (!canPotentiallyBeat(nextState, best)) {
          statesPruned += 1;
          statesBoundPruned += 1;
        } else {
          const future = solve(nextState);

          if (!future.complete) {
            allBranchesComplete = false;
          }

          if (isBetterWithActionPrefix(future, best, 0)) {
            const step = {
              date: segment.startDate,
              eventKey,
              eventName: event.name ?? eventKey,
              action: "rare-ticket-single",
              actionLabel: "レアチケット単発",
              pullCount: 1,
              // 出力時にローカル座標を絶対座標へ戻すため保存。
              origin: state.origin,
              draws: transition.draws,
            };

            best = cloneResult(
              {
                ...future,
                pullsUsed: future.pullsUsed + 1,
                catFoodSingles: future.catFoodSingles,
                elevenDraws: future.elevenDraws,
              },
              step
            );
          }
        }
      }

      // ==========================================
      // 通常ネコカン11連
      // ==========================================

      if (canEleven) {
        const transition = transitions.eleven;

        const collected = collectCharacters(
          transition.draws,
          state.legendMask,
          state.uberMask,
          state.legendCount,
          state.uberCount,
          state.legendMaskKey,
          state.uberMaskKey
        );

        const nextState = {
          ...state,

          routeLength: state.routeLength + 1,

          nextRaritySeed:
            transition.nextRaritySeed,

          lastCat:
            transition.nextLastCat,

          origin:
            mapLocalOrigin(transition.nextOrigin, state.origin),

          catFood:
            state.catFood -
            CAT_FOOD_ELEVEN_COST,

          elevenDraws:
            state.elevenDraws + 1,

          ...collected,

          requiredMask: collectRequiredMask(
            transition.draws,
            eventKey,
            state.requiredMask,
            state.origin
          ),
        };

        if (!canPotentiallyBeat(nextState, best)) {
          statesPruned += 1;
          statesBoundPruned += 1;
        } else {
          const future = solve(nextState);

          if (!future.complete) {
            allBranchesComplete = false;
          }

          if (isBetterWithActionPrefix(future, best, 1)) {
            const step = {
              date: segment.startDate,
              eventKey,
              eventName: event.name ?? eventKey,
              action: "cat-food-11-draw",
              actionLabel: event.guaranteed
                ? "ネコカン11連（確定枠あり）"
                : "ネコカン11連",
              pullCount: ELEVEN_PULL_COUNT,
              origin: state.origin,
              draws: transition.draws,
            };

            best = cloneResult(
              {
                ...future,
                pullsUsed: future.pullsUsed + ELEVEN_PULL_COUNT,
                catFoodSingles: future.catFoodSingles,
                elevenDraws: future.elevenDraws + 1,
              },
              step
            );
          }
        }
      }

      // ==========================================
      // ステップアップ15連
      // ==========================================

      if (canStepUp) {
        const transition = transitions["step-up"];

        const collected = collectCharacters(
          transition.draws,
          state.legendMask,
          state.uberMask,
          state.legendCount,
          state.uberCount,
          state.legendMaskKey,
          state.uberMaskKey
        );

        const nextState = {
          ...state,

          routeLength: state.routeLength + 1,

          nextRaritySeed:
            transition.nextRaritySeed,

          lastCat:
            transition.nextLastCat,

          origin:
            mapLocalOrigin(transition.nextOrigin, state.origin),

          catFood:
            state.catFood -
            CAT_FOOD_STEP_UP_COST,

          ...collected,

          requiredMask: collectRequiredMask(
            transition.draws,
            eventKey,
            state.requiredMask,
            state.origin
          ),
        };

        if (!canPotentiallyBeat(nextState, best)) {
          statesPruned += 1;
          statesBoundPruned += 1;
        } else {
          const future = solve(nextState);

          if (!future.complete) {
            allBranchesComplete = false;
          }

          if (isBetterWithActionPrefix(future, best, 0)) {
            const step = {
              date: segment.startDate,
              eventKey,
              eventName: event.name ?? eventKey,
              action: "step-up",
              actionLabel: "ステップアップ（3→5→7連）",
              pullCount: STEP_UP_PULL_COUNT,
              origin: state.origin,
              draws: transition.draws,
            };

            best = cloneResult(
              {
                ...future,
                pullsUsed: future.pullsUsed + STEP_UP_PULL_COUNT,
                catFoodSingles: future.catFoodSingles,
                elevenDraws: future.elevenDraws,
              },
              step
            );
          }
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
        memo.set(key, best);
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

    legendMask: 0n,
    uberMask: 0n,
    legendMaskKey: "0",
    uberMaskKey: "0",
    legendCount: 0,
    uberCount: 0,

    requiredMask: emptyRequiredMask,
  };

    // ------------------------------------------------
  // 厳密探索前の初期実行可能解を複数の貪欲方針で生成
  // ------------------------------------------------
  // これらは探索順序を改善するための候補生成にのみ使う。
  // 近似候補で探索範囲を削ることはなく、最終的な最適性は後続の
  // 完全なBranch and Bound探索によってのみ保証する。
  let initialHeuristicResult = null;
  let initialHeuristicState = null;
  let heuristicRuns = 0;
  let heuristicTransitionsConsidered = 0;

  if (requiredCellInfo.length === 0) {
    const eventScores = new Map();

    const getGreedyEventScore = (candidate, state) => {
      let poolMasks = eventScores.get(candidate.eventKey);
      if (!poolMasks) {
        poolMasks = getEventPotentialMasks(candidate);
        eventScores.set(candidate.eventKey, poolMasks);
      }

      const uncollectedLegend = poolMasks.legendMask & ~state.legendMask;
      const uncollectedUber = poolMasks.uberMask & ~state.uberMask;
      return {
        total: countSetBits(uncollectedLegend) +
          countSetBits(uncollectedUber),
        legend: countSetBits(uncollectedLegend),
      };
    };

    const buildGreedyCandidate = (startSegment, scoreMode, maxActionsPerSegment) => {
      let state = {
        ...initialState,
        segmentIndex: startSegment,
        origin: { ...initialState.origin },
      };
      const steps = [];
      let pullsUsed = 0;
      let actionsInSegment = 0;
      let guard = 0;

      while (state.segmentIndex < segments.length && guard < 1000) {
        guard += 1;
        const segment = segments[state.segmentIndex];

        if (!segment || segment.events.length === 0) {
          state.segmentIndex += 1;
          actionsInSegment = 0;
          continue;
        }

        const options = [];

        for (const candidate of segment.events) {
          const { eventKey, event } = candidate;
          const actionTypes = [];

          if (state.rareTickets > 0) {
            actionTypes.push("single");
          }
          if (!event.step_up && state.catFood >= CAT_FOOD_ELEVEN_COST) {
            actionTypes.push("eleven");
          }
          if (event.step_up && state.catFood >= CAT_FOOD_STEP_UP_COST) {
            actionTypes.push("step-up");
          }
          if (actionTypes.length === 0) continue;

          const transitions = getTransitions(state, eventKey, actionTypes);
          const poolScore = getGreedyEventScore(candidate, state);

          for (const actionType of actionTypes) {
            const transition = transitions[actionType];
            const collected = collectCharacters(
              transition.draws,
              state.legendMask,
              state.uberMask,
              state.legendCount,
              state.uberCount,
              state.legendMaskKey,
              state.uberMaskKey
            );

            const newLegend = collected.legendCount - state.legendCount;
            const newUber = collected.uberCount - state.uberCount;
            const newTotal = newLegend + newUber;
            const pullCount = actionType === "single"
              ? 1
              : actionType === "eleven"
                ? ELEVEN_PULL_COUNT
                : STEP_UP_PULL_COUNT;

            let nextState;
            if (actionType === "single") {
              nextState = {
                ...state,
                routeLength: state.routeLength + 1,
                nextRaritySeed: transition.nextRaritySeed,
                lastCat: transition.nextLastCat,
                origin: mapLocalOrigin(transition.nextOrigin, state.origin),
                rareTickets: state.rareTickets - 1,
                ...collected,
                requiredMask: collectRequiredMask(
                  transition.draws, eventKey, state.requiredMask, state.origin
                ),
              };
            } else if (actionType === "eleven") {
              nextState = {
                ...state,
                routeLength: state.routeLength + 1,
                nextRaritySeed: transition.nextRaritySeed,
                lastCat: transition.nextLastCat,
                origin: mapLocalOrigin(transition.nextOrigin, state.origin),
                catFood: state.catFood - CAT_FOOD_ELEVEN_COST,
                elevenDraws: state.elevenDraws + 1,
                ...collected,
                requiredMask: collectRequiredMask(
                  transition.draws, eventKey, state.requiredMask, state.origin
                ),
              };
            } else {
              nextState = {
                ...state,
                routeLength: state.routeLength + 1,
                nextRaritySeed: transition.nextRaritySeed,
                lastCat: transition.nextLastCat,
                origin: mapLocalOrigin(transition.nextOrigin, state.origin),
                catFood: state.catFood - CAT_FOOD_STEP_UP_COST,
                ...collected,
                requiredMask: collectRequiredMask(
                  transition.draws, eventKey, state.requiredMask, state.origin
                ),
              };
            }

            const step = {
              date: segment.startDate,
              eventKey,
              eventName: event.name ?? eventKey,
              action: actionType === "single"
                ? "rare-ticket-single"
                : actionType === "eleven"
                  ? "cat-food-11-draw"
                  : "step-up",
              actionLabel: actionType === "single"
                ? "レアチケット単発"
                : actionType === "eleven"
                  ? event.guaranteed
                    ? "ネコカン11連（確定枠あり）"
                    : "ネコカン11連"
                  : "ステップアップ（3→5→7連）",
              pullCount,
              origin: state.origin,
              draws: transition.draws,
            };

            const option = {
              nextState,
              step,
              pullCount,
              newTotal,
              newLegend,
              poolTotal: poolScore.total,
              poolLegend: poolScore.legend,
              actionType,
              eventKey,
            };
            options.push(option);
            heuristicTransitionsConsidered += 1;
          }
        }

        if (options.length === 0) {
          state.segmentIndex += 1;
          actionsInSegment = 0;
          continue;
        }

        const compareOptions = (a, b) => {
          const scoreFor = (option) => {
            if (scoreMode === 0) {
              return [option.newTotal, option.newLegend, option.poolTotal, option.pullCount];
            }
            if (scoreMode === 1) {
              return [option.newLegend, option.newTotal, option.poolLegend, option.poolTotal, option.pullCount];
            }
            if (scoreMode === 2) {
              return [
                option.newTotal / option.pullCount,
                option.newTotal,
                option.newLegend,
                option.poolTotal,
                option.pullCount,
              ];
            }
            if (scoreMode === 3) {
              return [option.poolTotal, option.poolLegend, option.newTotal, option.newLegend, option.pullCount];
            }
            if (scoreMode === 4) {
              return [option.newTotal, option.poolTotal, option.newLegend, option.poolLegend, option.pullCount];
            }
            return [option.newLegend, option.poolTotal, option.newTotal, option.poolLegend, option.pullCount];
          };
          const sa = scoreFor(a);
          const sb = scoreFor(b);
          for (let i = 0; i < sa.length; i += 1) {
            if (sa[i] !== sb[i]) return sb[i] - sa[i];
          }
          if (a.actionType !== b.actionType) {
            const order = { eleven: 0, "step-up": 1, single: 2 };
            return order[a.actionType] - order[b.actionType];
          }
          return a.eventKey.localeCompare(b.eventKey);
        };

        options.sort(compareOptions);
        const chosen = options[0];
        state = chosen.nextState;
        steps.push(chosen.step);
        pullsUsed += chosen.pullCount;
        actionsInSegment += 1;

        if (actionsInSegment >= maxActionsPerSegment) {
          state.segmentIndex += 1;
          actionsInSegment = 0;
        }
      }

      const valid =
        (state.requiredMask & allRequiredMask) === allRequiredMask;
      if (!valid) return null;

      const routeNode = steps.reduceRight(
        (next, step) => ({ step, next }),
        null
      );

      return {
        finalState: state,
        result: {
          legendMask: state.legendMask,
          uberMask: state.uberMask,
          legendCount: state.legendCount,
          uberCount: state.uberCount,
          remainingDrawBudget: remainingDrawBudget(state),
          remainingRareTickets: state.rareTickets,
          remainingCatFood: state.catFood,
          pullsUsed,
          catFoodSingles: state.catFoodSingles ?? 0,
          elevenDraws: state.elevenDraws ?? 0,
          routeNode,
          routeLength: steps.length,
          complete: true,
          valid: true,
        },
      };
    };

    const startSegments = [...new Set([
      0,
      Math.floor((segments.length - 1) / 2),
      segments.length - 1,
    ])];
    const policies = [
      { scoreMode: 0, maxActions: Number.MAX_SAFE_INTEGER },
      { scoreMode: 1, maxActions: Number.MAX_SAFE_INTEGER },
      { scoreMode: 2, maxActions: Number.MAX_SAFE_INTEGER },
      { scoreMode: 0, maxActions: 1 },
      { scoreMode: 1, maxActions: 2 },
      { scoreMode: 2, maxActions: 2 },
    ];

    for (const startSegment of startSegments) {
      for (const policy of policies) {
        heuristicRuns += 1;
        const candidate = buildGreedyCandidate(
          startSegment,
          policy.scoreMode,
          policy.maxActions
        );
        if (candidate && (
          initialHeuristicResult === null ||
          isBetter(candidate.result, initialHeuristicResult)
        )) {
          initialHeuristicResult = candidate.result;
          initialHeuristicState = candidate.finalState;
        }
      }
    }

    // Beam searchは暫定解の発見だけに使う。各候補は実際の遷移を通った
    // 実行可能ルートであり、beamから落ちた状態を厳密探索で枝刈りする用途には使わない。
    const buildBeamCandidate = (beamWidth, scoreMode) => {
      let beam = [{
        state: { ...initialState, origin: { ...initialState.origin } },
        steps: [],
        pullsUsed: 0,
      }];
      let beamBest = null;
      let beamBestState = null;
      const maxDepth = 170;

      const makeNodeResult = (node) => ({
        legendMask: node.state.legendMask,
        uberMask: node.state.uberMask,
        legendCount: node.state.legendCount,
        uberCount: node.state.uberCount,
        remainingDrawBudget: remainingDrawBudget(node.state),
        remainingRareTickets: node.state.rareTickets,
        remainingCatFood: node.state.catFood,
        pullsUsed: node.pullsUsed,
        catFoodSingles: node.state.catFoodSingles ?? 0,
        elevenDraws: node.state.elevenDraws ?? 0,
        routeNode: node.steps.reduceRight(
          (next, step) => ({ step, next }),
          null
        ),
        routeLength: node.state.routeLength,
        complete: true,
        valid: true,
      });

      const updateBeamBest = (node) => {
        const candidate = makeNodeResult(node);
        if (beamBest === null || isBetter(candidate, beamBest)) {
          beamBest = candidate;
          beamBestState = node.state;
        }
      };

      const compareBeamNodes = (a, b) => {
        const scoreNode = (node) => {
          const state = node.state;
          const total = state.legendCount + state.uberCount;
          const drawBudget = remainingDrawUpperBound(state);
          const potential = futurePotentialMasks[state.segmentIndex] ??
            futurePotentialMasks[segments.length];
          const newLegends = countSetBits(potential.legendMask & ~state.legendMask);
          const newUbers = countSetBits(potential.uberMask & ~state.uberMask);
          const upperTotal = total + Math.min(newLegends + newUbers, drawBudget);
          const upperLegend = state.legendCount + Math.min(newLegends, drawBudget);
          const remBudget = remainingDrawBudget(state);

          if (scoreMode === 0) {
            return [upperTotal, upperLegend, total, state.legendCount, -state.routeLength, remBudget];
          }
          if (scoreMode === 1) {
            return [total, state.legendCount, upperTotal, upperLegend, -state.routeLength, remBudget];
          }
          return [upperLegend, upperTotal, state.legendCount, total, remBudget, -state.routeLength];
        };

        const sa = scoreNode(a);
        const sb = scoreNode(b);
        for (let i = 0; i < sa.length; i += 1) {
          if (sa[i] !== sb[i]) return sb[i] - sa[i];
        }
        return 0;
      };

      for (let depth = 0; depth < maxDepth && beam.length > 0; depth += 1) {
        const expanded = [];
        const seen = new Set();

        for (const node of beam) {
          updateBeamBest(node);
          const state = node.state;
          const segment = segments[state.segmentIndex];
          if (!segment) continue;

          if (state.segmentIndex + 1 < segments.length) {
            expanded.push({
              state: { ...state, segmentIndex: state.segmentIndex + 1 },
              steps: node.steps,
              pullsUsed: node.pullsUsed,
            });
          }

          for (const candidate of segment.events) {
            const { eventKey, event } = candidate;
            const actionTypes = [];
            if (state.rareTickets > 0) actionTypes.push("single");
            if (!event.step_up && state.catFood >= CAT_FOOD_ELEVEN_COST) actionTypes.push("eleven");
            if (event.step_up && state.catFood >= CAT_FOOD_STEP_UP_COST) actionTypes.push("step-up");
            if (actionTypes.length === 0) continue;

            const transitions = getTransitions(state, eventKey, actionTypes);
            for (const actionType of actionTypes) {
              const transition = transitions[actionType];
              const collected = collectCharacters(
                transition.draws, state.legendMask, state.uberMask,
                state.legendCount, state.uberCount,
                state.legendMaskKey, state.uberMaskKey
              );
              const pullCount = actionType === "single"
                ? 1
                : actionType === "eleven"
                  ? ELEVEN_PULL_COUNT
                  : STEP_UP_PULL_COUNT;

              const nextState = {
                ...state,
                routeLength: state.routeLength + 1,
                nextRaritySeed: transition.nextRaritySeed,
                lastCat: transition.nextLastCat,
                origin: mapLocalOrigin(transition.nextOrigin, state.origin),
                rareTickets: actionType === "single"
                  ? state.rareTickets - 1
                  : state.rareTickets,
                catFood: actionType === "eleven"
                  ? state.catFood - CAT_FOOD_ELEVEN_COST
                  : actionType === "step-up"
                    ? state.catFood - CAT_FOOD_STEP_UP_COST
                    : state.catFood,
                elevenDraws: state.elevenDraws + (actionType === "eleven" ? 1 : 0),
                ...collected,
                requiredMask: collectRequiredMask(
                  transition.draws, eventKey, state.requiredMask, state.origin
                ),
              };

              const step = {
                date: segment.startDate,
                eventKey,
                eventName: event.name ?? eventKey,
                action: actionType === "single"
                  ? "rare-ticket-single"
                  : actionType === "eleven"
                    ? "cat-food-11-draw"
                    : "step-up",
                actionLabel: actionType === "single"
                  ? "レアチケット単発"
                  : actionType === "eleven"
                    ? event.guaranteed
                      ? "ネコカン11連（確定枠あり）"
                      : "ネコカン11連"
                    : "ステップアップ（3→5→7連）",
                pullCount,
                origin: state.origin,
                draws: transition.draws,
              };

              expanded.push({
                state: nextState,
                steps: [...node.steps, step],
                pullsUsed: node.pullsUsed + pullCount,
              });
              heuristicTransitionsConsidered += 1;
            }
          }
        }

        if (expanded.length === 0) break;

        const unique = [];
        for (const node of expanded) {
          const state = node.state;
          const key = `${makeStateKey(state)}|${state.elevenDraws}|${state.routeLength}|${node.pullsUsed}`;
          if (seen.has(key)) continue;
          seen.add(key);
          unique.push(node);
        }

        unique.sort(compareBeamNodes);
        beam = unique.slice(0, beamWidth);
      }

      if (beamBest) {
        return { result: beamBest, finalState: beamBestState };
      }
      return null;
    };

    const beamCandidate = buildBeamCandidate(24, 0);
    heuristicRuns += 1;
    if (beamCandidate && (
      initialHeuristicResult === null ||
      isBetter(beamCandidate.result, initialHeuristicResult)
    )) {
      initialHeuristicResult = beamCandidate.result;
      initialHeuristicState = beamCandidate.finalState;
    }

    if (initialHeuristicResult && initialHeuristicState) {
      // 初期候補の生成中に到達した実状態をそのまま登録する。
      // ルートを再シミュレーションする必要はなく、遷移と状態は同じ処理で構築済み。
      updateGlobalIncumbent(initialHeuristicState, true);
    }
  } else {
    // 必須セルがあるケースでも、厳密探索の前に実際の抽選遷移だけを使って
    // 実行可能ルート候補を探す。Beamから外れた状態は厳密探索で一切枝刈りしない。
    // これにより、必須セルありの高予算ケースで探索上限に達する前に
    // 条件達成ルートを見つけ、search-incompleteと「不可能」を混同しない。
    const requiredCellCount = (mask) =>
      useBigIntMask ? countSetBits(mask) : countSetBits(BigInt(mask));
    const isRequiredBitSet = (mask, bit) =>
      useBigIntMask ? (mask & bit) !== 0n : (mask & bit) !== 0;

    const eventKeysBySegment = segments.map((segment) =>
      new Set(segment.events.map((candidate) => candidate.eventKey))
    );

    const requiredReadyScore = (state) => {
      const availableKeys = eventKeysBySegment[state.segmentIndex];
      if (!availableKeys) return 0;
      let score = 0;
      for (const info of requiredCellInfo) {
        if (
          !isRequiredBitSet(state.requiredMask, info.bit) &&
          availableKeys.has(info.eventKey) &&
          info.sequence === state.origin.sequence &&
          (info.track === "A" ? 0 : 1) === state.origin.track
        ) {
          score += 1;
        }
      }
      return score;
    };

    const compareRequiredBeamNodes = (left, right) => {
      const leftState = left.state;
      const rightState = right.state;
      const leftCovered = requiredCellCount(leftState.requiredMask);
      const rightCovered = requiredCellCount(rightState.requiredMask);
      if (leftCovered !== rightCovered) return rightCovered - leftCovered;

      const leftReady = requiredReadyScore(leftState);
      const rightReady = requiredReadyScore(rightState);
      if (leftReady !== rightReady) return rightReady - leftReady;

      // 期限が近い必須セルを持つ状態を優先する。これは探索順の評価にだけ使う。
      const urgency = (state) => {
        let nearest = Number.POSITIVE_INFINITY;
        for (const info of requiredCellInfo) {
          if (!isRequiredBitSet(state.requiredMask, info.bit)) {
            nearest = Math.min(nearest, info.lastSegmentIndex - state.segmentIndex);
          }
        }
        return nearest;
      };
      const leftUrgency = urgency(leftState);
      const rightUrgency = urgency(rightState);
      if (leftUrgency !== rightUrgency) return leftUrgency - rightUrgency;

      const leftUpper = remainingDrawUpperBound(leftState);
      const rightUpper = remainingDrawUpperBound(rightState);
      if (leftUpper !== rightUpper) return rightUpper - leftUpper;
      return leftState.routeLength - rightState.routeLength;
    };

    const makeRequiredBeamResult = (node) => ({
      legendMask: node.state.legendMask,
      uberMask: node.state.uberMask,
      legendCount: node.state.legendCount,
      uberCount: node.state.uberCount,
      remainingDrawBudget: remainingDrawBudget(node.state),
      remainingRareTickets: node.state.rareTickets,
      remainingCatFood: node.state.catFood,
      pullsUsed: node.pullsUsed,
      catFoodSingles: node.state.catFoodSingles ?? 0,
      elevenDraws: node.state.elevenDraws ?? 0,
      routeNode: node.steps.reduceRight(
        (next, step) => ({ step, next }),
        null
      ),
      routeLength: node.state.routeLength,
      complete: true,
      valid: true,
    });

    let requiredBeam = [{
      state: { ...initialState, origin: { ...initialState.origin } },
      steps: [],
      pullsUsed: 0,
    }];

    const requiredBeamWidth = 96;
    const requiredBeamMaxDepth = Math.min(300, segments.length + 180);
    let requiredBeamCandidate = null;

    for (let depth = 0; depth < requiredBeamMaxDepth && requiredBeam.length > 0; depth += 1) {
      const expanded = [];
      const seen = new Set();

      for (const node of requiredBeam) {
        const state = node.state;
        const currentMask = state.requiredMask;

        if ((currentMask & allRequiredMask) === allRequiredMask) {
          requiredBeamCandidate = node;
          break;
        }

        if (hasUnreachableRequiredCell(state)) continue;

        const segment = segments[state.segmentIndex];
        if (!segment) continue;

        if (state.segmentIndex + 1 < segments.length) {
          expanded.push({
            state: { ...state, segmentIndex: state.segmentIndex + 1 },
            steps: node.steps,
            pullsUsed: node.pullsUsed,
          });
        }

        for (const candidate of segment.events) {
          const { eventKey, event } = candidate;
          const actionTypes = [];
          if (state.rareTickets > 0) actionTypes.push("single");
          if (!event.step_up && state.catFood >= CAT_FOOD_ELEVEN_COST) actionTypes.push("eleven");
          if (event.step_up && state.catFood >= CAT_FOOD_STEP_UP_COST) actionTypes.push("step-up");
          if (actionTypes.length === 0) continue;

          const transitions = getTransitions(state, eventKey, actionTypes);

          for (const actionType of actionTypes) {
            const transition = transitions[actionType];
            const collected = collectCharacters(
              transition.draws,
              state.legendMask,
              state.uberMask,
              state.legendCount,
              state.uberCount,
              state.legendMaskKey,
              state.uberMaskKey
            );
            const pullCount = actionType === "single"
              ? 1
              : actionType === "eleven"
                ? ELEVEN_PULL_COUNT
                : STEP_UP_PULL_COUNT;

            const nextState = {
              ...state,
              routeLength: state.routeLength + 1,
              nextRaritySeed: transition.nextRaritySeed,
              lastCat: transition.nextLastCat,
              origin: mapLocalOrigin(transition.nextOrigin, state.origin),
              rareTickets: actionType === "single"
                ? state.rareTickets - 1
                : state.rareTickets,
              catFood: actionType === "eleven"
                ? state.catFood - CAT_FOOD_ELEVEN_COST
                : actionType === "step-up"
                  ? state.catFood - CAT_FOOD_STEP_UP_COST
                  : state.catFood,
              elevenDraws: state.elevenDraws + (actionType === "eleven" ? 1 : 0),
              ...collected,
              requiredMask: collectRequiredMask(
                transition.draws, eventKey, state.requiredMask, state.origin
              ),
            };

            const step = {
              date: segment.startDate,
              eventKey,
              eventName: event.name ?? eventKey,
              action: actionType === "single"
                ? "rare-ticket-single"
                : actionType === "eleven"
                  ? "cat-food-11-draw"
                  : "step-up",
              actionLabel: actionType === "single"
                ? "レアチケット単発"
                : actionType === "eleven"
                  ? event.guaranteed
                    ? "ネコカン11連（確定枠あり）"
                    : "ネコカン11連"
                  : "ステップアップ（3→5→7連）",
              pullCount,
              origin: { ...state.origin },
              draws: transition.draws,
            };

            const nextNode = {
              state: nextState,
              steps: [...node.steps, step],
              pullsUsed: node.pullsUsed + pullCount,
            };
            heuristicTransitionsConsidered += 1;

            if ((nextState.requiredMask & allRequiredMask) === allRequiredMask) {
              requiredBeamCandidate = nextNode;
              break;
            }

            if (!hasUnreachableRequiredCell(nextState)) {
              expanded.push(nextNode);
            }
          }
          if (requiredBeamCandidate) break;
        }
        if (requiredBeamCandidate) break;
      }

      if (requiredBeamCandidate) break;
      if (expanded.length === 0) break;

      const unique = [];
      for (const node of expanded) {
        const state = node.state;
        const key = `${makeStateKey(state)}|${state.elevenDraws}|${state.routeLength}|${node.pullsUsed}`;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(node);
      }

      unique.sort(compareRequiredBeamNodes);
      requiredBeam = unique.slice(0, requiredBeamWidth);
    }

    if (requiredBeamCandidate) {
      // 必須セルを通過した直後で候補生成を止めず、残りの開催期間・資源で
      // Legend/Uberを追加できるか、複数の貪欲方針で暫定ルートを延長する。
      // これは探索順序と初期incumbentの改善だけに使い、厳密探索の枝は削らない。
      const extendRequiredCandidate = (scoreMode) => {
        let state = { ...requiredBeamCandidate.state };
        const steps = [...requiredBeamCandidate.steps];
        let pullsUsed = requiredBeamCandidate.pullsUsed;
        let guard = 0;

        while (state.segmentIndex < segments.length && guard < 1000) {
          guard += 1;
          const segment = segments[state.segmentIndex];
          if (!segment || segment.events.length === 0) {
            state = { ...state, segmentIndex: state.segmentIndex + 1 };
            continue;
          }

          const options = [];

          for (const candidate of segment.events) {
            const { eventKey, event } = candidate;
            const actionTypes = [];
            if (state.rareTickets > 0) actionTypes.push("single");
            if (!event.step_up && state.catFood >= CAT_FOOD_ELEVEN_COST) actionTypes.push("eleven");
            if (event.step_up && state.catFood >= CAT_FOOD_STEP_UP_COST) actionTypes.push("step-up");
            if (actionTypes.length === 0) continue;

            const transitions = getTransitions(state, eventKey, actionTypes);
            const potential = getEventPotentialMasks(candidate);
            const poolLegend = countSetBits(potential.legendMask & ~state.legendMask);
            const poolUber = countSetBits(potential.uberMask & ~state.uberMask);
            const poolTotal = poolLegend + poolUber;

            for (const actionType of actionTypes) {
              const transition = transitions[actionType];
              const collected = collectCharacters(
                transition.draws,
                state.legendMask,
                state.uberMask,
                state.legendCount,
                state.uberCount,
                state.legendMaskKey,
                state.uberMaskKey
              );
              const newLegend = collected.legendCount - state.legendCount;
              const newUber = collected.uberCount - state.uberCount;
              const newTotal = newLegend + newUber;
              const pullCount = actionType === "single"
                ? 1
                : actionType === "eleven"
                  ? ELEVEN_PULL_COUNT
                  : STEP_UP_PULL_COUNT;

              const nextState = {
                ...state,
                routeLength: state.routeLength + 1,
                nextRaritySeed: transition.nextRaritySeed,
                lastCat: transition.nextLastCat,
                origin: mapLocalOrigin(transition.nextOrigin, state.origin),
                rareTickets: actionType === "single"
                  ? state.rareTickets - 1
                  : state.rareTickets,
                catFood: actionType === "eleven"
                  ? state.catFood - CAT_FOOD_ELEVEN_COST
                  : actionType === "step-up"
                    ? state.catFood - CAT_FOOD_STEP_UP_COST
                    : state.catFood,
                elevenDraws: state.elevenDraws + (actionType === "eleven" ? 1 : 0),
                ...collected,
                requiredMask: collectRequiredMask(
                  transition.draws, eventKey, state.requiredMask, state.origin
                ),
              };

              const step = {
                date: segment.startDate,
                eventKey,
                eventName: event.name ?? eventKey,
                action: actionType === "single"
                  ? "rare-ticket-single"
                  : actionType === "eleven"
                    ? "cat-food-11-draw"
                    : "step-up",
                actionLabel: actionType === "single"
                  ? "レアチケット単発"
                  : actionType === "eleven"
                    ? event.guaranteed
                      ? "ネコカン11連（確定枠あり）"
                      : "ネコカン11連"
                    : "ステップアップ（3→5→7連）",
                pullCount,
                origin: state.origin,
                draws: transition.draws,
              };

              options.push({
                actionType,
                nextState,
                step,
                pullCount,
                newTotal,
                newLegend,
                poolTotal,
                poolLegend,
              });
            }
          }

          // 待機も候補に含め、将来の開催でより多くの未所持高レアが
          // 期待できる場合に、現在の資源を温存できるようにする。
          if (state.segmentIndex + 1 < segments.length) {
            const futurePotential = futurePotentialMasks[state.segmentIndex + 1];
            const futureLegend = countSetBits(futurePotential.legendMask & ~state.legendMask);
            const futureUber = countSetBits(futurePotential.uberMask & ~state.uberMask);
            options.push({
              actionType: "wait",
              nextState: { ...state, segmentIndex: state.segmentIndex + 1 },
              step: null,
              pullCount: 0,
              newTotal: 0,
              newLegend: 0,
              poolTotal: futureLegend + futureUber,
              poolLegend: futureLegend,
            });
          }

          if (options.length === 0) {
            state = { ...state, segmentIndex: state.segmentIndex + 1 };
            continue;
          }

          // 比較用の配列を毎回生成せず、同じ辞書式スコアを直接比較する。
          const actionOrder = (actionType) => {
            if (actionType === "eleven") return 0;
            if (actionType === "step-up") return 1;
            if (actionType === "single") return 2;
            return 3;
          };

          options.sort((left, right) => {
            const leftWait = left.actionType === "wait";
            const rightWait = right.actionType === "wait";
            const left0 = leftWait ? 0 : (scoreMode === 0 ? left.newTotal : left.newLegend);
            const right0 = rightWait ? 0 : (scoreMode === 0 ? right.newTotal : right.newLegend);
            if (left0 !== right0) return right0 - left0;
            const left1 = leftWait ? 0 : (scoreMode === 0 ? left.newLegend : left.newTotal);
            const right1 = rightWait ? 0 : (scoreMode === 0 ? right.newLegend : right.newTotal);
            if (left1 !== right1) return right1 - left1;
            const left2 = leftWait ? left.poolTotal : (scoreMode === 0 ? left.poolTotal : left.poolLegend);
            const right2 = rightWait ? right.poolTotal : (scoreMode === 0 ? right.poolTotal : right.poolLegend);
            if (left2 !== right2) return right2 - left2;
            const left3 = leftWait ? left.poolLegend : (scoreMode === 0 ? left.poolLegend : left.poolTotal);
            const right3 = rightWait ? right.poolLegend : (scoreMode === 0 ? right.poolLegend : right.poolTotal);
            if (left3 !== right3) return right3 - left3;
            if (left.pullCount !== right.pullCount) return right.pullCount - left.pullCount;
            return actionOrder(left.actionType) - actionOrder(right.actionType);
          });

          const chosen = options[0];
          state = chosen.nextState;
          if (chosen.step) {
            steps.push(chosen.step);
            pullsUsed += chosen.pullCount;
          }
        }

        const routeNode = steps.reduceRight(
          (next, step) => ({ step, next }),
          null
        );
        return {
          finalState: state,
          result: {
            legendMask: state.legendMask,
            uberMask: state.uberMask,
            legendCount: state.legendCount,
            uberCount: state.uberCount,
            remainingDrawBudget: remainingDrawBudget(state),
            remainingRareTickets: state.rareTickets,
            remainingCatFood: state.catFood,
            pullsUsed,
            catFoodSingles: state.catFoodSingles ?? 0,
            elevenDraws: state.elevenDraws ?? 0,
            routeNode,
            routeLength: steps.length,
            complete: true,
            valid: true,
          },
        };
      };

      let bestExtension = {
        finalState: requiredBeamCandidate.state,
        result: makeRequiredBeamResult(requiredBeamCandidate),
      };
      for (const scoreMode of [0, 1]) {
        const extension = extendRequiredCandidate(scoreMode);
        if (isBetter(extension.result, bestExtension.result)) {
          bestExtension = extension;
        }
      }

      initialHeuristicResult = bestExtension.result;
      initialHeuristicState = bestExtension.finalState;
      updateGlobalIncumbent(initialHeuristicState, true);
    }
  }

  const best = solve(initialState, true);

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
        statesBoundPruned,
        statesGlobalBoundPruned,
        statesMemoized: memo.size,
        memoHits,
        transitionsCached: transitionCacheEntries,
        transitionCacheHits,
        transitionSimulations,
        transitionActionsBuilt,
        requiredExpiryChecks,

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
      statesBoundPruned,
      statesGlobalBoundPruned,
      statesMemoized: memo.size,
      memoHits,
      transitionsCached: transitionCacheEntries,
      transitionCacheHits,
      transitionSimulations,
      transitionActionsBuilt,
      requiredExpiryChecks,

      optimalityGuaranteed: true,

      warnings: [...warnings],
    };
  }

  // 全探索が完了したかどうかを最終結果に反映。
  const optimalityGuaranteed = best.complete;

  // ------------------------------------------------
  // キャラクター名を取得
  // ------------------------------------------------

  const namesFor = (mask, idsByBit) => {
    const result = [];

    for (let index = 0; index < idsByBit.length; index += 1) {
      const bit = 1n << BigInt(index);

      if ((mask & bit) === 0n) {
        continue;
      }

      const id = idsByBit[index];
      const info = data.cats[String(id)];
      const name = Array.isArray(info?.name)
        ? info.name[0]
        : info?.name ?? `Unknown #${id}`;

      result.push({ id, name });
    }

    return result;
  };

  // ------------------------------------------------
  // 抽選位置一覧
  // ------------------------------------------------

  // 永続リンクで保持していたルートを、出力時に一度だけ配列化する。
  const bestRoute = [];
  let routeNode = best.routeNode;

  while (routeNode) {
    bestRoute.push(routeNode.step);
    routeNode = routeNode.next;
  }

  // 最終的に選ばれたルートだけ、抽選位置をA/Bトラックの絶対座標へ変換。
  // 探索中の大量の遷移では座標変換を行わず、必要な場合だけ変換する。
  const outputRoute = bestRoute.map((step) => {
    const { origin, draws, ...publicStep } = step;

    const mappedDraws = draws.map((draw) => {
      const localPrefix = `${draw.sequence}${draw.track}`;
      const suffix = draw.position.startsWith(localPrefix)
        ? draw.position.slice(localPrefix.length)
        : "";
      const mapped = mapLocalPosition(
        {
          sequence: draw.sequence,
          track: draw.track === "B" ? 1 : 0,
        },
        origin
      );

      return {
        ...draw,
        position: `${mapped.sequence}${mapped.track === 0 ? "A" : "B"}${suffix}`,
        cell: mapped.cell,
        sequence: mapped.sequence,
        track: mapped.track === 0 ? "A" : "B",
      };
    });

    return {
      ...publicStep,
      draws: mappedDraws,
    };
  });

  const visitedPositions = outputRoute.flatMap(
    (step) => {
      return step.draws.map(
        (draw) => draw.position
      );
    }
  );

  const visitedCells = [
    ...new Set(
      outputRoute.flatMap((step) => {
        return step.draws.map(
          (draw) => draw.cell
        );
      })
    ),
  ];

  // ------------------------------------------------
  // 連続操作をまとめたルート
  // ------------------------------------------------

  const groupedRoute = groupRoute(outputRoute);

  // ------------------------------------------------
  // 最終結果
  // ------------------------------------------------

  return {
    status: "ok",

    optimalityGuaranteed,

    statesVisited,
    statesPruned,
    statesBoundPruned,

    statesMemoized: memo.size,
    memoHits,
    transitionsCached: transitionCacheEntries,
    transitionCacheHits,
    transitionSimulations,
    transitionActionsBuilt,
    statesGlobalBoundPruned,
    requiredExpiryChecks,
    timelineSegments: segments.length,
    heuristicRuns,
    heuristicTransitionsConsidered,
    heuristicBestTotal: initialHeuristicResult
      ? initialHeuristicResult.legendCount + initialHeuristicResult.uberCount
      : null,

    requiredCellsCount: requiredCellInfo.length,

    warnings: [...warnings],

    summary: {
      distinctLegend:
        best.legendCount,

      distinctUber:
        best.uberCount,

      distinctTotal:
        best.legendCount + best.uberCount,

      legendCharacters:
        namesFor(best.legendMask, legendIdsByBit),

      uberCharacters:
        namesFor(best.uberMask, uberIdsByBit),

      pullsUsed:
        best.pullsUsed,

      catFoodSingles:
        best.catFoodSingles,

      elevenDraws:
        best.elevenDraws,

      remainingResources: {
        rareTickets: best.remainingRareTickets,
        catFood: best.remainingCatFood,
      },

      remainingDrawBudget:
        best.remainingDrawBudget,
    },

    // 従来どおりの詳細ルート。
    route: outputRoute,

    // ×n形式にまとめた表示用ルート。
    groupedRoute,

    visitedPositions,

    visitedCells,
  };
}
