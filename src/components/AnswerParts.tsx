import type { Ref } from 'react';
import { matchingAnswer, normalizeTypedAnswer } from '../lib/answerMatching';
import { acceptedRange, parseNumberInput } from '../lib/numberInput';
import type { QuestionType } from '../lib/questionTypes';
import { questionLimits, splitBlank } from '../lib/validation';
import { formatTranslation } from '../translations';
import { TextField } from './Field';
import { useI18n } from './I18n';

/**
 * What the quiz, ranked runs and the authoring preview share to show the
 * question types: True and False in the reader's language, the number field
 * of a Numeric question with its unit (#101), and the text field of a Short
 * answer question or the inline blank of a Fill in the blank one (#102).
 */

/** A choice's text as players see it: True and False are translated; every other answer stays English. */
export function useChoiceText() {
  const { t } = useI18n();
  return (type: QuestionType, text: string): { text: string; lang: string | undefined } => {
    if (type === 'true_false') return { text: text === 'True' ? t.quiz.trueLabel : t.quiz.falseLabel, lang: undefined };
    return { text, lang: 'en' };
  };
}

/** A number with its unit, in the reader's language: `9,8 m/s²`. */
export function useNumberText() {
  const { exactNumber } = useI18n();
  return (value: number, unit: string) => (unit ? `${exactNumber(value)} ${unit}` : exactNumber(value));
}

/** The correct answer of a Numeric question, with the range that counts when there is a tolerance. */
export function useNumericKeyText() {
  const { t } = useI18n();
  const numberText = useNumberText();
  return ({ answer, tolerance }: { answer: number; tolerance: number }, unit: string) => {
    if (!tolerance) return formatTranslation(t.quiz.correctAnswer, { answers: numberText(answer, unit) });
    const { min, max } = acceptedRange(answer, tolerance);
    return formatTranslation(t.quiz.correctNumberRange, { answer: numberText(answer, unit), min: numberText(min, unit), max: numberText(max, unit) });
  };
}

/**
 * The answer field of a Numeric question (#101): text with the decimal
 * keyboard, so the reader's decimal separator works (I18N-5); the unit is part
 * of the label. Something that is not a number gets an error once typed.
 */
export function NumberAnswer({ value, unit, disabled, inputRef, onChange }: {
  value: string;
  unit: string;
  disabled: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onChange(text: string): void;
}) {
  const { t, decimal } = useI18n();
  const invalid = value.trim() !== '' && parseNumberInput(value, decimal) === null;
  return (
    <div className="number-answer">
      <TextField
        ref={inputRef}
        label={unit ? formatTranslation(t.quiz.numberLabelUnit, { unit }) : t.quiz.numberLabel}
        help={formatTranslation(t.quiz.numberHelp, { separator: decimal })}
        error={invalid ? t.quiz.numberInvalid : undefined}
        value={value}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        maxLength={40}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/** Whether players type a text for this type (#102). */
export function isTextType(type: QuestionType) {
  return type === 'short_answer' || type === 'fill_blank';
}

/** The answers that count, as feedback: "The correct answer: Atlas" or "Accepted answers: Atlas, The Atlas". */
export function useAcceptedText() {
  const { t } = useI18n();
  return (accepted: readonly string[]) => formatTranslation(accepted.length > 1 ? t.quiz.acceptedAnswers : t.quiz.correctAnswer, { answers: accepted.join(', ') });
}

/**
 * The accepted answer a right typed answer counted as, when it was not written
 * the same way (a typo, #102); null otherwise.
 */
export function countedAs(given: string, accepted: readonly string[]) {
  const match = matchingAnswer(given, accepted);
  return match !== null && normalizeTypedAnswer(match) !== normalizeTypedAnswer(given) ? match : null;
}

/** The answer field of a Short answer question (#102). */
export function TextAnswer({ value, disabled, onChange }: { value: string; disabled: boolean; onChange(text: string): void }) {
  const { t } = useI18n();
  return (
    <div className="text-answer">
      <TextField
        label={t.quiz.textLabel}
        value={value}
        lang="en"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={questionLimits.choiceText.max}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/**
 * The answer field of whatever type a question has, below its prompt: a number
 * or a text; nothing for a Fill in the blank question, whose field is in the
 * prompt, or a type answered by choosing.
 */
export function TypedAnswer({ type, value, unit, disabled, onChange }: {
  type: QuestionType;
  value: string;
  unit: string;
  disabled: boolean;
  onChange(text: string): void;
}) {
  if (type === 'numeric') return <NumberAnswer value={value} unit={unit} disabled={disabled} onChange={onChange} />;
  if (type === 'short_answer') return <TextAnswer value={value} disabled={disabled} onChange={onChange} />;
  return null;
}

/**
 * A question's prompt as its heading. A Fill in the blank prompt has its
 * blank as a text box where the blank is (#102); it belongs to the form
 * `formId`, so Enter locks the answer.
 */
export function QuestionPrompt({ id, type, prompt, headingRef, blank }: {
  id: string;
  type: QuestionType;
  prompt: string;
  headingRef: Ref<HTMLHeadingElement>;
  blank?: { value: string; disabled: boolean; formId: string; describedBy?: string; onChange(text: string): void };
}) {
  const { t } = useI18n();
  const parts = type === 'fill_blank' ? splitBlank(prompt) : null;
  return (
    <h1 className="question-prompt" id={id} ref={headingRef} tabIndex={-1} lang="en">
      {parts && blank ? (
        <>
          {parts.before}
          <input
            className="blank-input"
            type="text"
            form={blank.formId}
            aria-label={t.quiz.blankLabel}
            aria-describedby={blank.describedBy}
            value={blank.value}
            disabled={blank.disabled}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={questionLimits.choiceText.max}
            onChange={(event) => blank.onChange(event.target.value)}
          />
          {parts.after}
        </>
      ) : prompt}
    </h1>
  );
}

/** A Fill in the blank prompt with its blank shown, for the preview, cards and the review (#102). */
export function BlankedPrompt({ prompt, filled }: { prompt: string; filled?: string }) {
  const { t } = useI18n();
  const parts = splitBlank(prompt);
  if (!parts) return <>{prompt}</>;
  return (
    <>
      {parts.before}
      {filled
        ? <mark className="blank-filled">{filled}</mark>
        : <span className="blank-gap"><span className="sr-only">{t.quiz.blankLabel}</span></span>}
      {parts.after}
    </>
  );
}
