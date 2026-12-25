import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addDays, dailyGrid, dailyShare, dailyStreak, dayOf, nextDayStart } from './daily.js';

describe('the Daily Challenge calendar (#110)', () => {
  it('works in UTC days', () => {
    assert.equal(dayOf(new Date('2031-03-01T23:59:59.999Z')), '2031-03-01');
    assert.equal(dayOf(new Date('2031-03-02T00:00:00.000Z')), '2031-03-02');
    assert.equal(addDays('2031-03-01', -1), '2031-02-28');
    assert.equal(addDays('2032-02-28', 1), '2032-02-29');
    assert.equal(addDays('2031-12-31', 1), '2032-01-01');
    assert.equal(nextDayStart(new Date('2031-03-01T10:00:00.000Z')).toISOString(), '2031-03-02T00:00:00.000Z');
  });

  it('counts the current streak up to today, or yesterday while today is open, and the best one', () => {
    assert.deepEqual(dailyStreak([], '2031-03-10'), { current: 0, best: 0 });
    assert.deepEqual(dailyStreak(['2031-03-08', '2031-03-09', '2031-03-10'], '2031-03-10'), { current: 3, best: 3 });
    // Today not played yet: the streak is still alive.
    assert.deepEqual(dailyStreak(['2031-03-08', '2031-03-09'], '2031-03-10'), { current: 2, best: 2 });
    // A missed day ends it, and the best stays.
    assert.deepEqual(dailyStreak(['2031-03-01', '2031-03-02', '2031-03-03', '2031-03-05'], '2031-03-07'), { current: 0, best: 3 });
    assert.deepEqual(dailyStreak(['2031-03-01', '2031-03-02', '2031-03-03', '2031-03-09', '2031-03-10'], '2031-03-10'), { current: 2, best: 3 });
    // Across a month and a year, in any order, duplicates ignored.
    assert.deepEqual(dailyStreak(['2032-01-01', '2031-12-31', '2031-12-30', '2031-12-31'], '2032-01-01'), { current: 3, best: 3 });
  });

  it('shares a spoiler-free grid, the score, and a member\'s streak', () => {
    assert.equal(dailyGrid(['correct', 'wrong', 'left_out', 'correct']), '🟩🟥⬛🟩');
    const base = {
      template: '{{product}} Daily Challenge {{day}}: {{score}}/{{total}} {{grid}}',
      streakTemplate: 'Streak: {{count}}',
      product: 'AGT Galactic Trivia',
      day: '2031-03-10',
      outcomes: ['correct', 'wrong', 'left_out', 'correct'] as const,
      number: (value: number) => String(value),
      origin: 'https://trivia.example.org',
    };
    const visitor = dailyShare({ ...base, streak: null });
    assert.equal(visitor.text, 'AGT Galactic Trivia Daily Challenge 2031-03-10: 2/3 🟩🟥⬛🟩');
    assert.equal(visitor.url, 'https://trivia.example.org/?page=daily');
    assert.equal(visitor.combined, `${visitor.text} ${visitor.url}`);
    assert.equal(dailyShare({ ...base, streak: 4, number: (value) => String(value).replace(/\d/g, (digit) => '٠١٢٣٤٥٦٧٨٩'[Number(digit)]) }).text,
      'AGT Galactic Trivia Daily Challenge 2031-03-10: ٢/٣ 🟩🟥⬛🟩 Streak: ٤');
    assert.equal(dailyShare({ ...base, streak: 0 }).text, visitor.text, 'no streak, no streak text');
  });
});
