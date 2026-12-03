import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { QUESTION_TYPES } from './questionTypes.js';
import { answerPoints, drawSpread, isLate, questionLimitMs, RANKED_SCORING, RANKED_TIME_FACTORS, runTimeUp, secondsLeft, streakBonuses } from './ranked.js';

/** A seeded random number generator, so draws are repeatable. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

describe('ranked scoring (#66)', () => {
  it('gives a correct answer 100 points and a speed bonus falling from 50 to 0 at the limit', () => {
    assert.equal(answerPoints(true, 0, 20_000), 150);
    assert.equal(answerPoints(true, 10_000, 20_000), 125);
    assert.equal(answerPoints(true, 20_000, 20_000), 100);
    // Within the network allowance: correct, without a bonus.
    assert.equal(answerPoints(true, 21_500, 20_000), 100);
  });

  it('gives nothing for a wrong or late answer', () => {
    assert.equal(answerPoints(false, 1000, 20_000), 0);
    assert.equal(isLate(20_000 + RANKED_SCORING.graceMs, 20_000), false);
    assert.equal(isLate(20_000 + RANKED_SCORING.graceMs + 1, 20_000), true);
    assert.equal(answerPoints(true, 22_001, 20_000), 0);
  });

  it('adds 10 per correct answer in a row after the first, at most 50, and a miss ends the streak', () => {
    assert.deepEqual(streakBonuses([true, true, true, false, true, true]), [0, 10, 20, 0, 0, 10]);
    assert.deepEqual(streakBonuses(Array(8).fill(true)), [0, 10, 20, 30, 40, 50, 50, 50]);
  });

  it('lets a left-out question neither count nor break the streak', () => {
    assert.deepEqual(streakBonuses([true, null, true]), [0, 0, 10]);
  });
});

describe('the ranked draw (#66)', () => {
  const pool = [
    ...Array.from({ length: 20 }, (_, index) => ({ id: `big-${index}`, categoryId: 'big' })),
    ...Array.from({ length: 3 }, (_, index) => ({ id: `small-${index}`, categoryId: 'small' })),
    ...Array.from({ length: 3 }, (_, index) => ({ id: `tiny-${index}`, categoryId: 'tiny' })),
  ];

  it('spreads the run across the categories, so a large one cannot fill it', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const run = drawSpread(pool, 9, seeded(seed));
      assert.equal(run.length, 9);
      assert.equal(new Set(run.map((item) => item.id)).size, 9, 'no question twice');
      for (const category of ['big', 'small', 'tiny']) assert.equal(run.filter((item) => item.categoryId === category).length, 3, `seed ${seed}, ${category}`);
    }
  });

  it('fills up from the categories that still have questions', () => {
    const run = drawSpread(pool, 12, seeded(3));
    assert.equal(run.filter((item) => item.categoryId === 'big').length, 6);
  });

  it('draws fewer than asked from a smaller pool, and nothing from an empty one', () => {
    assert.equal(drawSpread(pool.slice(0, 4), 10).length, 4);
    assert.deepEqual(drawSpread([], 10), []);
  });
});

describe('the ranked timer (#66)', () => {
  it('counts whole seconds down from when the question arrived, never below 0', () => {
    assert.equal(secondsLeft(20_000, 1000, 1000), 20);
    assert.equal(secondsLeft(20_000, 1000, 1001), 20);
    assert.equal(secondsLeft(20_000, 1000, 2000), 19);
    assert.equal(secondsLeft(20_000, 1000, 20_999), 1);
    assert.equal(secondsLeft(20_000, 1000, 21_000), 0);
    assert.equal(secondsLeft(20_000, 1000, 99_000), 0);
    // A question shown again after 12.5 seconds has 8 left.
    assert.equal(secondsLeft(7_500, 0, 0), 8);
  });
});

describe('when an abandoned run\'s time has run out (#99)', () => {
  const startedAt = '2031-01-01T00:00:00.000Z';
  const start = Date.parse(startedAt);
  const step = 20_000 + RANKED_SCORING.graceMs;
  const limits = [20_000, 20_000, 20_000, 20_000, 20_000];

  it('gives every question its limit and the allowance from the start before any is shown', () => {
    assert.equal(runTimeUp(startedAt, null, limits), start + 5 * step);
  });

  it('counts from the last question shown, that question included', () => {
    const servedAt = '2031-01-01T00:05:00.000Z';
    assert.equal(runTimeUp(startedAt, { servedAt, limitMs: 20_000 }, limits.slice(1)), Date.parse(servedAt) + 5 * step);
    assert.equal(runTimeUp(startedAt, { servedAt, limitMs: 20_000 }, []), Date.parse(servedAt) + step);
  });

  it('gives each question its own limit, and none to a question that will be left out (#105)', () => {
    const servedAt = '2031-01-01T00:05:00.000Z';
    assert.equal(runTimeUp(startedAt, { servedAt, limitMs: 40_000 }, [30_000, null]), Date.parse(servedAt) + 70_000 + 2 * RANKED_SCORING.graceMs);
  });
});

describe('time limits per question type (#105)', () => {
  it('gives typed and arranged answers longer than choosing', () => {
    assert.equal(questionLimitMs('choice', 20), 20_000);
    assert.equal(questionLimitMs('true_false', 20), 20_000);
    assert.equal(questionLimitMs('numeric', 20), 30_000);
    for (const type of ['short_answer', 'fill_blank', 'ordering', 'matching'] as const) assert.equal(questionLimitMs(type, 20), 40_000);
    assert.equal(questionLimitMs('numeric', 7), 10_500);
    for (const type of QUESTION_TYPES) assert.ok(RANKED_TIME_FACTORS[type] >= 1, type);
  });

  it('works the speed bonus out against the question\'s own limit', () => {
    // Half of a 40-second limit earns half the bonus, as half of a 20-second one does.
    assert.equal(answerPoints(true, 20_000, questionLimitMs('ordering', 20)), answerPoints(true, 10_000, questionLimitMs('choice', 20)));
    assert.equal(isLate(41_000, questionLimitMs('matching', 20)), false);
    assert.equal(isLate(41_000, questionLimitMs('choice', 20)), true);
  });
});
