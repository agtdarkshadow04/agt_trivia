import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeTypedAnswer } from './answerMatching.js';
import { correctAnswer, gradeAnswer, isMultiAnswer, numberMatches, type GradableChoice, type GradableQuestion } from './grading.js';

/** The shared grading module (#100): every type is all or nothing. */

const choice = (id: string, text: string, isCorrect = false, pairKey: number | null = null): GradableChoice => ({ id, text, isCorrect, pairKey });
const question = (type: GradableQuestion['type'], fields: Partial<GradableQuestion> = {}): GradableQuestion => ({ type, choices: [], matches: [], numeric: null, ...fields });

const single = question('choice', { choices: [choice('a', 'Jupiter', true), choice('b', 'Mars')] });
const multi = question('choice', { choices: [choice('c', 'Jupiter', true), choice('d', 'Mars'), choice('e', 'Saturn', true)] });
const trueFalse = question('true_false', { choices: [choice('t', 'True'), choice('f', 'False', true)] });
const numeric = question('numeric', { numeric: { answer: 9.8, tolerance: 0.1 } });
const exact = question('numeric', { numeric: { answer: 3, tolerance: 0 } });
const short = question('short_answer', { choices: [choice('s1', 'Vy’keen', true), choice('s2', 'Vykeen', true)] });
const ordering = question('ordering', { choices: [choice('o1', 'First'), choice('o2', 'Second'), choice('o3', 'Third')] });
const matching = question('matching', {
  choices: [choice('l1', 'Gek', false, 0), choice('l2', 'Korvax', false, 1), choice('l3', 'Vy’keen', false, 2)],
  matches: [choice('r3', 'Warriors', false, 2), choice('r1', 'Traders', false, 0), choice('r2', 'Scientists', false, 1)],
});

describe('grading every question type (#100)', () => {
  it('grades multiple choice and True/False by the exact set of correct choices, ignoring ID case', () => {
    assert.equal(gradeAnswer(single, { choiceIds: ['a'] }), true);
    assert.equal(gradeAnswer(single, { choiceIds: ['A'] }), true);
    assert.equal(gradeAnswer(single, { choiceIds: ['b'] }), false);
    assert.equal(gradeAnswer(single, {}), false);
    assert.equal(gradeAnswer(multi, { choiceIds: ['e', 'c'] }), true);
    assert.equal(gradeAnswer(multi, { choiceIds: ['c'] }), false);
    assert.equal(gradeAnswer(multi, { choiceIds: ['c', 'd', 'e'] }), false);
    assert.equal(gradeAnswer(trueFalse, { choiceIds: ['f'] }), true);
    assert.equal(gradeAnswer(trueFalse, { choiceIds: ['t'] }), false);
  });

  it('grades a number within the tolerance, allowing for binary rounding', () => {
    assert.equal(gradeAnswer(numeric, { number: 9.8 }), true);
    assert.equal(gradeAnswer(numeric, { number: 9.9 }), true);
    assert.equal(gradeAnswer(numeric, { number: 9.7 }), true);
    assert.equal(gradeAnswer(numeric, { number: 9.91 }), false);
    assert.equal(gradeAnswer(numeric, {}), false);
    assert.equal(gradeAnswer(exact, { number: 3 }), true);
    assert.equal(gradeAnswer(exact, { number: 3.0000001 }), false);
    assert.equal(numberMatches(0.1 + 0.2, 0.3, 0), true);
    assert.equal(numberMatches(Number.NaN, 0, 1), false);
    assert.equal(numberMatches(Number.POSITIVE_INFINITY, 0, 1e12), false);
  });

  it('grades a typed answer against the accepted ones, ignoring case, accents and spaces', () => {
    assert.equal(gradeAnswer(short, { text: '  VYKEEN ' }), true);
    assert.equal(gradeAnswer(short, { text: 'vy’keen' }), true);
    assert.equal(gradeAnswer(short, { text: 'Gek' }), false);
    assert.equal(gradeAnswer(short, { text: '   ' }), false);
    assert.equal(gradeAnswer(question('fill_blank', { choices: [choice('x', 'Atlas', true)] }), { text: 'atlas' }), true);
    assert.equal(normalizeTypedAnswer('  Écho   Spàce Station '), 'echo space station');
    assert.equal(normalizeTypedAnswer('ﬁre'), 'fire');
  });

  it('grades an order only when every item is in place', () => {
    assert.equal(gradeAnswer(ordering, { order: ['o1', 'o2', 'o3'] }), true);
    assert.equal(gradeAnswer(ordering, { order: ['O1', 'O2', 'O3'] }), true);
    assert.equal(gradeAnswer(ordering, { order: ['o1', 'o3', 'o2'] }), false);
    assert.equal(gradeAnswer(ordering, { order: ['o1', 'o2'] }), false);
    assert.equal(gradeAnswer(ordering, {}), false);
  });

  it('grades matching only when every pair is right', () => {
    const right = [{ leftId: 'l1', rightId: 'r1' }, { leftId: 'l2', rightId: 'r2' }, { leftId: 'l3', rightId: 'r3' }];
    assert.equal(gradeAnswer(matching, { pairs: right }), true);
    assert.equal(gradeAnswer(matching, { pairs: [...right].reverse() }), true, 'the order of the pairs does not matter');
    assert.equal(gradeAnswer(matching, { pairs: right.slice(0, 2) }), false);
    assert.equal(gradeAnswer(matching, { pairs: [{ leftId: 'l1', rightId: 'r2' }, { leftId: 'l2', rightId: 'r1' }, right[2]] }), false);
    assert.equal(gradeAnswer(matching, {}), false);
  });

  it('reads only the field of the question\'s type', () => {
    assert.equal(gradeAnswer(single, { text: 'Jupiter' }), false);
    assert.equal(gradeAnswer(numeric, { choiceIds: ['a'] }), false);
  });
});

describe('the correct answer a check returns (#98, #100)', () => {
  const empty = { correctChoiceIds: [], correctOrder: [], correctPairs: [], correctNumber: null, tolerance: null, acceptedAnswers: [] };

  it('fills only the field of the question\'s type', () => {
    assert.deepEqual(correctAnswer(multi), { ...empty, correctChoiceIds: ['c', 'e'] });
    assert.deepEqual(correctAnswer(trueFalse), { ...empty, correctChoiceIds: ['f'] });
    assert.deepEqual(correctAnswer(numeric), { ...empty, correctNumber: 9.8, tolerance: 0.1 });
    assert.deepEqual(correctAnswer(short), { ...empty, acceptedAnswers: ['Vy’keen', 'Vykeen'] });
    assert.deepEqual(correctAnswer(ordering), { ...empty, correctOrder: ['o1', 'o2', 'o3'] });
    assert.deepEqual(correctAnswer(matching), {
      ...empty, correctPairs: [{ leftId: 'l1', rightId: 'r1' }, { leftId: 'l2', rightId: 'r2' }, { leftId: 'l3', rightId: 'r3' }],
    });
  });

  it('calls only a multiple-choice question with several correct answers multi-answer', () => {
    assert.equal(isMultiAnswer(single), false);
    assert.equal(isMultiAnswer(multi), true);
    assert.equal(isMultiAnswer(short), false, 'accepted answers are not choices');
  });
});
