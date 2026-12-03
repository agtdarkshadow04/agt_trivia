import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AnswerCheck, PublicQuestion } from './api.js';
import { isCorrectSelection } from './quiz.js';
import { choiceState, choose, currentQuestion, lastAnswer, isFinished, isInProgress, isMultiAnswer, lockAnswer, nextQuestion, quizResult, reviewAnswers, shortcutIndex, shortcutKeys, startSession, type QuizSession } from './quizSession.js';

const single: PublicQuestion = {
  id: 'q1', type: 'choice', prompt: 'Largest planet?', authorCredit: null, matches: [], unit: '',
  choices: [{ id: 'a', text: 'Jupiter' }, { id: 'b', text: 'Mars' }], multiAnswer: false,
};
const multi: PublicQuestion = {
  id: 'q2', type: 'choice', prompt: 'Gas giants?', authorCredit: 'Traveller', matches: [], unit: '',
  choices: [{ id: 'c', text: 'Jupiter' }, { id: 'd', text: 'Mars' }, { id: 'e', text: 'Saturn' }], multiAnswer: true,
};

/** The answer keys only the server knows (#98). */
const keys: Record<string, string[]> = { q1: ['a'], q2: ['c', 'e'] };

/** The fields of the other question types' answer keys, empty (#100). */
const noKey = { correctOrder: [], correctPairs: [], correctNumber: null, tolerance: null, acceptedAnswers: [] };

/** What `POST /api/quiz/check` answers for the current selection. */
function checkOf(session: QuizSession): AnswerCheck {
  const question = currentQuestion(session)!;
  return { ...noKey, questionId: question.id, correct: isCorrectSelection(session.selected, keys[question.id]), correctChoiceIds: keys[question.id] };
}

/** Locks the current answer with the server's check of it. */
const lock = (session: QuizSession) => (currentQuestion(session) ? lockAnswer(session, checkOf(session)) : session);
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
      { questionId: 'q1', choiceIds: ['b'], outcome: 'wrong', correctChoiceIds: ['a'] },
      { questionId: 'q2', choiceIds: ['e', 'c'], outcome: 'correct', correctChoiceIds: ['c', 'e'] },
    ]);
  });
});

describe('the end-of-quiz review (#44)', () => {
  it('lists every locked answer in the order played, with the chosen and the correct answers', () => {
    let session = startSession([multi, single]);
    session = nextQuestion(lock(choose(choose(session, 'e'), 'c')));
    session = nextQuestion(lock(choose(session, 'b')));
    assert.deepEqual(reviewAnswers(session), [
      { questionId: 'q2', prompt: 'Gas giants?', chosen: ['Jupiter', 'Saturn'], correct: ['Jupiter', 'Saturn'], outcome: 'correct' },
      { questionId: 'q1', prompt: 'Largest planet?', chosen: ['Mars'], correct: ['Jupiter'], outcome: 'wrong' },
    ]);
  });

  it('marks a partly right multi-answer question wrong, and lists nothing before an answer is locked', () => {
    const fresh = startSession([multi]);
    assert.deepEqual(reviewAnswers(choose(fresh, 'c')), []);
    const [item] = reviewAnswers(lock(choose(fresh, 'c')));
    assert.deepEqual(item, { questionId: 'q2', prompt: 'Gas giants?', chosen: ['Jupiter'], correct: ['Jupiter', 'Saturn'], outcome: 'wrong' });
  });
});

describe('answers checked on the server (#98)', () => {
  it('locks nothing without a choice, or with the check of another question', () => {
    const session = startSession([single, multi]);
    const check: AnswerCheck = { ...noKey, questionId: 'q1', correct: true, correctChoiceIds: ['a'] };
    assert.equal(lockAnswer(session, check), session);
    const chosen = choose(session, 'a');
    assert.equal(lockAnswer(chosen, { ...check, questionId: 'q2' }), chosen);
    assert.equal(lockAnswer(chosen, check).locked, true);
  });

  it('shows the answer key of the check only once the answer is locked', () => {
    const chosen = choose(startSession([single]), 'b');
    assert.equal(choiceState(chosen, 'a'), null);
    const locked = lockAnswer(chosen, { ...noKey, questionId: 'q1', correct: false, correctChoiceIds: ['a'] });
    assert.equal(choiceState(locked, 'a'), 'correct-missed');
    assert.equal(choiceState(locked, 'b'), 'wrong-chosen');
  });

  it('counts a question withdrawn meanwhile neither right nor in the total, and still sends its answer', () => {
    let session = nextQuestion(lockAnswer(choose(startSession([single, multi]), 'a'), 'withdrawn'));
    session = nextQuestion(lock(choose(choose(session, 'c'), 'e')));
    assert.deepEqual(session.answers.map((answer) => [answer.questionId, answer.outcome]), [['q1', 'withdrawn'], ['q2', 'correct']]);
    assert.deepEqual(quizResult(session), { score: 1, total: 1, percent: 100, rank: 'atlasArchivist' });
    assert.deepEqual(reviewAnswers(session)[0], { questionId: 'q1', prompt: 'Largest planet?', chosen: ['Jupiter'], correct: [], outcome: 'withdrawn' });
  });

  it('marks no answer of a withdrawn question correct or wrong', () => {
    const session = lockAnswer(choose(startSession([single]), 'a'), 'withdrawn');
    assert.equal(outcome(session), 'withdrawn');
    assert.equal(choiceState(session, 'a'), null);
    assert.equal(session.score, 0);
  });
});
