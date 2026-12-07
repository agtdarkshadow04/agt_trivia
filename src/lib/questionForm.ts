import type { MemberQuestion, QuestionBody } from './api.js';
import { fieldError, type FieldError } from './errors.js';
import { numberInputText, parseNumberInput } from './numberInput.js';
import type { QuestionType } from './questionTypes.js';
import { errorsOf, questionErrors, questionLimits, type QuestionInput } from './validation.js';

/**
 * The question form's state (#19): what the member typed, turned into the
 * request body and checked with the server's own validators (FE-6). The form
 * keeps every type's fields while the author switches types (#101); only the
 * chosen type's are sent. Numbers stay as typed, in the reader's notation
 * (`decimal`, I18N-5), until they are sent.
 */

export interface QuestionDraft {
  categoryId: string;
  prompt: string;
  type: QuestionType;
  choices: { text: string; isCorrect: boolean }[];
  /** True/False: whether the statement is true. */
  isTrue: boolean;
  /** Numeric: the answer and tolerance as typed, and the unit. */
  numericAnswer: string;
  numericTolerance: string;
  numericUnit: string;
  /** Short answer and Fill in the blank (#102): the answers that count, as typed. */
  acceptedAnswers: string[];
  /** Ordering (#103): the items, in the right order. */
  items: string[];
  /** Matching (#104): each left-hand item with its match. */
  pairs: { left: string; right: string }[];
  /** #106: the "Did you know?" Markdown and its source link; empty for none. */
  explanation: string;
  sourceUrl: string;
  authorCredit: string;
}

function emptyPair() {
  return { left: '', right: '' };
}

/** A new question: no category yet, multiple choice with two empty answers, the first one correct. */
export function emptyDraft(categoryId = '', authorCredit = ''): QuestionDraft {
  return {
    categoryId, prompt: '', type: 'choice', choices: [{ text: '', isCorrect: true }, { text: '', isCorrect: false }],
    isTrue: true, numericAnswer: '', numericTolerance: '', numericUnit: '', acceptedAnswers: [''], items: ['', '', ''], pairs: [emptyPair(), emptyPair(), emptyPair()],
    explanation: '', sourceUrl: '', authorCredit,
  };
}

export function draftFromQuestion(question: MemberQuestion, decimal: string): QuestionDraft {
  const empty = emptyDraft(question.categoryId, question.authorCredit ?? '');
  return {
    ...empty,
    prompt: question.prompt,
    type: question.type,
    choices: question.type === 'choice' ? question.choices.map(({ text, isCorrect }) => ({ text, isCorrect })) : empty.choices,
    isTrue: question.isTrue ?? true,
    numericAnswer: question.numeric ? numberInputText(question.numeric.answer, decimal) : '',
    numericTolerance: question.numeric?.tolerance ? numberInputText(question.numeric.tolerance, decimal) : '',
    numericUnit: question.numeric?.unit ?? '',
    acceptedAnswers: question.acceptedAnswers.length ? [...question.acceptedAnswers] : empty.acceptedAnswers,
    items: question.items.length ? [...question.items] : empty.items,
    pairs: question.pairs.length ? question.pairs.map(({ left, right }) => ({ left, right })) : empty.pairs,
    explanation: question.explanation,
    sourceUrl: question.sourceUrl,
  };
}

/** A typed number: empty is `fallback` (NaN: required), anything else must be a number. */
function typedNumber(text: string, decimal: string, fallback: number) {
  return text.trim() ? parseNumberInput(text, decimal) ?? Number.NaN : fallback;
}

/** The fields of the chosen type, as the server takes them. */
function typeFields(draft: QuestionDraft, decimal: string): Omit<QuestionInput, 'prompt' | 'authorCredit'> {
  switch (draft.type) {
    case 'true_false':
      return { type: 'true_false', isTrue: draft.isTrue };
    case 'numeric':
      return {
        type: 'numeric',
        numeric: {
          answer: typedNumber(draft.numericAnswer, decimal, Number.NaN),
          tolerance: typedNumber(draft.numericTolerance, decimal, 0),
          unit: draft.numericUnit,
        },
      };
    case 'short_answer':
    case 'fill_blank':
      return { type: draft.type, acceptedAnswers: [...draft.acceptedAnswers] };
    case 'ordering':
      return { type: 'ordering', items: [...draft.items] };
    case 'matching':
      return { type: 'matching', pairs: draft.pairs.map(({ left, right }) => ({ left, right })) };
    default:
      return { type: draft.type, choices: draft.choices.map(({ text, isCorrect }) => ({ text, isCorrect })) };
  }
}

/** The request body; the credit only when the member may change it (Moderators), the explanation and source link only when written. */
export function draftBody(draft: QuestionDraft, withCredit: boolean, decimal: string): QuestionBody {
  return {
    categoryId: draft.categoryId,
    prompt: draft.prompt,
    ...typeFields(draft, decimal),
    // #106: left out when empty, which a change takes as none.
    ...(draft.explanation.trim() ? { explanation: draft.explanation } : {}),
    ...(draft.sourceUrl.trim() ? { sourceUrl: draft.sourceUrl } : {}),
    ...(withCredit ? { authorCredit: draft.authorCredit } : {}),
  } as QuestionBody;
}

/**
 * The field errors the server would answer with, so the form shows them before
 * sending; a number that cannot be read is `invalid_format` rather than the
 * server's `required`.
 */
export function draftErrors(draft: QuestionDraft, withCredit: boolean, decimal: string): FieldError[] {
  const unreadable = (field: string, text: string) => (text.trim() && parseNumberInput(text, decimal) === null
    ? fieldError(field, 'invalid_format', 'Type a number.')
    : null);
  const typed = draft.type === 'numeric'
    ? errorsOf(unreadable('numeric.answer', draft.numericAnswer), unreadable('numeric.tolerance', draft.numericTolerance))
    : [];
  const errors = questionErrors({ prompt: draft.prompt, ...typeFields(draft, decimal), explanation: draft.explanation, sourceUrl: draft.sourceUrl, authorCredit: withCredit ? draft.authorCredit : null })
    .filter((error) => !typed.some((problem) => problem.field === error.field));
  return [...(draft.categoryId ? [] : [fieldError('categoryId', 'required', 'Choose a category.')]), ...typed, ...errors];
}

export function canAddChoice(draft: QuestionDraft) {
  return draft.choices.length < questionLimits.choices.max;
}

export function canRemoveChoice(draft: QuestionDraft) {
  return draft.choices.length > questionLimits.choices.min;
}

export function canAddAcceptedAnswer(draft: QuestionDraft) {
  return draft.acceptedAnswers.length < questionLimits.acceptedAnswers.max;
}

export function canRemoveAcceptedAnswer(draft: QuestionDraft) {
  return draft.acceptedAnswers.length > questionLimits.acceptedAnswers.min;
}

export function canAddItem(draft: QuestionDraft) {
  return draft.items.length < questionLimits.items.max;
}

export function canRemoveItem(draft: QuestionDraft) {
  return draft.items.length > questionLimits.items.min;
}

export function canAddPair(draft: QuestionDraft) {
  return draft.pairs.length < questionLimits.pairs.max;
}

export function canRemovePair(draft: QuestionDraft) {
  return draft.pairs.length > questionLimits.pairs.min;
}

/** A, B, C, D: the letters players see before the answers. */
export function choiceLetter(index: number) {
  return String.fromCharCode(65 + index);
}
