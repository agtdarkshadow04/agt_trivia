import type { AnswerCheck, PublicQuestion } from './api.js';
import { rankFor, scorePercent, type Rank } from './quiz.js';

/**
 * One quiz being played (#16), without a DOM (FE-8): the questions, the
 * current one, the chosen answers, whether they are locked, and the score.
 * Each function returns a new state; components only render it. Every answer
 * is checked on the server when it is locked (#98): the quiz carries no
 * answer key, and the check's result is kept with the answer.
 */

/** How a locked answer turned out; `withdrawn` when its question was unapproved, moved or deleted meanwhile. */
export type AnswerOutcome = 'correct' | 'wrong' | 'withdrawn';

export interface LockedAnswer {
  questionId: string;
  choiceIds: readonly string[];
  outcome: AnswerOutcome;
  /** From the check; empty for a withdrawn question. */
  correctChoiceIds: readonly string[];
}

export interface QuizSession {
  questions: readonly PublicQuestion[];
  index: number;
  /** The chosen choice IDs of the current question. */
  selected: readonly string[];
  /** The answer is locked and its feedback shown. */
  locked: boolean;
  score: number;
  /** The locked answers so far, in order; a member's result sends their question and choice IDs (#21). */
  answers: readonly LockedAnswer[];
}

export function startSession(questions: readonly PublicQuestion[]): QuizSession {
  return { questions, index: 0, selected: [], locked: false, score: 0, answers: [] };
}

/** More than one correct choice: players pick every correct answer (checkboxes). */
export function isMultiAnswer(question: PublicQuestion) {
  return question.multiAnswer;
}

/** The current question's locked answer, once there is one. */
export function lastAnswer(session: QuizSession): LockedAnswer | null {
  const question = currentQuestion(session);
  if (!question || !session.locked) return null;
  const answer = session.answers[session.answers.length - 1];
  return answer?.questionId === question.id ? answer : null;
}

export function currentQuestion(session: QuizSession): PublicQuestion | null {
  return session.questions[session.index] ?? null;
}

export function isFinished(session: QuizSession) {
  return session.index >= session.questions.length;
}

/** How many answers have a keyboard shortcut: A–F and 1–6 (#68). */
export const SHORTCUT_COUNT = 6;

/**
 * The answer a key picks (#68): A–F (either case) or 1–6, in the order of the
 * answers' letter markers, whatever the UI language; null for any other key or
 * an answer the question does not have.
 */
export function shortcutIndex(key: string, choiceCount: number): number | null {
  if (key.length !== 1) return null;
  const letter = key.toUpperCase().charCodeAt(0) - 65;
  const digit = key.charCodeAt(0) - 49;
  const index = letter >= 0 && letter < SHORTCUT_COUNT ? letter : digit >= 0 && digit < SHORTCUT_COUNT ? digit : -1;
  return index >= 0 && index < choiceCount ? index : null;
}

/** The `aria-keyshortcuts` value of the answer at `index`: its letter and its digit. */
export function shortcutKeys(index: number) {
  return `${String.fromCharCode(65 + index)} ${index + 1}`;
}

/** At least one answer is locked and the results are not shown yet: leaving now loses the quiz (#67). */
export function isInProgress(session: QuizSession) {
  return session.answers.length > 0 && !isFinished(session);
}

/**
 * Chooses or, for a multi-answer question, toggles a choice. Nothing changes
 * once the answer is locked, or for a choice the question does not have.
 */
export function choose(session: QuizSession, choiceId: string, checked = true): QuizSession {
  const question = currentQuestion(session);
  if (!question || session.locked || !question.choices.some((choice) => choice.id === choiceId)) return session;
  if (!isMultiAnswer(question)) return { ...session, selected: checked ? [choiceId] : [] };
  const others = session.selected.filter((id) => id !== choiceId);
  return { ...session, selected: checked ? [...others, choiceId] : others };
}

/**
 * Locks the chosen answers with the server's check of them (#98), or as
 * `withdrawn` when the server no longer has the question. Nothing happens
 * without a choice, or with a check of another question.
 */
export function lockAnswer(session: QuizSession, check: AnswerCheck | 'withdrawn'): QuizSession {
  const question = currentQuestion(session);
  if (!question || session.locked || !session.selected.length) return session;
  if (check !== 'withdrawn' && check.questionId !== question.id) return session;
  const outcome: AnswerOutcome = check === 'withdrawn' ? 'withdrawn' : check.correct ? 'correct' : 'wrong';
  return {
    ...session,
    locked: true,
    score: session.score + (outcome === 'correct' ? 1 : 0),
    answers: [...session.answers, {
      questionId: question.id,
      choiceIds: [...session.selected],
      outcome,
      correctChoiceIds: check === 'withdrawn' ? [] : [...check.correctChoiceIds],
    }],
  };
}

/** Moves on after the feedback: the next question, or the results after the last one. */
export function nextQuestion(session: QuizSession): QuizSession {
  if (!session.locked) return session;
  return { ...session, index: session.index + 1, selected: [], locked: false };
}

/** How a choice is shown once the answer is locked; null before. */
export type ChoiceState = 'correct-chosen' | 'correct-missed' | 'wrong-chosen' | 'other';

export function choiceState(session: QuizSession, choiceId: string): ChoiceState | null {
  const answer = lastAnswer(session);
  // A withdrawn question has no answer key to show.
  if (!answer || answer.outcome === 'withdrawn') return null;
  const correct = answer.correctChoiceIds.includes(choiceId);
  const chosen = session.selected.includes(choiceId);
  if (correct) return chosen ? 'correct-chosen' : 'correct-missed';
  return chosen ? 'wrong-chosen' : 'other';
}

export interface QuizResult {
  score: number;
  /** The questions played, less those withdrawn meanwhile: they do not count, as in a member's saved result (#21). */
  total: number;
  /** 0 to 100, rounded; 100 only for a perfect score and 0 only for none right (#42). */
  percent: number;
  rank: Rank;
}

export function quizResult(session: QuizSession): QuizResult {
  const total = session.questions.length - session.answers.filter((answer) => answer.outcome === 'withdrawn').length;
  return { score: session.score, total, percent: scorePercent(session.score, total), rank: rankFor(session.score, total) };
}

/** One played question as the end-of-quiz review shows it (#44). */
export interface ReviewItem {
  questionId: string;
  prompt: string;
  /** The chosen and the correct answers' texts, in the order they were shown. */
  chosen: string[];
  correct: string[];
  outcome: AnswerOutcome;
}

/**
 * Every locked answer with its question, in the order played (#44): what the
 * player chose, the correct answers, and whether it was right. Built from the
 * session's checked answers, so anonymous play can review too.
 */
export function reviewAnswers(session: QuizSession): ReviewItem[] {
  return session.answers.flatMap((answer) => {
    const question = session.questions.find((candidate) => candidate.id === answer.questionId);
    if (!question) return [];
    const texts = (ids: readonly string[]) => question.choices.filter((choice) => ids.includes(choice.id)).map((choice) => choice.text);
    return [{
      questionId: question.id,
      prompt: question.prompt,
      chosen: texts(answer.choiceIds),
      correct: texts(answer.correctChoiceIds),
      outcome: answer.outcome,
    }];
  });
}
