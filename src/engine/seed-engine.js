
/**
 * Battle Cats seed engine research prototype.
 *
 * Algorithm reference: Godfat / battle-cats-rolls, Apache-2.0.
 * This is an independent JavaScript port of the core Gacha/GachaPool logic,
 * not a verified complete replacement for the full Godfat application.
 */

export const RARITY = Object.freeze({
  RARE: 2,
  SUPER_RARE: 3,
  UBER_RARE: 4,
  LEGEND_RARE: 5,
});

const UINT32_RANGE = 0x100000000;

const RARITY_KEYS = Object.freeze([
  RARITY.RARE,
  RARITY.SUPER_RARE,
  RARITY.UBER_RARE,
  RARITY.LEGEND_RARE,
]);

/** Apply one xorshift operation using unsigned 32-bit arithmetic. */
function shiftSeed(seed, direction, bits) {
  const value = seed >>> 0;

  if (direction === "left") {
    return (value ^ ((value << bits) >>> 0)) >>> 0;
  }

  return (value ^ (value >>> bits)) >>> 0;
}

/** Godfat's xorshift sequence: left 13, right 17, left 15. */
export function advanceSeed(seed) {
  let next = seed >>> 0;

  next = shiftSeed(next, "left", 13);
  next = shiftSeed(next, "right", 17);
  next = shiftSeed(next, "left", 15);

  return next >>> 0;
}

/** Inverse xorshift sequence, matching Godfat's retreat_seed. */
export function retreatSeed(seed) {
  let previous = seed >>> 0;

  previous = shiftSeed(previous, "left", 15);
  previous = shiftSeed(previous, "left", 30);
  previous = shiftSeed(previous, "right", 17);
  previous = shiftSeed(previous, "left", 13);
  previous = shiftSeed(previous, "left", 26);

  return previous >>> 0;
}

function makeCat({
  id,
  info,
  rarity,
  raritySeed = null,
  score = null,
  slot = null,
  slotSeed = null,
  sequence = null,
  track = null,
  steps = null,
  extraLabel = "",
}) {
  return {
    id,

    name: Array.isArray(info?.name)
      ? info.name[0]
      : (info?.name ?? String(id)),

    info,

    rarity,

    raritySeed,

    score,

    slot,

    slotSeed,

    sequence,

    track,

    steps,

    extraLabel,

    rerolled: null,

    guaranteed: null,

    next: null,
  };
}

function buildPool(data, eventKey) {
  const event = data.events?.[eventKey];

  if (!event) {
    throw new Error(`Event not found: ${eventKey}`);
  }

  const poolRecord = data.gacha?.[String(event.id)];

  if (!poolRecord || !Array.isArray(poolRecord.cats)) {
    throw new Error(
      `Gacha pool not found for event: ${eventKey}`
    );
  }

  const slots = new Map(
    RARITY_KEYS.map((rarity) => [rarity, []])
  );

  for (const id of poolRecord.cats) {
    const cat = data.cats?.[String(id)];

    if (!cat) {
      throw new Error(
        `Character ${id} is missing from cats data`
      );
    }

    const slotList = slots.get(Number(cat.rarity));

    if (slotList) {
      slotList.push(Number(id));
    }
  }

  const probabilityFields = [
    "rare",
    "supa",
    "uber",
    "legend",
  ];

  for (const field of probabilityFields) {
    if (
      !Number.isInteger(event[field]) ||
      event[field] < 0
    ) {
      throw new Error(
        `Invalid ${field} probability in event ${eventKey}`
      );
    }
  }

  const probabilityTotal =
    event.rare +
    event.supa +
    event.uber +
    event.legend;

  if (probabilityTotal !== 10000) {
    throw new Error(
      `Probability total must be 10000, got ${probabilityTotal}`
    );
  }

  return {
    event,
    poolRecord,
    slots,
  };
}

class GachaTrackEngine {
  constructor(data, eventKey, initialSeed) {
    const pool = buildPool(data, eventKey);

    this.data = data;

    this.eventKey = eventKey;

    this.event = pool.event;

    this.poolRecord = pool.poolRecord;

    this.slots = pool.slots;

    this.seed = initialSeed >>> 0;

    this.lastBoth = [null, null];

    // Godfat advances once when a Gacha instance is initialized.
    this.advanceSeed();
  }

  advanceSeed() {
    this.seed = advanceSeed(this.seed);

    return this.seed;
  }

  rollSeed() {
    const result = this.seed;

    this.advanceSeed();

    return result;
  }

  digRarity(score) {
    const {
      rare,
      supa,
      uber,
    } = this.event;

    if (score < rare) {
      return RARITY.RARE;
    }

    if (score < rare + supa) {
      return RARITY.SUPER_RARE;
    }

    if (score < rare + supa + uber) {
      return RARITY.UBER_RARE;
    }

    return RARITY.LEGEND_RARE;
  }

  newCat(rarity, slotSeed, details = {}) {
    const raritySlots = this.slots.get(rarity) ?? [];

    if (raritySlots.length === 0) {
      return makeCat({
        id: -1,
        info: { name: ["N/A"] },
        rarity,
        slotSeed,
        ...details,
      });
    }

    const slot =
      (slotSeed >>> 0) % raritySlots.length;

    const id = raritySlots[slot];

    return makeCat({
      id,
      info: this.data.cats[String(id)],
      rarity,
      slot,
      slotSeed: slotSeed >>> 0,
      ...details,
    });
  }

  rollCat(raritySeed, getSlotSeed) {
    const score = (raritySeed >>> 0) % 10000;

    const rarity = this.digRarity(score);

    const slotSeed = getSlotSeed();

    const cat = this.newCat(rarity, slotSeed);

    cat.raritySeed = raritySeed >>> 0;

    cat.score = score;

    return cat;
  }

  rollCatAndAdvance(raritySeed) {
    return this.rollCat(
      raritySeed,
      () => this.rollSeed()
    );
  }

  rerollCat(cat) {
    const raritySlots =
      this.slots.get(cat.rarity) ?? [];

    const rerollingSlots = raritySlots.slice();

    let nextSeed = cat.slotSeed >>> 0;

    let slot = cat.slot;

    let id = null;

    let steps = null;

    // Godfat retries at most the number of occurrences of the duplicated ID.
    const duplicateCount = rerollingSlots.filter(
      (candidateId) => candidateId === cat.id
    ).length;

    for (
      let count = 1;
      count <= duplicateCount;
      count += 1
    ) {
      nextSeed = advanceSeed(nextSeed);

      rerollingSlots.splice(slot, 1);

      slot = nextSeed % rerollingSlots.length;

      id = rerollingSlots[slot];

      if (id !== cat.id) {
        steps = count;

        break;
      }
    }

    if (id === null || steps === null) {
      throw new Error(
        `Could not resolve duplicate reroll for cat ${cat.id}`
      );
    }

    return makeCat({
      id,

      info: this.data.cats[String(id)],

      rarity: cat.rarity,

      raritySeed: cat.raritySeed,

      score: cat.score,

      slotSeed: nextSeed,

      slot,

      sequence: cat.sequence,

      track: cat.track,

      steps,

      extraLabel: `${cat.extraLabel}R`,
    });
  }

  fillCatLinks(cat, lastCat) {
    if (!cat || !lastCat) {
      return;
    }

    const isDuplicateRare =
      cat.rarity === RARITY.RARE &&
      cat.id > 0 &&
      cat.id === lastCat.id;

    if (isDuplicateRare) {
      lastCat.next =
        cat.rerolled ??
        (cat.rerolled = this.rerollCat(cat));
    } else {
      lastCat.next = cat;
    }
  }

  rollBoth(sequence) {
    const aSeed = this.rollSeed();

    const bSeed = this.seed;

    const aCat = this.rollCatAndAdvance(aSeed);

    const bCat = this.rollCat(
      bSeed,
      () => this.seed
    );

    aCat.track = 0;

    bCat.track = 1;

    aCat.sequence = sequence;

    bCat.sequence = sequence;

    this.fillCatLinks(
      aCat,
      this.lastBoth[0]
    );

    this.fillCatLinks(
      bCat,
      this.lastBoth[1]
    );

    this.lastBoth = [aCat, bCat];

    return [aCat, bCat];
  }

  static nextIndex(track, steps) {
    return Math.floor((track + steps) / 2) + 1;
  }

  static nextTrack(track, steps) {
    return ((track + steps - 1) ^ 1) & 1;
  }

  finishRerolledLinks(rows) {
    for (
      let index = 0;
      index < rows.length;
      index += 1
    ) {
      for (
        let track = 0;
        track < 2;
        track += 1
      ) {
        const rolledCat = rows[index][track];

        const rerolled = rolledCat.rerolled;

        if (!rerolled) {
          continue;
        }

        const nextIndex =
          index +
          GachaTrackEngine.nextIndex(
            track,
            rerolled.steps
          );

        const nextTrack =
          GachaTrackEngine.nextTrack(
            track,
            rerolled.steps
          );

        const nextCat =
          rows[nextIndex]?.[nextTrack];

        this.fillCatLinks(
          nextCat,
          rerolled
        );
      }
    }
  }

  followCat(cat, steps) {
    let current = cat;

    for (
      let index = 0;
      index < steps;
      index += 1
    ) {
      if (!current?.next) {
        return null;
      }

      current = current.next;
    }

    return current;
  }

  fillGuaranteed(rows, guaranteedRolls, rolledCat) {
    const last = this.followCat(
      rolledCat,
      guaranteedRolls - 1
    );

    if (!last) {
      return;
    }

    const nextIndex =
      last.sequence - (last.track ^ 1);

    const nextTrack = last.track ^ 1;

    const nextCat =
      rows[nextIndex]?.[nextTrack];

    if (!nextCat) {
      return;
    }

    const guaranteedSlotSeed =
      rows[last.sequence - 1]?.[last.track]?.raritySeed;

    if (guaranteedSlotSeed === undefined) {
      return;
    }

    rolledCat.guaranteed = this.newCat(
      RARITY.UBER_RARE,
      guaranteedSlotSeed,
      {
        sequence: rolledCat.sequence,

        track: rolledCat.track,

        extraLabel: `${rolledCat.extraLabel}G`,
      }
    );

    rolledCat.guaranteed.next = nextCat;
  }

  finishGuaranteed(rows) {
    // ステップアップは15回目の確定枠を優先。
    // 通常の確定ガチャは11回目。
    const guaranteedRolls = this.event.step_up
      ? 15
      : this.event.guaranteed
        ? 11
        : 0;

    if (guaranteedRolls === 0) {
      return;
    }

    for (const row of rows) {
      for (const rolledCat of row) {
        this.fillGuaranteed(
          rows,
          guaranteedRolls,
          rolledCat
        );

        if (rolledCat.rerolled) {
          this.fillGuaranteed(
            rows,
            guaranteedRolls,
            rolledCat.rerolled
          );
        }
      }
    }
  }
}

/**
 * Simulate both displayed tracks.
 * The rows contain the normal candidates;
 * each candidate may additionally have rerolled and guaranteed alternatives.
 */
export function simulateTracks(
  data,
  eventKey,
  seed,
  count = 200,
  options = {}
) {
  if (
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed >= UINT32_RANGE
  ) {
    throw new Error(
      "Seed must be an unsigned 32-bit integer"
    );
  }

  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10000
  ) {
    throw new Error(
      "Count must be an integer between 1 and 10000"
    );
  }

  const engine = new GachaTrackEngine(
    data,
    eventKey,
    seed
  );

  const rareSlots =
    engine.slots.get(RARITY.RARE) ?? [];

  const rareCounts = new Map();

  for (const id of rareSlots) {
    rareCounts.set(
      id,
      (rareCounts.get(id) ?? 0) + 1
    );
  }

  const maxRerollSteps = Math.max(
    0,
    ...rareCounts.values()
  );

  // ステップアップは15回目の確定枠を優先。
  const guaranteedRolls = engine.event.step_up
    ? 15
    : engine.event.guaranteed
      ? 11
      : 0;

  const bufferRows =
    guaranteedRolls * (maxRerollSteps + 1) +
    maxRerollSteps +
    2;

  const generatedCount =
    count + bufferRows;

  if (generatedCount > 12000) {
    throw new Error(
      "Requested simulation is too large. Reduce count."
    );
  }

  const rows = [];

  for (
    let sequence = 1;
    sequence <= generatedCount;
    sequence += 1
  ) {
    rows.push(
      engine.rollBoth(sequence)
    );
  }

  // When continuing from a previous banner or draw,
  // Godfat links the previous actual result to the first A-track candidate.
  if (options.lastRoll) {
    const lastRoll =
      typeof options.lastRoll === "number"
        ? {
            id: options.lastRoll,

            rarity:
              data.cats?.[
                String(options.lastRoll)
              ]?.rarity,
          }
        : options.lastRoll;

    if (
      !Number.isInteger(lastRoll.id) ||
      !Number.isInteger(lastRoll.rarity)
    ) {
      throw new Error(
        "lastRoll must contain an integer id and rarity."
      );
    }

    engine.fillCatLinks(
      rows[0][0],
      {
        id: lastRoll.id,
        rarity: lastRoll.rarity,
        next: null,
      }
    );
  }

  engine.finishRerolledLinks(rows);

  engine.finishGuaranteed(rows);

  return {
    eventKey,

    event: engine.event,

    eventName: engine.event.name,

    seed: seed >>> 0,

    count,

    guaranteedRolls,

    rows: rows.slice(0, count),
  };
}

function summarizeGuaranteed(cat) {
  if (!cat) {
    return null;
  }

  return {
    id: cat.id,

    name: cat.name,

    nextPosition: cat.next
      ? positionLabel(cat.next)
      : null,
  };
}

function positionLabel(cat) {
  const track =
    cat.track === 0
      ? "A"
      : "B";

  return `${cat.sequence}${track}${cat.extraLabel ?? ""}`;
}

function summarize(cat) {
  return {
    id: cat.id,

    name: cat.name,

    rarity: cat.rarity,

    nextPosition: cat.next
      ? positionLabel(cat.next)
      : null,

    rerolled: cat.rerolled
      ? {
          id: cat.rerolled.id,

          name: cat.rerolled.name,

          steps: cat.rerolled.steps,

          destination:
            `${
              cat.rerolled.sequence +
              GachaTrackEngine.nextIndex(
                cat.track,
                cat.rerolled.steps
              )
            }${
              GachaTrackEngine.nextTrack(
                cat.track,
                cat.rerolled.steps
              ) === 0
                ? "A"
                : "B"
            }`,

          guaranteed: summarizeGuaranteed(
            cat.rerolled.guaranteed
          ),
        }
      : null,

    guaranteed: summarizeGuaranteed(
      cat.guaranteed
    ),
  };
}

/**
 * Backward-compatible display API used by the existing gacha table.
 * Keep this function's result shape stable for main.js.
 */
export function calculateTracks({
  seed,
  eventKey,
  gameData,
  count = 100,
  lastRollId = null,
}) {
  if (
    !Number.isInteger(Number(seed)) ||
    Number(seed) < 0 ||
    Number(seed) > 0xFFFFFFFF
  ) {
    throw new Error(
      "Seed must be an unsigned 32-bit integer."
    );
  }

  if (
    !Number.isInteger(count) ||
    count < 1
  ) {
    throw new Error(
      "Count must be a positive integer."
    );
  }

  let lastRoll = null;

  if (
    lastRollId !== null &&
    lastRollId !== undefined
  ) {
    const previousInfo =
      gameData.cats?.[String(lastRollId)];

    if (!previousInfo) {
      throw new Error(
        `Last-roll cat not found: ${lastRollId}`
      );
    }

    lastRoll = {
      id: Number(lastRollId),
      rarity: previousInfo.rarity,
    };
  }

  const result = simulateTracks(
    gameData,
    eventKey,
    Number(seed),
    count,
    { lastRoll }
  );

  return {
    event: result.eventName
      ? gameData.events[eventKey]
      : null,

    guaranteedRolls: result.guaranteedRolls,

    rows: result.rows.map(([a, b]) => ({
      positionA: `${a.sequence}A`,

      positionB: `${b.sequence}B`,

      A: summarize(a),

      B: summarize(b),
    })),
  };
}
