import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { editDistance, matchesAccepted, matchingAnswer, normalizeTypedAnswer, typoAllowance } from './answerMatching.js';

/** The matching rules for typed answers (#102). */

describe('normalizing a typed answer (#102)', () => {
  it('ignores case, accents, compatibility forms and extra spaces', () => {
    assert.equal(normalizeTypedAnswer('  Écho   Spàce Station '), 'echo space station');
    assert.equal(normalizeTypedAnswer('ﬁre'), 'fire');
    assert.equal(normalizeTypedAnswer('ＡＴＬＡＳ'), 'atlas');
  });

  it('drops apostrophes of every style and turns other punctuation into spaces', () => {
    for (const text of ["Vy'keen", 'Vy’keen', 'Vyʼkeen', 'Vy`keen', 'Vykeen']) assert.equal(normalizeTypedAnswer(text), 'vykeen');
    assert.equal(normalizeTypedAnswer('Space-station!'), 'space station');
    assert.equal(normalizeTypedAnswer('"Atlas"?'), 'atlas');
  });

  it('drops a leading "the", "a" or "an", but never the whole answer', () => {
    assert.equal(normalizeTypedAnswer('The Atlas'), 'atlas');
    assert.equal(normalizeTypedAnswer('an Anomaly'), 'anomaly');
    assert.equal(normalizeTypedAnswer('A Gek'), 'gek');
    assert.equal(normalizeTypedAnswer('A'), 'a');
    assert.equal(normalizeTypedAnswer('Theta'), 'theta');
    assert.equal(normalizeTypedAnswer('Space the final frontier'), 'space the final frontier');
  });

  it('writes numbers as digits, from words or with thousands separators', () => {
    assert.equal(normalizeTypedAnswer('twenty-one'), '21');
    assert.equal(normalizeTypedAnswer('Twenty one'), '21');
    assert.equal(normalizeTypedAnswer('one hundred and five ships'), '105 ships');
    assert.equal(normalizeTypedAnswer('two thousand three hundred'), '2300');
    assert.equal(normalizeTypedAnswer('a hundred'), '100');
    assert.equal(normalizeTypedAnswer('three hundred thousand'), '300000');
    assert.equal(normalizeTypedAnswer('1,000'), '1000');
    assert.equal(normalizeTypedAnswer('1 000 000'), '1000000');
    assert.equal(normalizeTypedAnswer('9.8'), '9.8');
    assert.equal(normalizeTypedAnswer('zero'), '0');
    // Two separate numbers stay two numbers.
    assert.equal(normalizeTypedAnswer('one one'), '1 1');
    assert.equal(normalizeTypedAnswer('twenty twenty'), '20 20');
    assert.equal(normalizeTypedAnswer('rock and roll'), 'rock and roll');
  });

  it('is empty without letters or digits', () => {
    assert.equal(normalizeTypedAnswer(' ?! '), '');
    assert.equal(normalizeTypedAnswer(''), '');
  });
});

describe('typos (#102)', () => {
  it('measures edits, a swap of neighbours counting once', () => {
    assert.equal(editDistance('atlas', 'atlas'), 0);
    assert.equal(editDistance('korvax', 'korvex'), 1);
    assert.equal(editDistance('korvax', 'kovrax'), 1);
    assert.equal(editDistance('korvax', 'korvaxx'), 1);
    assert.equal(editDistance('korvax', 'orvax'), 1);
    assert.equal(editDistance('korvax', 'kxrvxx'), 2);
    assert.equal(editDistance('korvax', 'xxxvxx'), 4);
    assert.equal(editDistance('korvax', 'xxxvxx', 1), 2);
  });

  it('allows one typo from 6 letters and two from 10, never with a number', () => {
    assert.equal(typoAllowance('gek', 'geek'), 0);
    assert.equal(typoAllowance('vykeen', 'vykeen'), 1);
    assert.equal(typoAllowance('space anomaly', 'space anomaly'), 2);
    assert.equal(typoAllowance('route 66 station', 'route 66 station'), 0);
    assert.equal(typoAllowance('korvax prime', 'korvax prime 2'), 0);
  });

  it('counts an answer with the typos its length allows, and no more', () => {
    assert.equal(matchesAccepted('Geek', 'Gek'), false);
    assert.equal(matchesAccepted('Gekk', 'Gek'), false);
    assert.equal(matchesAccepted('Korvex', 'Korvax'), true);
    assert.equal(matchesAccepted('Kovrax', 'Korvax'), true);
    assert.equal(matchesAccepted('Kervex', 'Korvax'), false);
    assert.equal(matchesAccepted('Spcae Anomlay', 'Space Anomaly'), true);
    assert.equal(matchesAccepted('Spcae Anmolay x', 'Space Anomaly'), false);
    assert.equal(matchesAccepted('Spaec anomly', 'The Space Anomaly'), true);
  });

  it('never counts a near number', () => {
    assert.equal(matchesAccepted('1001', '1000'), false);
    assert.equal(matchesAccepted('Route 67', 'Route 66'), false);
    assert.equal(matchesAccepted('one thousand', '1000'), true);
    assert.equal(matchesAccepted('1,000', 'one thousand'), true);
  });
});

describe('matching an answer (#102)', () => {
  it('finds the first accepted answer that counts', () => {
    assert.equal(matchingAnswer("vy'keen", ['Gek', 'Vy’keen']), 'Vy’keen');
    assert.equal(matchingAnswer('the atlas', ['Atlas', 'The Atlas']), 'Atlas');
    assert.equal(matchingAnswer('Korvax', ['Gek', 'Vy’keen']), null);
  });

  it('never counts an empty answer', () => {
    assert.equal(matchingAnswer('', ['Atlas']), null);
    assert.equal(matchingAnswer('?!', ['Atlas']), null);
    assert.equal(matchesAccepted('Atlas', '?!'), false);
  });
});
