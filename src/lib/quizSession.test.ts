import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AnswerCheck, PublicQuestion } from './api.js';
import { isCorrectSelection } from './quiz.js';
import { answerOf, choiceState, choose, currentQuestion, isChoiceType, itemPlacement, lastAnswer, matchInPairs, matchItem, moveInList, moveItem, pairPlacement, pairsAnswer, isFinished, isInProgress, isMultiAnswer, lockAnswer, nextQuestion, quizResult, reviewAnswers, shortcutIndex, shortcutKeys, startSession, typeAnswer, typedAnswer, type QuizSession } from './quizSession.js';

const single: PublicQuestion = {
  id: 'q1', type: 'choice', prompt: 'Largest planet?', image: null, authorCredit: null, matches: [], unit: '',
  choices: [{ id: 'a', text: 'Jupiter' }, { id: 'b', text: 'Mars' }], multiAnswer: false,
};
const multi: PublicQuestion = {
  id: 'q2', type: 'choice', prompt: 'Gas giants?', image: null, authorCredit: 'Traveller', matches: [], unit: '',
  choices: [{ id: 'c', text: 'Jupiter' }, { id: 'd', text: 'Mars' }, { id: 'e', text: 'Saturn' }], multiAnswer: true,
};

/** The answer keys only the server knows (#98). */
const keys: Record<string, string[]> = { q1: ['a'], q2: ['c', 'e'] };

/** The fields of the other question types' answer keys, empty (#100). */
const keyOnly = { correctOrder: [], correctPairs: [], correctNumber: null, tolerance: null, acceptedAnswers: [] };
/** A check's fields besides the answer key: no explanation (#106). */
const noKey = { ...keyOnly, explanation: '', sourceUrl: '' };

/** What `POST /api/quiz/check` answers for the current selection. */
function checkOf(session: QuizSession): AnswerCheck {
  const question = currentQuestion(session)!;
  return { ...noKey, questionId: question.id, correct: isCorrectSelection(session.selected, keys[question.id]), correctChoiceIds: keys[question.id] };
}

/** Locks the current answer with the server's check of it. */
/** Locks the current answer with the server's check of it; nothing without an answer, as the player UI does. */
function lock(session: QuizSession) {
  const answer = answerOf(session, '.');
  return currentQuestion(session) && answer ? lockAnswer(session, answer, checkOf(session)) : session;
}
/** The review fields of a choice question (#101). */
const choiceReview = { type: 'choice', number: null, correctNumber: null, unit: '', text: null, accepted: [], order: [], correctOrder: [], pairs: [], correctPairs: [], explanation: '', sourceUrl: '', image: null };
const outcome = (session: QuizSession) => lastAnswer(session)?.outcome;

describe('answer shortcuts (#68)', () => {
  it('maps A–F, in either case, and 1–6 to the answers in marker order', () => {
    assert.equal(shortcutIndex('a', 4), 0);
    assert.equal(shortcutIndex('B', 4), 1);
    assert.equal(shortcutIndex('1', 4), 0);
    assert.equal(shortcutIndex('4', 4), 3);
    assert.equal(shortcutIndex('f', 6), 5);
    assert.equal(shortcutIndex('6', 6), 5);
  });

  it('ignores other keys and answers the question does not have', () => {
    for (const key of ['e', '5', 'g', '7', '0', 'Enter', ' ', 'ArrowDown', 'Tab', 'é']) assert.equal(shortcutIndex(key, 4), null, key);
    assert.equal(shortcutIndex('c', 2), null);
    assert.equal(shortcutIndex('3', 2), null);
  });

  it('names each answer\'s letter and digit for aria-keyshortcuts', () => {
    assert.equal(shortcutKeys(0), 'A 1');
    assert.equal(shortcutKeys(3), 'D 4');
  });
});

describe('a quiz session (#16)', () => {
  it('is in progress from the first locked answer until the results (#67)', () => {
    let session = startSession([single, multi]);
    assert.equal(isInProgress(session), false);
    session = choose(session, 'a');
    assert.equal(isInProgress(session), false, 'a choice alone is not an answer yet');
    session = lock(session);
    assert.equal(isInProgress(session), true);
    session = nextQuestion(session);
    assert.equal(isInProgress(session), true);
    session = nextQuestion(lock(choose(session, 'c')));
    assert.equal(isFinished(session), true);
    assert.equal(isInProgress(session), false, 'nothing is lost on the results screen');
  });

  it('tells single- from multi-answer questions', () => {
    assert.equal(isMultiAnswer(single), false);
    assert.equal(isMultiAnswer(multi), true);
  });

  it('keeps one choice for a single-answer question and toggles them for a multi-answer one', () => {
    let session = startSession([single, multi]);
    session = choose(session, 'a');
    session = choose(session, 'b');
    assert.deepEqual(session.selected, ['b']);
    session = choose(session, 'unknown');
    assert.deepEqual(session.selected, ['b']);
    session = nextQuestion(lock(session));
    session = choose(choose(choose(session, 'c'), 'd'), 'e');
    assert.deepEqual(session.selected, ['c', 'd', 'e']);
    session = choose(session, 'd', false);
    assert.deepEqual(session.selected, ['c', 'e']);
  });

  it('locks only with a choice, grades it, and freezes the choices', () => {
    let session = startSession([single]);
    assert.equal(lock(session), session);
    assert.equal(choiceState(session, 'a'), null);
    session = lock(choose(session, 'a'));
    assert.equal(session.locked, true);
    assert.equal(outcome(session), 'correct');
    assert.equal(session.score, 1);
    assert.equal(choose(session, 'b'), session);
    assert.equal(lock(session), session);
    assert.equal(choiceState(session, 'a'), 'correct-chosen');
    assert.equal(choiceState(session, 'b'), 'other');
  });

  it('needs every correct answer of a multi-answer question and nothing else', () => {
    const partial = lock(choose(startSession([multi]), 'c'));
    assert.equal(outcome(partial), 'wrong');
    assert.equal(partial.score, 0);
    assert.equal(choiceState(partial, 'c'), 'correct-chosen');
    assert.equal(choiceState(partial, 'e'), 'correct-missed');
    const extra = lock(choose(choose(choose(startSession([multi]), 'c'), 'e'), 'd'));
    assert.equal(outcome(extra), 'wrong');
    assert.equal(choiceState(extra, 'd'), 'wrong-chosen');
    assert.equal(outcome(lock(choose(choose(startSession([multi]), 'e'), 'c'))), 'correct');
  });

  it('moves on only after locking, then finishes with the score, percentage and rank', () => {
    let session = startSession([single, multi]);
    assert.equal(nextQuestion(session), session);
    session = nextQuestion(lock(choose(session, 'a')));
    assert.equal(currentQuestion(session), multi);
    assert.deepEqual(session.selected, []);
    session = nextQuestion(lock(choose(session, 'd')));
    assert.equal(isFinished(session), true);
    assert.equal(currentQuestion(session), null);
    assert.deepEqual(quizResult(session), { score: 1, total: 2, percent: 50, rank: 'seasonedTraveller' });
  });

  it('ranks a perfect score and an empty quiz', () => {
    const perfect = nextQuestion(lock(choose(startSession([single]), 'a')));
    assert.deepEqual(quizResult(perfect), { score: 1, total: 1, percent: 100, rank: 'atlasArchivist' });
    assert.deepEqual(quizResult(startSession([])), { score: 0, total: 0, percent: 0, rank: 'pathfinder' });
  });

  it('never rounds a near-perfect score up to a perfect one (#42)', () => {
    const played = { ...startSession(Array.from({ length: 200 }, () => single)), index: 200, score: 199 };
    assert.deepEqual(quizResult(played), { score: 199, total: 200, percent: 99, rank: 'galacticCartographer' });
  });
});

describe('the answers a member result sends (#21)', () => {
  it('records each locked answer in order, and nothing before locking', () => {
    let session = choose(startSession([single, multi]), 'b');
    assert.deepEqual(session.answers, []);
    session = nextQuestion(lock(session));
    session = lock(choose(choose(session, 'e'), 'c'));
    assert.deepEqual(session.answers, [
      { questionId: 'q1', answer: { choiceIds: ['b'] }, outcome: 'wrong', key: { ...keyOnly, correctChoiceIds: ['a'] }, explanation: '', sourceUrl: '' },
      { questionId: 'q2', answer: { choiceIds: ['e', 'c'] }, outcome: 'correct', key: { ...keyOnly, correctChoiceIds: ['c', 'e'] }, explanation: '', sourceUrl: '' },
    ]);
  });
});

describe('the end-of-quiz review (#44)', () => {
  it('lists every locked answer in the order played, with the chosen and the correct answers', () => {
    let session = startSession([multi, single]);
    session = nextQuestion(lock(choose(choose(session, 'e'), 'c')));
    session = nextQuestion(lock(choose(session, 'b')));
    assert.deepEqual(reviewAnswers(session), [
      { ...choiceReview, questionId: 'q2', prompt: 'Gas giants?', chosen: ['Jupiter', 'Saturn'], correct: ['Jupiter', 'Saturn'], outcome: 'correct' },
      { ...choiceReview, questionId: 'q1', prompt: 'Largest planet?', chosen: ['Mars'], correct: ['Jupiter'], outcome: 'wrong' },
    ]);
  });

  it('marks a partly right multi-answer question wrong, and lists nothing before an answer is locked', () => {
    const fresh = startSession([multi]);
    assert.deepEqual(reviewAnswers(choose(fresh, 'c')), []);
    const [item] = reviewAnswers(lock(choose(fresh, 'c')));
    assert.deepEqual(item, { ...choiceReview, questionId: 'q2', prompt: 'Gas giants?', chosen: ['Jupiter'], correct: ['Jupiter', 'Saturn'], outcome: 'wrong' });
  });

  it('keeps the question\'s image for the review (#108)', () => {
    const image = { imageId: '33333333-3333-4333-8333-333333333333', alt: 'A ringed planet' };
    const [item] = reviewAnswers(lock(choose(startSession([{ ...single, image }]), 'a')));
    assert.deepEqual(item.image, image);
  });
});

describe('answers checked on the server (#98)', () => {
  it('has no answer to lock without a choice, and locks nothing with the check of another question', () => {
    const session = startSession([single, multi]);
    const check: AnswerCheck = { ...noKey, questionId: 'q1', correct: true, correctChoiceIds: ['a'] };
    assert.equal(answerOf(session, '.'), null);
    const chosen = choose(session, 'a');
    assert.deepEqual(answerOf(chosen, '.'), { choiceIds: ['a'] });
    assert.equal(lockAnswer(chosen, { choiceIds: ['a'] }, { ...check, questionId: 'q2' }), chosen);
    const locked = lockAnswer(chosen, { choiceIds: ['a'] }, check);
    assert.equal(locked.locked, true);
    assert.deepEqual(locked.answers[0], { questionId: 'q1', answer: { choiceIds: ['a'] }, outcome: 'correct', key: { ...keyOnly, correctChoiceIds: ['a'] }, explanation: '', sourceUrl: '' });
  });

  it('shows the answer key of the check only once the answer is locked', () => {
    const chosen = choose(startSession([single]), 'b');
    assert.equal(choiceState(chosen, 'a'), null);
    const locked = lockAnswer(chosen, { choiceIds: ['b'] }, { ...noKey, questionId: 'q1', correct: false, correctChoiceIds: ['a'] });
    assert.equal(choiceState(locked, 'a'), 'correct-missed');
    assert.equal(choiceState(locked, 'b'), 'wrong-chosen');
  });

  it('counts a question withdrawn meanwhile neither right nor in the total, and still sends its answer', () => {
    let session = nextQuestion(lockAnswer(choose(startSession([single, multi]), 'a'), { choiceIds: ['a'] }, 'withdrawn'));
    session = nextQuestion(lock(choose(choose(session, 'c'), 'e')));
    assert.deepEqual(session.answers.map((answer) => [answer.questionId, answer.outcome]), [['q1', 'withdrawn'], ['q2', 'correct']]);
    assert.deepEqual(quizResult(session), { score: 1, total: 1, percent: 100, rank: 'atlasArchivist' });
    assert.deepEqual(reviewAnswers(session)[0], { ...choiceReview, questionId: 'q1', prompt: 'Largest planet?', chosen: ['Jupiter'], correct: [], outcome: 'withdrawn' });
  });

  it('marks no answer of a withdrawn question correct or wrong', () => {
    const session = lockAnswer(choose(startSession([single]), 'a'), { choiceIds: ['a'] }, 'withdrawn');
    assert.equal(outcome(session), 'withdrawn');
    assert.equal(choiceState(session, 'a'), null);
    assert.equal(session.score, 0);
  });
});

describe('True/False and Numeric questions (#101)', () => {
  const trueFalse: PublicQuestion = {
    id: 'tf', type: 'true_false', prompt: 'Atlas is a star?', image: null, authorCredit: null, matches: [], unit: '',
    choices: [{ id: 't', text: 'True' }, { id: 'f', text: 'False' }], multiAnswer: false,
  };
  const numeric: PublicQuestion = { id: 'num', type: 'numeric', prompt: 'Gravity?', image: null, authorCredit: null, matches: [], unit: 'm/s²', choices: [], multiAnswer: false };

  it('answers True/False by choosing one, like a single-answer question', () => {
    let session = choose(choose(startSession([trueFalse]), 't'), 'f');
    assert.deepEqual(answerOf(session, '.'), { choiceIds: ['f'] });
    assert.equal(typeAnswer(session, '1'), session, 'nothing to type');
    session = lockAnswer(session, { choiceIds: ['f'] }, { ...noKey, questionId: 'tf', correct: true, correctChoiceIds: ['f'] });
    assert.equal(choiceState(session, 'f'), 'correct-chosen');
    assert.equal(reviewAnswers(session)[0].type, 'true_false');
  });

  it('takes a typed number in the reader\'s notation, and nothing else', () => {
    let session = startSession([numeric]);
    assert.equal(choose(session, 'x'), session, 'nothing to choose');
    assert.equal(answerOf(session, ','), null);
    session = typeAnswer(session, '9,75');
    assert.deepEqual(answerOf(session, ','), { number: 9.75 });
    assert.equal(answerOf(typeAnswer(session, 'nine'), ','), null);
    assert.equal(answerOf(typeAnswer(session, '9,7,5'), ','), null);
  });

  it('keeps the number given and the correct one with its range for the review, and clears the field for the next question', () => {
    let session = typeAnswer(startSession([numeric, single]), '10');
    session = lockAnswer(session, { number: 10 }, { ...noKey, questionId: 'num', correct: false, correctChoiceIds: [], correctNumber: 9.8, tolerance: 0.1 });
    assert.equal(typeAnswer(session, '11').typed, '10', 'a locked answer stays');
    assert.equal(outcome(session), 'wrong');
    assert.deepEqual(reviewAnswers(session)[0], {
      questionId: 'num', type: 'numeric', prompt: 'Gravity?', chosen: [], correct: [], number: 10, correctNumber: { answer: 9.8, tolerance: 0.1 }, unit: 'm/s²', text: null, accepted: [], order: [], correctOrder: [], pairs: [], correctPairs: [], outcome: 'wrong', explanation: '', sourceUrl: '', image: null,
    });
    assert.equal(nextQuestion(session).typed, '');
  });
});

describe('Short answer and Fill in the blank questions (#102)', () => {
  const short: PublicQuestion = { id: 'sa', type: 'short_answer', prompt: 'Which station?', image: null, authorCredit: null, matches: [], unit: '', choices: [], multiAnswer: false };
  const blank: PublicQuestion = { id: 'fb', type: 'fill_blank', prompt: 'The ___ guides.', image: null, authorCredit: null, matches: [], unit: '', choices: [], multiAnswer: false };

  it('takes a typed text, trimmed, and nothing while it is empty', () => {
    for (const question of [short, blank]) {
      let session = startSession([question]);
      assert.equal(answerOf(session, '.'), null);
      assert.equal(answerOf(typeAnswer(session, '   '), '.'), null);
      session = typeAnswer(session, '  The Atlas ');
      assert.deepEqual(answerOf(session, '.'), { text: 'The Atlas' });
    }
    assert.deepEqual(typedAnswer('fill_blank', 'Atlas', '.'), { text: 'Atlas' });
    assert.equal(typedAnswer('choice', 'Atlas', '.'), null);
  });

  it('keeps the text given and the accepted answers for the review', () => {
    let session = typeAnswer(startSession([blank]), 'Atlantis');
    session = lockAnswer(session, { text: 'Atlantis' }, { ...noKey, questionId: 'fb', correct: false, correctChoiceIds: [], acceptedAnswers: ['Atlas', 'The Atlas'] });
    assert.deepEqual(reviewAnswers(session)[0], {
      questionId: 'fb', type: 'fill_blank', prompt: 'The ___ guides.', chosen: [], correct: [], number: null, correctNumber: null, unit: '',
      text: 'Atlantis', accepted: ['Atlas', 'The Atlas'], order: [], correctOrder: [], pairs: [], correctPairs: [], outcome: 'wrong', explanation: '', sourceUrl: '', image: null,
    });
  });
});

describe('Ordering questions (#103)', () => {
  const ordering: PublicQuestion = {
    id: 'ord', type: 'ordering', prompt: 'Oldest first?', image: null, authorCredit: null, matches: [], unit: '', multiAnswer: false,
    choices: [{ id: 'c', text: 'Third' }, { id: 'a', text: 'First' }, { id: 'b', text: 'Second' }],
  };
  const key = { ...noKey, questionId: 'ord', correctChoiceIds: [], correctOrder: ['a', 'b', 'c'] };

  it('moves an item within a list, leaving the list as it was for a move out of range', () => {
    assert.deepEqual(moveInList(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
    assert.deepEqual(moveInList(['a', 'b', 'c'], 2, 1), ['a', 'c', 'b']);
    assert.deepEqual(moveInList(['a', 'b', 'c'], 0, -1), ['a', 'b', 'c']);
    assert.deepEqual(moveInList(['a', 'b', 'c'], 3, 0), ['a', 'b', 'c']);
  });

  it('starts with the items as drawn, which is always an answer, and moves them until locked', () => {
    let session = startSession([ordering, ordering]);
    assert.deepEqual(session.order, ['c', 'a', 'b']);
    assert.deepEqual(answerOf(session, '.'), { order: ['c', 'a', 'b'] });
    session = moveItem(session, 'c', 2);
    assert.deepEqual(answerOf(session, '.'), { order: ['a', 'b', 'c'] });
    assert.deepEqual(moveItem(session, 'zz', 0).order, ['a', 'b', 'c'], 'an unknown item changes nothing');
    session = lockAnswer(session, { order: ['a', 'b', 'c'] }, { ...key, correct: true });
    assert.deepEqual(moveItem(session, 'a', 2).order, ['a', 'b', 'c'], 'a locked answer stays');
    assert.equal(outcome(session), 'correct');
    assert.deepEqual(nextQuestion(session).order, ['c', 'a', 'b'], 'the next question starts as drawn');
  });

  it('says which items are in the right place once locked, and where the others belong', () => {
    let session = moveItem(startSession([ordering]), 'a', 0);
    assert.equal(itemPlacement(session, 'a'), null, 'nothing before the answer is locked');
    session = lockAnswer(session, { order: ['a', 'c', 'b'] }, { ...key, correct: false });
    assert.deepEqual(itemPlacement(session, 'a'), { right: true, position: 0 });
    assert.deepEqual(itemPlacement(session, 'c'), { right: false, position: 2 });
    assert.deepEqual(itemPlacement(session, 'b'), { right: false, position: 1 });
    assert.equal(outcome(session), 'wrong');
    assert.deepEqual(reviewAnswers(session)[0], {
      questionId: 'ord', type: 'ordering', prompt: 'Oldest first?', chosen: [], correct: [], number: null, correctNumber: null, unit: '',
      text: null, accepted: [], order: ['First', 'Third', 'Second'], correctOrder: ['First', 'Second', 'Third'], pairs: [], correctPairs: [], outcome: 'wrong', explanation: '', sourceUrl: '', image: null,
    });
  });

  it('keeps choice shortcuts to choice questions', () => {
    assert.equal(isChoiceType('ordering'), false);
  });
});

describe('Matching questions (#104)', () => {
  const matching: PublicQuestion = {
    id: 'mat', type: 'matching', prompt: 'Which race?', image: null, authorCredit: null, unit: '', multiAnswer: false,
    choices: [{ id: 'l1', text: 'Gek' }, { id: 'l2', text: 'Korvax' }, { id: 'l3', text: 'Vy’keen' }],
    matches: [{ id: 'r3', text: 'Warriors' }, { id: 'r1', text: 'Traders' }, { id: 'r2', text: 'Scholars' }],
  };
  const correctPairs = [{ leftId: 'l1', rightId: 'r1' }, { leftId: 'l2', rightId: 'r2' }, { leftId: 'l3', rightId: 'r3' }];
  const key = { ...noKey, questionId: 'mat', correctChoiceIds: [], correctPairs };

  it('uses each right-hand item once: matching it elsewhere takes it from the other item', () => {
    let pairs = matchInPairs({}, 'l1', 'r1');
    assert.deepEqual(pairs, { l1: 'r1' });
    pairs = matchInPairs(pairs, 'l2', 'r1');
    assert.deepEqual(pairs, { l2: 'r1' });
    pairs = matchInPairs(pairs, 'l2', 'r2');
    assert.deepEqual(pairs, { l2: 'r2' });
    assert.deepEqual(matchInPairs(pairs, 'l2', ''), {}, 'an empty choice unmatches');
  });

  it('is an answer only once every item is matched', () => {
    assert.equal(pairsAnswer(matching, { l1: 'r1', l2: 'r2' }), null);
    assert.deepEqual(pairsAnswer(matching, { l3: 'r3', l1: 'r1', l2: 'r2' }), { pairs: correctPairs });
    let session = startSession([matching, matching]);
    assert.equal(answerOf(session, '.'), null);
    session = matchItem(matchItem(matchItem(session, 'l1', 'r2'), 'l2', 'r1'), 'l3', 'r3');
    assert.deepEqual(answerOf(session, '.'), { pairs: [{ leftId: 'l1', rightId: 'r2' }, { leftId: 'l2', rightId: 'r1' }, { leftId: 'l3', rightId: 'r3' }] });
    assert.deepEqual(matchItem(session, 'zz', 'r1').pairs, session.pairs, 'an unknown item changes nothing');
    assert.deepEqual(matchItem(session, 'l1', 'zz').pairs, session.pairs, 'an unknown match changes nothing');
    session = lockAnswer(session, answerOf(session, '.')!, { ...key, correct: false });
    assert.deepEqual(matchItem(session, 'l1', 'r1').pairs, session.pairs, 'a locked answer stays');
    assert.deepEqual(nextQuestion(session).pairs, {}, 'the next question starts unmatched');
  });

  it('says which items were matched right once locked, and their right matches', () => {
    let session = matchItem(matchItem(matchItem(startSession([matching]), 'l1', 'r2'), 'l2', 'r1'), 'l3', 'r3');
    assert.equal(pairPlacement(session, 'l1'), null, 'nothing before the answer is locked');
    session = lockAnswer(session, answerOf(session, '.')!, { ...key, correct: false });
    assert.deepEqual(pairPlacement(session, 'l1'), { right: false, matchId: 'r1' });
    assert.deepEqual(pairPlacement(session, 'l3'), { right: true, matchId: 'r3' });
    assert.equal(outcome(session), 'wrong');
    assert.deepEqual(reviewAnswers(session)[0], {
      questionId: 'mat', type: 'matching', prompt: 'Which race?', chosen: [], correct: [], number: null, correctNumber: null, unit: '',
      text: null, accepted: [], order: [], correctOrder: [],
      pairs: [{ left: 'Gek', right: 'Scholars' }, { left: 'Korvax', right: 'Traders' }, { left: 'Vy’keen', right: 'Warriors' }],
      correctPairs: [{ left: 'Gek', right: 'Traders' }, { left: 'Korvax', right: 'Scholars' }, { left: 'Vy’keen', right: 'Warriors' }],
      outcome: 'wrong', explanation: '', sourceUrl: '', image: null,
    });
  });
});

describe('explanations (#106)', () => {
  it('keeps the check\'s explanation and source link with the answer and its review, and none for a withdrawn question', () => {
    let session = choose(startSession([single, multi]), 'a');
    session = lockAnswer(session, { choiceIds: ['a'] }, { ...noKey, questionId: 'q1', correct: true, correctChoiceIds: ['a'], explanation: 'Jupiter is **the largest**.', sourceUrl: 'https://example.org/jupiter' });
    assert.equal(lastAnswer(session)?.explanation, 'Jupiter is **the largest**.');
    assert.equal(lastAnswer(session)?.sourceUrl, 'https://example.org/jupiter');
    assert.equal('explanation' in (lastAnswer(session)?.key ?? {}), false, 'the answer key holds only the answer');
    session = nextQuestion(session);
    session = lockAnswer(choose(session, 'c'), { choiceIds: ['c'] }, 'withdrawn');
    const [first, second] = reviewAnswers(session);
    assert.deepEqual([first.explanation, first.sourceUrl], ['Jupiter is **the largest**.', 'https://example.org/jupiter']);
    assert.deepEqual([second.explanation, second.sourceUrl], ['', '']);
  });
});
