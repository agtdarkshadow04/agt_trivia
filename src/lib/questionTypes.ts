/**
 * Question types (#100), shared by the server and the browser (FE-8). Every
 * question has a type; multiple choice (`choice`) is the only one before
 * 3.0.0. Each type keeps its own content: answer choices, a true-or-false
 * statement, a number, accepted answers, items in order or pairs to match.
 *
 * `AVAILABLE_QUESTION_TYPES` lists the types members may write. A type joins
 * it in the release that brings its form, play screen and review (#101–#104);
 * until then the server refuses it, so no player ever meets a question the UI
 * cannot show.
 */

export const QUESTION_TYPES = ['choice', 'true_false', 'numeric', 'short_answer', 'fill_blank', 'ordering', 'matching'] as const;
export type QuestionType = typeof QUESTION_TYPES[number];

/** The types members may write now. */
export const AVAILABLE_QUESTION_TYPES: readonly QuestionType[] = ['choice', 'true_false', 'numeric', 'short_answer', 'fill_blank', 'ordering', 'matching'];

export function isQuestionType(value: unknown): value is QuestionType {
  return typeof value === 'string' && (QUESTION_TYPES as readonly string[]).includes(value);
}

/** A Numeric question's answer (#101): `answer` ± `tolerance`, with an optional unit shown next to the field. */
export interface NumericAnswer {
  answer: number;
  tolerance: number;
  /** Empty for none. */
  unit: string;
}

/** One pair of a Matching question (#104), as its author writes it. */
export interface MatchingPair {
  left: string;
  right: string;
}

/**
 * The type-specific content of a question as its author writes it. Only the
 * fields of its type are set; the others are empty (or null).
 */
export interface QuestionContentFields {
  type: QuestionType;
  /** `choice`: 2 to 4 answers, one or more correct. */
  choices: { text: string; isCorrect: boolean }[];
  /** `true_false`: whether the statement is true. */
  isTrue: boolean | null;
  /** `numeric`. */
  numeric: NumericAnswer | null;
  /** `short_answer` and `fill_blank`: the answers that count. */
  acceptedAnswers: string[];
  /** `ordering`: 3 to 6 items in the right order. */
  items: string[];
  /** `matching`: 3 to 6 pairs. */
  pairs: MatchingPair[];
}

/**
 * A player's answer to one question, whatever its type (#100). Only the field
 * of the question's type counts; a missing one is a wrong answer.
 */
export interface PlayerAnswer {
  /** `choice` and `true_false`: the chosen choice IDs. */
  choiceIds?: readonly string[];
  /** `numeric`. */
  number?: number;
  /** `short_answer` and `fill_blank`. */
  text?: string;
  /** `ordering`: every item ID, in the player's order. */
  order?: readonly string[];
  /** `matching`: a right-hand item for each left-hand one. */
  pairs?: readonly { leftId: string; rightId: string }[];
}

/** The correct answer of a question, as a check returns it once the player has answered (#98, #100). Fields of other types are empty. */
export interface CorrectAnswer {
  correctChoiceIds: string[];
  /** `ordering`: the item IDs in the right order. */
  correctOrder: string[];
  /** `matching`: each left-hand item ID with its right-hand item ID. */
  correctPairs: { leftId: string; rightId: string }[];
  /** `numeric`: the answer and the tolerance around it. */
  correctNumber: number | null;
  tolerance: number | null;
  /** `short_answer` and `fill_blank`: the answers that count. */
  acceptedAnswers: string[];
}
