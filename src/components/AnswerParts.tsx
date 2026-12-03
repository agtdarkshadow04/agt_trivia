import { type DragEvent, type Ref, useEffect, useRef, useState } from 'react';
import { matchingAnswer, normalizeTypedAnswer } from '../lib/answerMatching';
import { acceptedRange, parseNumberInput } from '../lib/numberInput';
import type { QuestionType } from '../lib/questionTypes';
import { questionLimits, splitBlank } from '../lib/validation';
import { formatTranslation } from '../translations';
import { TextField } from './Field';
import { ArrowDownIcon, ArrowUpIcon, CheckCircleIcon, XCircleIcon } from './Icons';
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

/** An Ordering item's place once the answer is locked (#103). */
export type ItemPlacement = { right: boolean; position: number } | null;

/**
 * The answer of an Ordering question (#103): the items in the player's order,
 * each with Move up and Move down buttons, so no dragging is needed (A11Y);
 * dragging with a mouse is an extra. Every move is announced in a live region,
 * and focus stays with the moved item. Once locked, each item says whether it
 * is in its right place, or where it belongs.
 */
export function OrderAnswer({ items, order, disabled, placement, describedBy, onMove }: {
  items: readonly { id: string; text: string }[];
  order: readonly string[];
  disabled: boolean;
  placement?(itemId: string): ItemPlacement;
  describedBy?: string;
  onMove(itemId: string, to: number): void;
}) {
  const { t, number } = useI18n();
  const [announcement, setAnnouncement] = useState('');
  const [dragged, setDragged] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement | null>());
  const focusAfterMove = useRef<{ id: string; direction: 'up' | 'down' } | null>(null);
  const textOf = (id: string) => items.find((item) => item.id === id)?.text ?? '';

  // A move keeps focus on the moved item's button; at the top or bottom, where that button is disabled, on the other one.
  useEffect(() => {
    const pending = focusAfterMove.current;
    if (!pending) return;
    focusAfterMove.current = null;
    const index = order.indexOf(pending.id);
    const blocked = pending.direction === 'up' ? index === 0 : index === order.length - 1;
    const direction = blocked ? (pending.direction === 'up' ? 'down' : 'up') : pending.direction;
    buttons.current.get(`${pending.id}:${direction}`)?.focus();
  }, [order]);

  function move(id: string, to: number, direction?: 'up' | 'down') {
    if (disabled || to < 0 || to >= order.length) return;
    if (direction) focusAfterMove.current = { id, direction };
    onMove(id, to);
    setAnnouncement(formatTranslation(t.quiz.itemMoved, { item: textOf(id), position: number(to + 1), total: number(order.length) }));
  }

  function onDrop(event: DragEvent, to: number) {
    event.preventDefault();
    if (dragged) move(dragged, to);
    setDragged(null);
  }

  return (
    <div className="order-answer">
      <ol className="order-list" aria-label={t.quiz.orderLabel} aria-describedby={describedBy}>
        {order.map((id, index) => {
          const text = textOf(id);
          const place = placement?.(id) ?? null;
          return (
            <li
              key={id}
              className={`order-item${place ? (place.right ? ' answer-correct' : ' answer-wrong') : ''}${dragged === id ? ' order-item-dragged' : ''}`}
              draggable={!disabled}
              onDragStart={(event) => { setDragged(id); event.dataTransfer.effectAllowed = 'move'; }}
              onDragEnd={() => setDragged(null)}
              onDragOver={(event) => { if (dragged) event.preventDefault(); }}
              onDrop={(event) => onDrop(event, index)}
            >
              <span className="answer-marker" aria-hidden="true">{number(index + 1)}</span>
              <span className="order-item-text" lang="en">{text}</span>
              {place && (
                <span className={`answer-state ${place.right ? 'answer-state-correct' : 'answer-state-wrong'}`}>
                  {place.right ? <CheckCircleIcon /> : <XCircleIcon />}
                  {place.right ? t.quiz.rightPlace : formatTranslation(t.quiz.belongsAt, { position: number(place.position + 1) })}
                </span>
              )}
              {!disabled && (
                <span className="order-item-actions">
                  <button
                    ref={(element) => { buttons.current.set(`${id}:up`, element); }}
                    className="button button-secondary button-icon"
                    type="button"
                    aria-label={formatTranslation(t.quiz.moveUp, { item: text })}
                    title={formatTranslation(t.quiz.moveUp, { item: text })}
                    disabled={index === 0}
                    onClick={() => move(id, index - 1, 'up')}
                  >
                    <ArrowUpIcon />
                  </button>
                  <button
                    ref={(element) => { buttons.current.set(`${id}:down`, element); }}
                    className="button button-secondary button-icon"
                    type="button"
                    aria-label={formatTranslation(t.quiz.moveDown, { item: text })}
                    title={formatTranslation(t.quiz.moveDown, { item: text })}
                    disabled={index === order.length - 1}
                    onClick={() => move(id, index + 1, 'down')}
                  >
                    <ArrowDownIcon />
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    </div>
  );
}

export type PairPlacement = { right: boolean; matchId: string } | null;

/**
 * A Matching question's answer (#104): one labelled dropdown per left-hand
 * item, listing the right-hand items; a right-hand item is used once, so
 * choosing it for one item takes it from another, which is announced. Once
 * locked, each item says whether it was matched right, and to what.
 */
export function MatchAnswer({ items, matches, pairs, disabled, placement, describedBy, onMatch }: {
  items: readonly { id: string; text: string }[];
  matches: readonly { id: string; text: string }[];
  pairs: Readonly<Record<string, string>>;
  disabled: boolean;
  placement?(itemId: string): PairPlacement;
  describedBy?: string;
  onMatch(itemId: string, matchId: string): void;
}) {
  const { t } = useI18n();
  const [announcement, setAnnouncement] = useState('');
  const textOf = (list: readonly { id: string; text: string }[], id: string) => list.find((entry) => entry.id === id)?.text ?? '';

  function match(itemId: string, matchId: string) {
    const taken = matchId ? Object.entries(pairs).find(([left, right]) => right === matchId && left !== itemId)?.[0] : undefined;
    onMatch(itemId, matchId);
    setAnnouncement(taken ? formatTranslation(t.quiz.unmatched, { item: textOf(items, taken) }) : '');
  }

  return (
    <div className="match-answer">
      <ol className="match-list" aria-label={t.quiz.matchLabel} aria-describedby={describedBy}>
        {items.map((item, index) => {
          const place = placement?.(item.id) ?? null;
          const selectId = `match-${item.id}`;
          return (
            <li key={item.id} className={`match-item${place ? (place.right ? ' answer-correct' : ' answer-wrong') : ''}`}>
              <div className="match-item-text">
                <span className="answer-marker" aria-hidden="true">{String.fromCharCode(65 + index)}</span>
                <label htmlFor={selectId} lang="en">{item.text}</label>
              </div>
              <select id={selectId} value={pairs[item.id] ?? ''} disabled={disabled} onChange={(event) => match(item.id, event.target.value)}>
                <option value="">{t.quiz.chooseMatch}</option>
                {matches.map((entry) => <option key={entry.id} value={entry.id} lang="en">{entry.text}</option>)}
              </select>
              {place && (
                <span className={`answer-state ${place.right ? 'answer-state-correct' : 'answer-state-wrong'}`}>
                  {place.right ? <CheckCircleIcon /> : <XCircleIcon />}
                  {place.right ? t.quiz.rightMatch : formatTranslation(t.quiz.matchesWith, { item: textOf(matches, place.matchId) })}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    </div>
  );
}

/** Matching pairs as text (#104): "Gek → Traders, Korvax → Scholars". Question text stays English. */
export function pairsText(pairs: readonly { left: string; right: string }[]) {
  return pairs.map((pair) => `${pair.left} → ${pair.right}`).join(', ');
}
