import type { Ref } from 'react';
import { acceptedRange, parseNumberInput } from '../lib/numberInput';
import type { QuestionType } from '../lib/questionTypes';
import { formatTranslation } from '../translations';
import { TextField } from './Field';
import { useI18n } from './I18n';

/**
 * What the quiz, ranked runs and the authoring preview share to show the
 * question types of #101: True and False in the reader's language, and the
 * number field of a Numeric question with its unit.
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
