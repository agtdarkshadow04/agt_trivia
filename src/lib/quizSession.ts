import type { AnswerCheck, PublicQuestion, QuestionImage } from './api.js';
import { parseNumberInput } from './numberInput.js';
import type { CorrectAnswer, PlayerAnswer, QuestionType } from './questionTypes.js';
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
  /** What the player answered, in the field of the question's type (#100). */
  answer: PlayerAnswer;
  outcome: AnswerOutcome;
  /** The correct answer from the check; null for a withdrawn question. */
  key: CorrectAnswer | null;
  /** #106: the check's "Did you know?" Markdown and its source link; empty for none or a withdrawn question. */
  explanation: string;
  sourceUrl: string;
}

export interface QuizSession {
  questions: readonly PublicQuestion[];
  index: number;
  /** The chosen choice IDs of the current question. */
  selected: readonly string[];
  /** What the player typed for a Numeric (#101), Short answer or Fill in the blank question (#102), as typed. */
  typed: string;
  /** An Ordering question's item IDs in the player's order (#103), starting as drawn. */
  order: readonly string[];
  /** A Matching question's chosen right-hand item for each left-hand one (#104), by left-hand item ID. */
  pairs: Readonly<Record<string, string>>;
  /** The answer is locked and its feedback shown. */
  locked: boolean;
  score: number;
  /** The locked answers so far, in order; a member's result sends their question and choice IDs (#21). */
  answers: readonly LockedAnswer[];
}

/** The order an Ordering question starts in: its items as drawn, which is never the right order (#103). */
function startOrder(question: PublicQuestion | undefined): string[] {
  return question?.type === 'ordering' ? question.choices.map((choice) => choice.id) : [];
}

export function startSession(questions: readonly PublicQuestion[]): QuizSession {
  return { questions, index: 0, selected: [], typed: '', order: startOrder(questions[0]), pairs: {}, locked: false, score: 0, answers: [] };
}

/** `list` with the entry at `from` moved to `to`; the same list when either is out of range. */
export function moveInList<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return [...list];
  const next = [...list];
  const [entry] = next.splice(from, 1);
  next.splice(to, 0, entry);
  return next;
}

/**
 * `pairs` with `leftId` matched to `rightId` (#104), or unmatched for an empty
 * `rightId`. A right-hand item is used once: another item it was matched to
 * loses it.
 */
export function matchInPairs(pairs: Readonly<Record<string, string>>, leftId: string, rightId: string): Record<string, string> {
  const next = Object.fromEntries(Object.entries(pairs).filter(([left, right]) => left !== leftId && right !== rightId));
  if (rightId) next[leftId] = rightId;
  return next;
}

/** A Matching answer once every left-hand item has its match (#104), or null while one has none. */
export function pairsAnswer(question: Pick<PublicQuestion, 'choices'>, pairs: Readonly<Record<string, string>>): PlayerAnswer | null {
  if (!question.choices.length || question.choices.some((choice) => !pairs[choice.id])) return null;
  return { pairs: question.choices.map((choice) => ({ leftId: choice.id, rightId: pairs[choice.id] })) };
}

/** Matches a Matching question's left-hand item to a right-hand one, or unmatches it (#104); nothing changes once locked. */
export function matchItem(session: QuizSession, leftId: string, rightId: string): QuizSession {
  const question = currentQuestion(session);
  if (!question || session.locked || question.type !== 'matching') return session;
  if (!question.choices.some((choice) => choice.id === leftId)) return session;
  if (rightId && !question.matches.some((match) => match.id === rightId)) return session;
  return { ...session, pairs: matchInPairs(session.pairs, leftId, rightId) };
}

/**
 * Moves an Ordering question's item to position `to` (0-based), by the Move
 * up and Move down buttons or a drag (#103). Nothing changes once the answer
 * is locked, or for an item or position the question does not have.
 */
export function moveItem(session: QuizSession, itemId: string, to: number): QuizSession {
  const question = currentQuestion(session);
  if (!question || session.locked || question.type !== 'ordering') return session;
  const from = session.order.indexOf(itemId);
  if (from < 0 || to < 0 || to >= session.order.length || from === to) return session;
  return { ...session, order: moveInList(session.order, from, to) };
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

/** Whether a question is answered by choosing (multiple choice, True/False) rather than typing (#101). */
export function isChoiceType(type: QuestionType) {
  return type === 'choice' || type === 'true_false';
}

/** Keeps what the player types for a typed question; nothing changes once the answer is locked. */
export function typeAnswer(session: QuizSession, text: string): QuizSession {
  const question = currentQuestion(session);
  if (!question || session.locked || isChoiceType(question.type)) return session;
  return { ...session, typed: text };
}

/**
 * A typed answer as the server takes it: a Numeric question's number read in
 * the reader's notation (`decimal`, I18N-5), or a Short answer or Fill in the
 * blank text (#102); null while there is nothing to send.
 */
export function typedAnswer(type: QuestionType, typed: string, decimal: string): PlayerAnswer | null {
  if (type === 'numeric') {
    const value = parseNumberInput(typed, decimal);
    return value === null ? null : { number: value };
  }
  if (type === 'short_answer' || type === 'fill_blank') return typed.trim() ? { text: typed.trim() } : null;
  return null;
}

/**
 * The current answer as the server takes it (#100), or null while there is
 * none to lock: no choice made, or no number typed (`decimal` is the reader's
 * decimal separator, I18N-5).
 */
export function answerOf(session: QuizSession, decimal: string): PlayerAnswer | null {
  const question = currentQuestion(session);
  if (!question) return null;
  if (isChoiceType(question.type)) return session.selected.length ? { choiceIds: [...session.selected] } : null;
  if (question.type === 'ordering') return { order: [...session.order] };
  if (question.type === 'matching') return pairsAnswer(question, session.pairs);
  return typedAnswer(question.type, session.typed, decimal);
}

/**
 * Locks `answer` with the server's check of it (#98), or as `withdrawn` when
 * the server no longer has the question. Nothing happens with a check of
 * another question.
 */
export function lockAnswer(session: QuizSession, answer: PlayerAnswer, check: AnswerCheck | 'withdrawn'): QuizSession {
  const question = currentQuestion(session);
  if (!question || session.locked) return session;
  if (check !== 'withdrawn' && check.questionId !== question.id) return session;
  const outcome: AnswerOutcome = check === 'withdrawn' ? 'withdrawn' : check.correct ? 'correct' : 'wrong';
  let key: CorrectAnswer | null = null;
  let explanation = '';
  let sourceUrl = '';
  if (check !== 'withdrawn') {
    const { questionId: _id, correct: _correct, explanation: text, sourceUrl: link, ...rest } = check;
    key = rest;
    explanation = text;
    sourceUrl = link;
  }
  return {
    ...session,
    locked: true,
    score: session.score + (outcome === 'correct' ? 1 : 0),
    answers: [...session.answers, { questionId: question.id, answer, outcome, key, explanation, sourceUrl }],
  };
}

/** Moves on after the feedback: the next question, or the results after the last one. */
export function nextQuestion(session: QuizSession): QuizSession {
  if (!session.locked) return session;
  return { ...session, index: session.index + 1, selected: [], typed: '', order: startOrder(session.questions[session.index + 1]), pairs: {}, locked: false };
}

/** How a choice is shown once the answer is locked; null before. */
export type ChoiceState = 'correct-chosen' | 'correct-missed' | 'wrong-chosen' | 'other';

export function choiceState(session: QuizSession, choiceId: string): ChoiceState | null {
  const answer = lastAnswer(session);
  // A withdrawn question has no answer key to show.
  if (!answer || !answer.key) return null;
  const correct = answer.key.correctChoiceIds.includes(choiceId);
  const chosen = session.selected.includes(choiceId);
  if (correct) return chosen ? 'correct-chosen' : 'correct-missed';
  return chosen ? 'wrong-chosen' : 'other';
}

/**
 * Where an Ordering item stands once the answer is locked (#103): whether it
 * is in its right place, and that place (0-based); null before, or for a
 * withdrawn question.
 */
export function itemPlacement(session: QuizSession, itemId: string): { right: boolean; position: number } | null {
  const answer = lastAnswer(session);
  if (!answer || !answer.key) return null;
  const position = answer.key.correctOrder.indexOf(itemId);
  if (position < 0) return null;
  return { right: session.order[position] === itemId, position };
}

/**
 * Whether a Matching item was matched right once the answer is locked (#104),
 * with its right match's ID; null before, or for a withdrawn question.
 */
export function pairPlacement(session: QuizSession, leftId: string): { right: boolean; matchId: string } | null {
  const answer = lastAnswer(session);
  if (!answer || !answer.key) return null;
  const pair = answer.key.correctPairs.find((candidate) => candidate.leftId === leftId);
  if (!pair) return null;
  return { right: session.pairs[leftId] === pair.rightId, matchId: pair.rightId };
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
  type: QuestionType;
  prompt: string;
  /** The chosen and the correct answers' texts, in the order they were shown (multiple choice and True/False). */
  chosen: string[];
  correct: string[];
  /** Numeric (#101): the number given, the correct one with its tolerance, and the unit. */
  number: number | null;
  correctNumber: { answer: number; tolerance: number } | null;
  unit: string;
  /** Short answer and Fill in the blank (#102): the text given, and the answers that count. */
  text: string | null;
  accepted: string[];
  /** Ordering (#103): the items' texts in the order given, and in the right order. */
  order: string[];
  correctOrder: string[];
  /** Matching (#104): the pairs' texts as given, and the right ones, in the order of the left-hand items. */
  pairs: { left: string; right: string }[];
  correctPairs: { left: string; right: string }[];
  outcome: AnswerOutcome;
  /** #106: the "Did you know?" Markdown and its source link; empty for none. */
  explanation: string;
  sourceUrl: string;
  /** #108: the question's image, or null. */
  image: QuestionImage | null;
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
    const inOrder = (ids: readonly string[]) => ids.flatMap((id) => question.choices.find((choice) => choice.id === id)?.text ?? []);
    const key = answer.key;
    const pairTexts = (pairs: readonly { leftId: string; rightId: string }[]) => question.choices.flatMap((choice) => {
      const pair = pairs.find((candidate) => candidate.leftId === choice.id);
      const right = pair && question.matches.find((match) => match.id === pair.rightId);
      return right ? [{ left: choice.text, right: right.text }] : [];
    });
    return [{
      questionId: question.id,
      type: question.type,
      prompt: question.prompt,
      image: question.image,
      chosen: texts(answer.answer.choiceIds ?? []),
      correct: texts(key?.correctChoiceIds ?? []),
      number: answer.answer.number ?? null,
      correctNumber: key && key.correctNumber !== null ? { answer: key.correctNumber, tolerance: key.tolerance ?? 0 } : null,
      unit: question.unit,
      text: answer.answer.text ?? null,
      accepted: key?.acceptedAnswers ?? [],
      order: inOrder(answer.answer.order ?? []),
      correctOrder: inOrder(key?.correctOrder ?? []),
      pairs: pairTexts(answer.answer.pairs ?? []),
      correctPairs: pairTexts(key?.correctPairs ?? []),
      outcome: answer.outcome,
      explanation: answer.explanation,
      sourceUrl: answer.sourceUrl,
    }];
  });
}
