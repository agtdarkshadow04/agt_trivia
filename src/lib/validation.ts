import { normalizeTypedAnswer } from './answerMatching.js';
import { fieldError, type FieldError } from './errors.js';
import type { GradableQuestion } from './grading.js';
import { AVAILABLE_QUESTION_TYPES, type MatchingPair, type NumericAnswer, type PlayerAnswer, type QuestionContentFields, type QuestionType } from './questionTypes.js';

/**
 * Semantic validation shared by the server and the browser (REPO-3, FE-6):
 * the rules a schema cannot express. The server checks types first with the
 * route's TypeBox schema, then runs these; forms run the same functions, so
 * both report the same field codes. Never duplicate a rule elsewhere.
 */

/** The allowed quiz lengths (CFG-6: `quiz.shortLength`, `quiz.longLength`). */
export const quizLengthLimits = {
  short: { min: 1, max: 100 },
  long: { min: 2, max: 500 },
} as const;

/** CFG-6: the allowed `ranked.*` values (#66). */
export const rankedLimits = {
  questionsPerRun: { min: 3, max: 50 },
  secondsPerQuestion: { min: 5, max: 120 },
  ratingRuns: { min: 1, max: 50 },
  cooldownDays: { min: 0, max: 365 },
  boardSize: { min: 3, max: 100 },
  /** #111: the places a finished season's Hall of Fame keeps. */
  hallOfFameSize: { min: 1, max: 20 },
} as const;

/** CFG-6: the Daily Challenge's limits (`daily.*`, #110). */
export const dailyLimits = {
  questionCount: { min: 3, max: 20 },
} as const;

/** CFG-6: the allowed backup upload limits (`backup.*`). */
export const backupLimits = {
  maxZipBytes: { min: 1024, max: 2 * 1024 * 1024 * 1024 },
  maxUncompressedBytes: { min: 1024, max: 8 * 1024 * 1024 * 1024 },
  maxEntries: { min: 1, max: 100_000 },
} as const;

/**
 * Uploaded images (SEC-9, #107): PNG, JPEG, WebP and GIF only, never SVG, at
 * most `uploads.maxImageBytes`, which is itself capped at 10 MB.
 */
export const imageLimits = {
  maxImageBytes: { min: 1024, max: 10 * 1024 * 1024 },
  /** Alt text of an image, required wherever one is shown (A11Y). */
  alt: { max: 300 },
} as const;

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type ImageType = typeof IMAGE_TYPES[number];

/** The alt text of an image: required, at most 300 characters after trimming. */
export function imageAltError(alt: string): FieldError | null {
  return textError('alt', alt, imageLimits.alt.max, 'The alt text');
}

/** Bytes as megabytes (MiB), to one decimal place. */
export function megabytes(bytes: number) {
  return Math.round(bytes / 104_857.6) / 10;
}

/** A chosen file before it is uploaded (FE-6); the server checks its contents again. */
export function imageFileError(file: { size: number; type: string }, maxBytes: number): FieldError | null {
  if (file.size === 0) return fieldError('image', 'required', 'Choose an image.');
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return fieldError('image', 'not_allowed', 'Choose a PNG, JPEG, WebP or GIF image.');
  if (file.size > maxBytes) return fieldError('image', 'too_large', `The image may be at most ${megabytes(maxBytes)} MB.`, { max: megabytes(maxBytes) });
  return null;
}

/** A long quiz must have more questions than a short one; null when the pair is fine. */
export function quizLengthsError(shortLength: number, longLength: number): FieldError | null {
  if (longLength > shortLength) return null;
  return fieldError('quiz.longLength', 'out_of_range', `quiz.longLength must be greater than quiz.shortLength (${shortLength}).`, { min: shortLength + 1 });
}

/** AUTH-3: the Admin username (after trimming) and every password, counted in Unicode code points. */
export const credentialLimits = {
  username: { max: 64 },
  password: { min: 12, max: 1024 },
} as const;

function codePoints(value: string) {
  return [...value].length;
}

/** The length the text limits count, in Unicode code points, for counters in the forms. */
export const codePointCount = codePoints;

/** The Admin username as stored: trimmed, otherwise exactly as entered (AUTH-3). */
export function adminUsernameError(username: string): FieldError | null {
  const trimmed = username.trim();
  if (!trimmed) return fieldError('username', 'required', 'The username is required.');
  if (codePoints(trimmed) > credentialLimits.username.max) {
    return fieldError('username', 'too_long', `The username must be at most ${credentialLimits.username.max} characters.`, { max: credentialLimits.username.max });
  }
  return null;
}

/** A new password: 12 to 1024 characters (AUTH-3). `field` names the form field. */
export function newPasswordError(password: string, field = 'password'): FieldError | null {
  const length = codePoints(password);
  if (!length) return fieldError(field, 'required', 'The password is required.');
  if (length < credentialLimits.password.min) {
    return fieldError(field, 'too_short', `The password must be at least ${credentialLimits.password.min} characters.`, { min: credentialLimits.password.min });
  }
  if (length > credentialLimits.password.max) {
    return fieldError(field, 'too_long', `The password must be at most ${credentialLimits.password.max} characters.`, { max: credentialLimits.password.max });
  }
  return null;
}

/** The confirmation field of a new password must repeat it (`mismatch`; a form-only check). */
export function confirmationError(password: string, confirmation: string, field = 'passwordConfirmation', other = 'password'): FieldError | null {
  return password === confirmation ? null : fieldError(field, 'mismatch', 'The passwords do not match.', { other });
}

/** A field the form needs before it can be sent (sign-in, the current password). */
export function requiredError(field: string, value: string): FieldError | null {
  return value ? null : fieldError(field, 'required', `${field} is required.`);
}

/** The field errors of several checks, in order, without the passing ones. */
export function errorsOf(...checks: (FieldError | null)[]): FieldError[] {
  return checks.filter((check): check is FieldError => check !== null);
}

// --- Categories and questions (#15) ------------------------------------------------

/** The limits of a category (#15), counted in Unicode code points like every text limit. */
export const categoryLimits = {
  shortName: { max: 16 },
  name: { max: 100 },
  description: { max: 300 },
  priority: { min: 0, max: 100 },
} as const;

/** The limits of a question and its choices (#15). */
export const questionLimits = {
  prompt: { max: 300 },
  choices: { min: 2, max: 4 },
  choiceText: { max: 200 },
  /** Short answer and Fill in the blank (#102). */
  acceptedAnswers: { min: 1, max: 10 },
  /** Ordering (#103) and Matching (#104). */
  items: { min: 3, max: 6 },
  pairs: { min: 3, max: 6 },
  /** Numeric (#101): the answer and tolerance in absolute value, and the unit's length. */
  numeric: { max: 1e12 },
  unit: { max: 20 },
  authorCredit: { max: 64 },
  reviewNote: { max: 1000 },
  /** #106: the optional explanation (Markdown, SEC-12) and its source link (SEC-13). */
  explanation: { max: 1000 },
  sourceUrl: { max: 500 },
  /** Prompts longer than this get a notice, not an error (the sheet's "10–15 words" guideline, API-2). */
  promptWords: 15,
} as const;

export const questionStatuses = ['draft', 'pending', 'approved', 'rejected'] as const;
export type QuestionStatus = typeof questionStatuses[number];

export interface CategoryInput {
  shortName: string;
  name: string;
  description: string;
  priority: number;
}

export interface ChoiceInput {
  text: string;
  isCorrect: boolean;
}

/**
 * A question as written (#15, #100). `type` defaults to `choice`; only the
 * fields of its type may be set (each defaults to empty).
 */
export interface QuestionInput {
  prompt: string;
  type?: QuestionType;
  choices?: readonly ChoiceInput[];
  isTrue?: boolean | null;
  numeric?: NumericAnswer | null;
  acceptedAnswers?: readonly string[];
  items?: readonly string[];
  pairs?: readonly MatchingPair[];
  /** The "Submitted by" credit; empty or null for none. */
  authorCredit: string | null;
  reviewNote?: string;
  /** #106: Markdown shown after the answer is checked; empty or left out for none. */
  explanation?: string;
  /** #106: an `http:` or `https:` link to where the explanation comes from; empty or left out for none. */
  sourceUrl?: string;
}

/** A question as stored: every field set. */
export interface NormalizedQuestion extends QuestionContentFields {
  prompt: string;
  authorCredit: string | null;
  reviewNote: string;
  explanation: string;
  sourceUrl: string;
}

/** The Fill in the blank marker (#102): three or more underscores. */
export const BLANK_MARKER = /_{3,}/g;

/** A Fill in the blank prompt's text before and after its blank, or null when it has not exactly one (#102). */
export function splitBlank(prompt: string): { before: string; after: string } | null {
  const parts = prompt.split(/_{3,}/);
  return parts.length === 2 ? { before: parts[0], after: parts[1] } : null;
}

/** Letters, digits and `-`: the `?category=` link of a category. */
const shortNamePattern = /^[A-Za-z0-9-]+$/;

/** Text and choice comparisons ignore case (unique names, unique choices per question). */
export function sameText(first: string, second: string) {
  return first.trim().toLowerCase() === second.trim().toLowerCase();
}

/** A required text after trimming, at most `max` code points. */
function textError(field: string, value: string, max: number, label: string): FieldError | null {
  const trimmed = value.trim();
  if (!trimmed) return fieldError(field, 'required', `${label} is required.`);
  if (codePoints(trimmed) > max) return fieldError(field, 'too_long', `${label} must be at most ${max} characters.`, { max });
  return null;
}

/** An optional text after trimming: empty is fine. */
function optionalTextError(field: string, value: string, max: number, label: string): FieldError | null {
  return value.trim() ? textError(field, value, max, label) : null;
}

/** A category as stored: every text trimmed. */
export function normalizeCategory(input: CategoryInput): CategoryInput {
  return { shortName: input.shortName.trim(), name: input.name.trim(), description: input.description.trim(), priority: input.priority };
}

/** The field errors of a category (#15); uniqueness against other categories is the server's check. */
export function categoryErrors(input: CategoryInput): FieldError[] {
  const { shortName, priority } = categoryLimits;
  const trimmedShortName = input.shortName.trim();
  return errorsOf(
    textError('shortName', input.shortName, shortName.max, 'The short name')
      ?? (shortNamePattern.test(trimmedShortName) ? null : fieldError('shortName', 'invalid_format', 'The short name may contain only letters, digits and "-".')),
    textError('name', input.name, categoryLimits.name.max, 'The name'),
    textError('description', input.description, categoryLimits.description.max, 'The description'),
    Number.isInteger(input.priority) && input.priority >= priority.min && input.priority <= priority.max
      ? null
      : fieldError('priority', 'out_of_range', `The priority must be a whole number from ${priority.min} to ${priority.max}.`, { min: priority.min, max: priority.max }),
  );
}

/** A question as stored: texts trimmed, an empty credit as null, an absent review note as empty, every type field set. */
export function normalizeQuestion(input: QuestionInput): NormalizedQuestion {
  const credit = input.authorCredit?.trim() ?? '';
  const numeric = input.numeric ?? null;
  return {
    prompt: input.prompt.trim(),
    type: input.type ?? 'choice',
    choices: (input.choices ?? []).map((choice) => ({ text: choice.text.trim(), isCorrect: choice.isCorrect })),
    isTrue: input.isTrue ?? null,
    numeric: numeric && { answer: numeric.answer, tolerance: numeric.tolerance, unit: numeric.unit.trim() },
    acceptedAnswers: (input.acceptedAnswers ?? []).map((answer) => answer.trim()),
    items: (input.items ?? []).map((item) => item.trim()),
    pairs: (input.pairs ?? []).map((pair) => ({ left: pair.left.trim(), right: pair.right.trim() })),
    authorCredit: credit || null,
    reviewNote: (input.reviewNote ?? '').trim(),
    // SEC-12: Markdown is stored as written, less trailing whitespace (it renders the same); only spaces is none.
    explanation: explanationText(input.explanation),
    sourceUrl: (input.sourceUrl ?? '').trim(),
  };
}

/** #106: an explanation as stored and counted: trailing whitespace dropped, so blank lines at the end never count. */
export function explanationText(explanation: string | undefined) {
  const kept = (explanation ?? '').trimEnd();
  return kept.trim() ? kept : '';
}

/**
 * Whether `value` is an absolute `http:` or `https:` URL (SEC-13): written
 * with `http://` or `https://`, and parsing with a host. The source-link check
 * and the Markdown renderer's `urlTransform` share it, so both accept the same
 * links (`https:example.org` parses, but neither takes it).
 */
export function isWebUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    return Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}

/** #106: an explanation of at most 1000 characters, and a source link only `http:` or `https:` (SEC-13), at most 500. */
function explanationErrors(input: Pick<QuestionInput, 'explanation' | 'sourceUrl'>): (FieldError | null)[] {
  const explanation = explanationText(input.explanation);
  const sourceUrl = (input.sourceUrl ?? '').trim();
  const { max } = questionLimits.explanation;
  return [
    codePoints(explanation) > max ? fieldError('explanation', 'too_long', `The explanation must be at most ${max} characters.`, { max }) : null,
    !sourceUrl ? null
      : codePoints(sourceUrl) > questionLimits.sourceUrl.max
        ? fieldError('sourceUrl', 'too_long', `The source link must be at most ${questionLimits.sourceUrl.max} characters.`, { max: questionLimits.sourceUrl.max })
        : isWebUrl(sourceUrl) ? null : fieldError('sourceUrl', 'invalid_url', 'The source link must start with http:// or https://.'),
  ];
}

/** The number of `items` must be from `min` to `max`. */
function countError(field: string, count: number, limits: { min: number; max: number }, what: string): FieldError | null {
  if (count < limits.min) return fieldError(field, 'too_few', `A question needs at least ${limits.min} ${what}.`, { min: limits.min });
  if (count > limits.max) return fieldError(field, 'too_many', `A question has at most ${limits.max} ${what}.`, { max: limits.max });
  return null;
}

/** Each text of a list: required, at most `max`, and different from the earlier ones (ignoring case). */
function listErrors(field: string, texts: readonly string[], max: number, label: string): FieldError[] {
  return texts.flatMap((text, index) => {
    const problem = textError(`${field}.${index}`, text, max, label)
      ?? (texts.slice(0, index).some((earlier) => earlier.trim() && sameText(earlier, text))
        ? fieldError(`${field}.${index}`, 'duplicate', 'Each one must be different.')
        : null);
    return problem ? [problem] : [];
  });
}

/** A finite number of at most `max` in absolute value, and not below `min`. */
function numberError(field: string, value: unknown, max: number, min = -max): FieldError | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fieldError(field, 'required', 'A number is required.');
  return value < min || value > max ? fieldError(field, 'out_of_range', `The number must be from ${min} to ${max}.`, { min, max }) : null;
}

/** The fields of each type (#100); a field of another type must stay empty. */
const typeFields: Record<QuestionType, readonly (keyof QuestionInput)[]> = {
  choice: ['choices'],
  true_false: ['isTrue'],
  numeric: ['numeric'],
  short_answer: ['acceptedAnswers'],
  fill_blank: ['acceptedAnswers'],
  ordering: ['items'],
  matching: ['pairs'],
};
const allTypeFields = ['choices', 'isTrue', 'numeric', 'acceptedAnswers', 'items', 'pairs'] as const;

function isSet(input: QuestionInput, field: (typeof allTypeFields)[number]) {
  const value = input[field];
  return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null;
}

/** The field errors of a question's type-specific content (#100). */
function contentErrors(input: QuestionInput, type: QuestionType): FieldError[] {
  const limits = questionLimits;
  switch (type) {
    case 'choice': {
      const choices = input.choices ?? [];
      const errors = errorsOf(countError('choices', choices.length, limits.choices, 'answers'));
      errors.push(...listErrors('choices', choices.map((choice) => choice.text), limits.choiceText.max, 'The answer'));
      if (choices.length >= limits.choices.min && !choices.some((choice) => choice.isCorrect)) {
        errors.push(fieldError('choices', 'correct_choice_required', 'Mark at least one answer as correct.'));
      }
      return errors;
    }
    case 'true_false':
      return typeof input.isTrue === 'boolean' ? [] : [fieldError('isTrue', 'required', 'Say whether the statement is true or false.')];
    case 'numeric': {
      const numeric = input.numeric;
      if (!numeric) return [fieldError('numeric.answer', 'required', 'The answer is required.')];
      return errorsOf(
        numberError('numeric.answer', numeric.answer, limits.numeric.max),
        numberError('numeric.tolerance', numeric.tolerance, limits.numeric.max, 0),
        optionalTextError('numeric.unit', numeric.unit, limits.unit.max, 'The unit'),
      );
    }
    case 'short_answer':
    case 'fill_blank': {
      const answers = input.acceptedAnswers ?? [];
      const errors = errorsOf(countError('acceptedAnswers', answers.length, limits.acceptedAnswers, 'accepted answers'));
      errors.push(...listErrors('acceptedAnswers', answers, limits.choiceText.max, 'The accepted answer'));
      // #102: an accepted answer is compared as players' answers are, so it needs a letter or digit, and two that
      // compare the same are one answer.
      answers.forEach((answer, index) => {
        const field = `acceptedAnswers.${index}`;
        if (!answer.trim() || errors.some((error) => error.field === field)) return;
        const normalized = normalizeTypedAnswer(answer);
        if (!normalized) errors.push(fieldError(field, 'invalid_format', 'An accepted answer needs a letter or a digit.'));
        else if (answers.slice(0, index).some((earlier) => normalizeTypedAnswer(earlier) === normalized)) {
          errors.push(fieldError(field, 'duplicate', 'Each one must be different.'));
        }
      });
      if (type === 'fill_blank' && (input.prompt.match(BLANK_MARKER) ?? []).length !== 1) {
        errors.push(fieldError('prompt', 'invalid_format', 'A Fill in the blank question has exactly one blank: ___.'));
      }
      return errors;
    }
    case 'ordering': {
      const items = input.items ?? [];
      return [...errorsOf(countError('items', items.length, limits.items, 'items')), ...listErrors('items', items, limits.choiceText.max, 'The item')];
    }
    case 'matching': {
      const pairs = input.pairs ?? [];
      const sideErrors = (side: 'left' | 'right') => listErrors('pairs', pairs.map((pair) => pair[side]), limits.choiceText.max, 'The item')
        .map((error) => ({ ...error, field: `${error.field}.${side}` }));
      return [...errorsOf(countError('pairs', pairs.length, limits.pairs, 'pairs')), ...sideErrors('left'), ...sideErrors('right')];
    }
  }
}

/**
 * The field errors of a question (#15, #100): a prompt, a type members may
 * write, the content of that type and nothing of another, an optional credit
 * and review note. A list item's errors name `<field>.<index>`.
 */
export function questionErrors(input: QuestionInput): FieldError[] {
  const type = input.type ?? 'choice';
  const errors = errorsOf(
    textError('prompt', input.prompt, questionLimits.prompt.max, 'The question'),
    AVAILABLE_QUESTION_TYPES.includes(type) ? null : fieldError('type', 'not_allowed', 'This question type is not available yet.'),
  );
  errors.push(...contentErrors(input, type));
  for (const field of allTypeFields) {
    if (!typeFields[type].includes(field) && isSet(input, field)) errors.push(fieldError(field, 'not_allowed', 'This question type does not use it.'));
  }
  return errors.concat(errorsOf(
    input.authorCredit === null ? null : optionalTextError('authorCredit', input.authorCredit, questionLimits.authorCredit.max, 'The credit'),
    input.reviewNote === undefined ? null : optionalTextError('reviewNote', input.reviewNote, questionLimits.reviewNote.max, 'The review note'),
    ...explanationErrors(input),
  ));
}

/** The answer field each type reads (#100). */
const answerFields: Record<QuestionType, keyof PlayerAnswer> = {
  choice: 'choiceIds',
  true_false: 'choiceIds',
  numeric: 'number',
  short_answer: 'text',
  fill_blank: 'text',
  ordering: 'order',
  matching: 'pairs',
};

/**
 * What is wrong with a player's answer to `question` (#100), as a field error
 * on the answer's own field: a field of another type, a choice, item or pair
 * the question does not have, or one given twice. With `required` (ranked
 * runs), an empty answer is wrong too; otherwise it simply scores nothing.
 */
export function playerAnswerError(question: GradableQuestion, answer: PlayerAnswer, required: boolean): FieldError | null {
  const own = answerFields[question.type];
  const other = (Object.keys(answer) as (keyof PlayerAnswer)[]).find((field) => field !== own && answer[field] !== undefined);
  if (other) return fieldError(other, 'not_allowed', 'This question type does not use it.');
  const ids = (list: readonly string[] | undefined) => (list ?? []).map((id) => id.toLowerCase());
  const has = (choices: readonly { id: string }[], id: string) => choices.some((choice) => choice.id === id);
  const duplicate = (list: readonly string[]) => new Set(list).size !== list.length;
  switch (own) {
    case 'choiceIds': {
      const chosen = ids(answer.choiceIds);
      if (required && !chosen.length) return fieldError(own, 'too_few', 'Choose at least one answer.', { min: 1 });
      if (duplicate(chosen)) return fieldError(own, 'duplicate', 'Each answer is chosen once.');
      return chosen.every((id) => has(question.choices, id)) ? null : fieldError(own, 'not_allowed', 'An answer does not belong to the question.');
    }
    case 'number':
      return required && answer.number === undefined ? fieldError(own, 'required', 'Type a number.') : null;
    case 'text': {
      const text = answer.text ?? '';
      if (required && !text.trim()) return fieldError(own, 'required', 'Type an answer.');
      return codePoints(text.trim()) > questionLimits.choiceText.max
        ? fieldError(own, 'too_long', `An answer has at most ${questionLimits.choiceText.max} characters.`, { max: questionLimits.choiceText.max })
        : null;
    }
    case 'order': {
      const order = ids(answer.order);
      if (!order.length) return required ? fieldError(own, 'too_few', 'Put every item in order.', { min: question.choices.length }) : null;
      if (duplicate(order)) return fieldError(own, 'duplicate', 'Each item is placed once.');
      return order.length === question.choices.length && order.every((id) => has(question.choices, id))
        ? null
        : fieldError(own, 'not_allowed', 'The order must hold every item of the question.');
    }
    case 'pairs': {
      const pairs = (answer.pairs ?? []).map((pair) => ({ left: pair.leftId.toLowerCase(), right: pair.rightId.toLowerCase() }));
      if (required && pairs.length < question.choices.length) return fieldError(own, 'too_few', 'Match every item.', { min: question.choices.length });
      if (duplicate(pairs.map((pair) => pair.left)) || duplicate(pairs.map((pair) => pair.right))) return fieldError(own, 'duplicate', 'Each item is matched once.');
      return pairs.every((pair) => has(question.choices, pair.left) && has(question.matches, pair.right))
        ? null
        : fieldError(own, 'not_allowed', 'A pair does not belong to the question.');
    }
  }
}

/** Non-blocking notices for a question (API-2): a prompt longer than 15 words, and no explanation (#106: optional, but encouraged). */
export function questionNotices(input: Pick<QuestionInput, 'prompt' | 'explanation'>): FieldError[] {
  const words = input.prompt.trim().split(/\s+/).filter(Boolean).length;
  return errorsOf(
    words > questionLimits.promptWords
      ? fieldError('prompt', 'too_many_words', `Questions read best with at most ${questionLimits.promptWords} words; this one has ${words}.`, { max: questionLimits.promptWords, count: words })
      : null,
    input.explanation?.trim() ? null : fieldError('explanation', 'recommended', 'An explanation is optional, but players learn more from one.'),
  );
}

/** A Moderator's reason for rejecting a question (#19): required, at most 1000 characters. */
export function reviewNoteError(note: string): FieldError | null {
  return textError('reviewNote', note, questionLimits.reviewNote.max, 'The review note');
}

// --- Member accounts (#17) ----------------------------------------------------------

/** A member's username: 3–64 lowercase letters, digits, dots, underscores or hyphens (stored lowercase). */
export const memberLimits = {
  username: { min: 3, max: 64 },
  displayName: { max: 120 },
} as const;

const memberUsernamePattern = /^[a-z0-9_.-]+$/;

/** The username as stored: trimmed and lowercase. Sign-in compares it the same way. */
export function normalizeMemberUsername(username: string) {
  return username.trim().toLowerCase();
}

export function memberUsernameError(username: string, field = 'username'): FieldError | null {
  const value = normalizeMemberUsername(username);
  const { min, max } = memberLimits.username;
  if (!value) return fieldError(field, 'required', 'The username is required.');
  if (value.length < min) return fieldError(field, 'too_short', `The username must be at least ${min} characters.`, { min });
  if (value.length > max) return fieldError(field, 'too_long', `The username must be at most ${max} characters.`, { max });
  if (!memberUsernamePattern.test(value)) return fieldError(field, 'invalid_format', 'The username may contain only letters, digits, dots, underscores and hyphens.');
  return null;
}

/** The name players see, trimmed: 1–120 characters. */
export function displayNameError(displayName: string, field = 'displayName'): FieldError | null {
  const value = displayName.trim();
  if (!value) return fieldError(field, 'required', 'The display name is required.');
  if (codePoints(value) > memberLimits.displayName.max) {
    return fieldError(field, 'too_long', `The display name must be at most ${memberLimits.displayName.max} characters.`, { max: memberLimits.displayName.max });
  }
  return null;
}

// --- Question reports (#46) ---------------------------------------------------------

/** Why a member reports a question. */
export const REPORT_REASONS = ['wrong_answer', 'unclear', 'typo', 'outdated', 'answer_should_count', 'other'] as const;
export type ReportReason = typeof REPORT_REASONS[number];
export type ReportStatus = 'open' | 'resolved' | 'dismissed';

/** The limits of a report and of a Moderator's note on it, in Unicode code points. */
export const reportLimits = {
  note: { max: 500 },
  resolutionNote: { max: 500 },
  /** The player's answer with "My answer should have counted" (#102), as long as a typed answer may be. */
  answer: { max: 200 },
} as const;

/** The question types whose typed answer a member can report as "My answer should have counted" (#102). */
export function reportsAnswers(type: QuestionType) {
  return type === 'short_answer' || type === 'fill_blank';
}

export interface ReportInput {
  reason: string;
  note: string;
  /** The answer the member typed; only with `answer_should_count` (#102). */
  answer?: string;
}

/** A report as stored: the note and the answer trimmed. */
export function normalizeReport(input: ReportInput): Required<ReportInput> {
  return { reason: input.reason, note: input.note.trim(), answer: (input.answer ?? '').trim() };
}

/**
 * A known reason, and a note of at most 500 characters, which "Something
 * else" needs. "My answer should have counted" (#102) needs the answer, of a
 * Short answer or Fill in the blank question (`questionType`, when known);
 * every other reason has none.
 */
export function reportInputErrors(input: ReportInput, questionType?: QuestionType): FieldError[] {
  const reasonKnown = (REPORT_REASONS as readonly string[]).includes(input.reason);
  const answer = input.answer ?? '';
  const forAnswers = input.reason === 'answer_should_count';
  return errorsOf(
    !input.reason
      ? fieldError('reason', 'required', 'Choose a reason.')
      : !reasonKnown || (forAnswers && questionType !== undefined && !reportsAnswers(questionType))
        ? fieldError('reason', 'not_allowed', 'Choose one of the reasons.')
        : null,
    input.reason === 'other' ? textError('note', input.note, reportLimits.note.max, 'The details') : optionalTextError('note', input.note, reportLimits.note.max, 'The details'),
    forAnswers
      ? textError('answer', answer, reportLimits.answer.max, 'Your answer')
      : answer.trim() ? fieldError('answer', 'not_allowed', 'Only "My answer should have counted" takes an answer.') : null,
  );
}

/** A Moderator's optional note when resolving or dismissing a report. */
export function resolutionNoteError(note: string): FieldError | null {
  return optionalTextError('resolutionNote', note, reportLimits.resolutionNote.max, 'The note');
}

// --- Moving a category's questions (#47) ---------------------------------------------

/** The category to move every question of `sourceId` to: chosen, and not the same one. */
/** #111: a ranked season as the Admin writes it; times are ISO 8601. */
export interface SeasonInput {
  name: string;
  startsAt: string;
  endsAt: string;
}

export const seasonLimits = { name: { max: 80 } } as const;

/** An ISO 8601 date and time with a zone, as `Date` reads it; null otherwise. */
function timeOf(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** A season as stored: the name trimmed, the times as UTC ISO 8601 (DATA-7). Call after `seasonErrors()` finds none. */
export function normalizeSeason(input: SeasonInput): SeasonInput {
  return { name: input.name.trim(), startsAt: new Date(timeOf(input.startsAt)!).toISOString(), endsAt: new Date(timeOf(input.endsAt)!).toISOString() };
}

/**
 * The field errors of a season on its own (#111): a name, two times, the end
 * after the start. Overlaps, and what a started season may change, are the
 * server's checks.
 */
export function seasonErrors(input: SeasonInput): FieldError[] {
  const start = timeOf(input.startsAt);
  const end = timeOf(input.endsAt);
  return errorsOf(
    textError('name', input.name, seasonLimits.name.max, 'The name'),
    start === null ? fieldError('startsAt', input.startsAt ? 'invalid_format' : 'required', 'The start must be a date and time.') : null,
    end === null ? fieldError('endsAt', input.endsAt ? 'invalid_format' : 'required', 'The end must be a date and time.')
      : start !== null && end <= start ? fieldError('endsAt', 'not_after_start', 'The end must be after the start.') : null,
  );
}

export function moveTargetError(sourceId: string, targetId: string): FieldError | null {
  if (!targetId.trim()) return fieldError('targetCategoryId', 'required', 'Choose the category to move the questions to.');
  if (targetId.trim().toLowerCase() === sourceId.toLowerCase()) return fieldError('targetCategoryId', 'not_allowed', 'Choose another category than this one.');
  return null;
}
