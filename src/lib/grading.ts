import { isCorrectSelection } from './quiz.js';
import type { CorrectAnswer, PlayerAnswer, QuestionType } from './questionTypes.js';

/**
 * The one grading module (#100), shared by the practice check (#98), saved
 * results (#21), ranked runs (#66) and the authoring preview. Every type is
 * all or nothing: an answer is right or wrong.
 */

/** A stored choice, item or accepted answer; `pairKey` joins a Matching question's two sides. */
export interface GradableChoice {
  id: string;
  text: string;
  isCorrect: boolean;
  pairKey: number | null;
}

/** What grading needs of a stored question: the `questions` row's type and numbers, and its choices. */
export interface GradableQuestion {
  type: QuestionType;
  /** Answer choices, accepted answers, items in the right order, or a Matching question's left-hand items. */
  choices: readonly GradableChoice[];
  /** A Matching question's right-hand items; empty otherwise. */
  matches: readonly GradableChoice[];
  numeric: { answer: number; tolerance: number } | null;
}

/**
 * A typed answer as it is compared (#102 adds its matching rules): Unicode
 * compatibility forms folded, accents and case ignored, spaces collapsed.
 */
export function normalizeTypedAnswer(text: string) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Whether `value` is within `tolerance` of `answer`, allowing for binary rounding (0.1 + 0.2). */
export function numberMatches(value: number, answer: number, tolerance: number) {
  if (!Number.isFinite(value)) return false;
  const slack = Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(answer)) * 4;
  return Math.abs(value - answer) <= tolerance + slack;
}

const lower = (ids: readonly string[] | undefined) => (ids ?? []).map((id) => id.toLowerCase());

/** Each left-hand item ID with the ID of the right-hand item that shares its pair key. */
function rightPairs(question: GradableQuestion) {
  return question.choices.map((left) => ({
    leftId: left.id,
    rightId: question.matches.find((right) => right.pairKey === left.pairKey)?.id ?? '',
  }));
}

/** Whether `answer` is right for `question`. */
export function gradeAnswer(question: GradableQuestion, answer: PlayerAnswer): boolean {
  switch (question.type) {
    case 'choice':
    case 'true_false':
      return isCorrectSelection(lower(answer.choiceIds), question.choices.filter((choice) => choice.isCorrect).map((choice) => choice.id));
    case 'numeric':
      return question.numeric !== null && typeof answer.number === 'number' && numberMatches(answer.number, question.numeric.answer, question.numeric.tolerance);
    case 'short_answer':
    case 'fill_blank': {
      const given = normalizeTypedAnswer(answer.text ?? '');
      return given !== '' && question.choices.some((accepted) => normalizeTypedAnswer(accepted.text) === given);
    }
    case 'ordering': {
      const order = lower(answer.order);
      return order.length === question.choices.length && question.choices.every((item, index) => order[index] === item.id);
    }
    case 'matching': {
      const given = new Map((answer.pairs ?? []).map((pair) => [pair.leftId.toLowerCase(), pair.rightId.toLowerCase()]));
      return given.size === question.choices.length && rightPairs(question).every((pair) => given.get(pair.leftId) === pair.rightId);
    }
  }
}

/** The correct answer of `question`, for a check's feedback (#98). */
export function correctAnswer(question: GradableQuestion): CorrectAnswer {
  const answer: CorrectAnswer = { correctChoiceIds: [], correctOrder: [], correctPairs: [], correctNumber: null, tolerance: null, acceptedAnswers: [] };
  switch (question.type) {
    case 'choice':
    case 'true_false':
      return { ...answer, correctChoiceIds: question.choices.filter((choice) => choice.isCorrect).map((choice) => choice.id) };
    case 'numeric':
      return { ...answer, correctNumber: question.numeric?.answer ?? null, tolerance: question.numeric?.tolerance ?? null };
    case 'short_answer':
    case 'fill_blank':
      return { ...answer, acceptedAnswers: question.choices.map((accepted) => accepted.text) };
    case 'ordering':
      return { ...answer, correctOrder: question.choices.map((item) => item.id) };
    case 'matching':
      return { ...answer, correctPairs: rightPairs(question) };
  }
}

/** Whether more than one choice is correct: players pick every correct one (checkboxes). */
export function isMultiAnswer(question: Pick<GradableQuestion, 'type' | 'choices'>) {
  return question.type === 'choice' && question.choices.filter((choice) => choice.isCorrect).length > 1;
}
