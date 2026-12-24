import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import type { CategoryStats, PublicCategory, QuizLength } from '../lib/api';
import { availableLengths } from '../lib/quiz';
import { answerOf, choiceState, currentQuestion, isChoiceType, isMultiAnswer, itemPlacement, lastAnswer, pairPlacement, quizResult, reviewAnswers, SHORTCUT_COUNT, shortcutIndex, shortcutKeys, type ChoiceState, type QuizSession } from '../lib/quizSession';
import { shareSummary } from '../lib/share';
import { formatTranslation } from '../translations';
import { QuestionImageView } from './QuestionImage';
import { BlankedPrompt, countedAs, isTextType, MatchAnswer, OrderAnswer, pairsText, QuestionPrompt, TypedAnswer, useAcceptedText, useChoiceText, useNumberText, useNumericKeyText } from './AnswerParts';
import { PersonalBest } from './CategoryList';
import { Explanation } from './Explanation';
import { TextAreaField } from './Field';
import { useI18n } from './I18n';
import { ArrowLeftIcon, ArrowRightIcon, CheckCircleIcon, RotateCcwIcon, Share2Icon, XCircleIcon } from './Icons';
import { ReportButton } from './QuestionReports';
import { useViewHeading } from './useViewHeading';

/** The way back to the categories, above every view of a category. */
export function BackToCategories({ onBack, children }: { onBack(): void; children?: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="quiz-bar">
      <button className="button button-secondary button-with-icon" type="button" onClick={onBack}><ArrowLeftIcon />{t.quiz.backToCategories}</button>
      {children}
    </div>
  );
}

/** Short, long or full (#16): the lengths come from `quiz.shortLength` and `quiz.longLength`; only those that differ are offered (#43). */
export function LengthChoice({ category, best = null, shortLength, longLength, onChoose }: {
  category: PublicCategory;
  /** A signed-in member's stats in this category, if they played it (#69). */
  best?: CategoryStats | null;
  shortLength: number;
  longLength: number;
  onChoose(length: QuizLength): void;
}) {
  const { t, number } = useI18n();
  const heading = useViewHeading(`length:${category.id}`);
  const all: Record<QuizLength, { name: string; meta: string; text: string }> = {
    short: { name: t.quiz.short, meta: formatTranslation(t.quiz.upTo, { count: number(shortLength) }), text: t.quiz.shortText },
    long: { name: t.quiz.long, meta: formatTranslation(t.quiz.upTo, { count: number(longLength) }), text: t.quiz.longText },
    all: { name: t.quiz.full, meta: formatTranslation(t.quiz.allOf, { count: number(category.questionCount) }), text: t.quiz.fullText },
  };
  // #43: only the lengths that differ; a short quiz of a 6-question category would be the full one.
  const choices = availableLengths(category.questionCount, shortLength, longLength).map((length) => ({ length, ...all[length] }));
  return (
    <section className="player-section" aria-labelledby="length-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow" lang="en">{category.name}</p>
          <h1 id="length-heading" ref={heading} tabIndex={-1}>{t.quiz.chooseLength}</h1>
        </div>
        <p className="section-heading-meta">
          {formatTranslation(t.quiz.available, { count: number(category.questionCount) })}
          {best && <><br /><PersonalBest stats={best} /></>}
        </p>
      </div>
      <ol className="choice-grid">
        {choices.map((choice, index) => (
          <li key={choice.length}>
            <button className="choice-card" type="button" onClick={() => onChoose(choice.length)}>
              <span className="choice-card-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
              <span className="choice-card-body">
                <span className="choice-card-meta">{choice.meta}</span>
                <span className="choice-card-name">{choice.name}</span>
                <span className="choice-card-text">{choice.text}</span>
              </span>
              <ArrowRightIcon className="choice-card-arrow" />
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** A11Y-1: an answer's state is an icon and words, never colour alone. */
function AnswerState({ state }: { state: ChoiceState | null }) {
  const { t } = useI18n();
  if (state === null || state === 'other') return null;
  const correct = state !== 'wrong-chosen';
  const label = state === 'correct-chosen' ? t.quiz.stateCorrectChosen : state === 'correct-missed' ? t.quiz.stateCorrectMissed : t.quiz.stateWrongChosen;
  return (
    <span className={`answer-state ${correct ? 'answer-state-correct' : 'answer-state-wrong'}`}>
      {correct ? <CheckCircleIcon /> : <XCircleIcon />}{label}
    </span>
  );
}

const answerClass: Record<ChoiceState, string> = {
  'correct-chosen': 'answer-correct',
  'correct-missed': 'answer-correct',
  'wrong-chosen': 'answer-wrong',
  other: 'answer-muted',
};

/**
 * One question (#16): radio buttons for a single-answer or True/False
 * question, checkboxes for a multi-answer one, a number field for a Numeric
 * one (#101), a text field for a Short answer one and a text box in the blank
 * of a Fill in the blank one (#102), and items to put in order for an
 * Ordering one (#103); Lock answer has the server check it (#98) and shows
 * the feedback, then Next question (or View results) moves on. While the check
 * runs the answers stay disabled; when it fails, the error is shown and Lock
 * answer tries again.
 */
export function QuestionView({ category, session, reportable = false, onChoose, onType, onMove, onMatch, onLock, onNext }: {
  /** The question's category: a quiz's, or each Daily Challenge question's own (#110). */
  category: Pick<PublicCategory, 'shortName'>;
  session: QuizSession;
  /** A signed-in member can report a problem with the question (#46). */
  reportable?: boolean;
  onChoose(choiceId: string, checked: boolean): void;
  /** What the player types for a Numeric (#101), Short answer or Fill in the blank question (#102). */
  onType(text: string): void;
  /** Moves an Ordering question's item to a position (#103). */
  onMove(itemId: string, to: number): void;
  onMatch(itemId: string, matchId: string): void;
  /** Checks and locks the answer; rejects when the check fails. */
  onLock(): Promise<void>;
  onNext(): void;
}) {
  const { t, number, error, decimal } = useI18n();
  const id = useId();
  const question = currentQuestion(session)!;
  const choiceText = useChoiceText();
  const numericKeyText = useNumericKeyText();
  const acceptedText = useAcceptedText();
  const choosing = isChoiceType(question.type);
  const texting = isTextType(question.type);
  const ordering = question.type === 'ordering';
  const matching = question.type === 'matching';
  const ready = answerOf(session, decimal) !== null;
  const heading = useViewHeading(`question:${session.index}`);
  const multi = isMultiAnswer(question);
  const total = session.questions.length;
  const last = session.index === total - 1;
  const answer = lastAnswer(session);
  const correctTexts = question.choices.filter((choice) => answer?.key?.correctChoiceIds.includes(choice.id)).map((choice) => choiceText(question.type, choice.text).text);
  const correctText = answer?.key?.correctNumber != null
    ? numericKeyText({ answer: answer.key.correctNumber, tolerance: answer.key.tolerance ?? 0 }, question.unit)
    : texting && answer?.key
      ? acceptedText(answer.key.acceptedAnswers)
      : ordering && answer?.key
        ? formatTranslation(t.quiz.correctOrder, { items: answer.key.correctOrder.map((itemId) => question.choices.find((choice) => choice.id === itemId)?.text ?? '').join(', ') })
        : matching && answer?.key
          // In the order the items are shown, as in the answer review.
          ? formatTranslation(t.quiz.correctPairs, { pairs: pairsText(question.choices.flatMap((choice) => {
            const pair = answer.key!.correctPairs.find((candidate) => candidate.leftId === choice.id);
            const match = pair && question.matches.find((entry) => entry.id === pair.rightId);
            return match ? [{ left: choice.text, right: match.text }] : [];
          })) })
          : formatTranslation(correctTexts.length > 1 ? t.quiz.correctAnswers : t.quiz.correctAnswer, { answers: correctTexts.join(', ') });
  // #102: a right typed answer with a typo says which accepted answer it counted as.
  const typo = answer?.outcome === 'correct' && texting && answer.key ? countedAs(answer.answer.text ?? '', answer.key.acceptedAnswers) : null;
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  // Each question starts without a pending check or its error.
  useEffect(() => { setChecking(false); setCheckError(null); }, [session.index]);
  // #108: a question with an image takes no answer until the image has loaded (or failed to, or 15 seconds passed),
  // so nobody answers without the picture the question asks about.
  const [imageShown, setImageShown] = useState<string | null>(null);
  const waiting = question.image !== null && imageShown !== question.image.imageId && !session.locked;
  useEffect(() => {
    if (!question.image) return undefined;
    const imageId = question.image.imageId;
    const timer = window.setTimeout(() => setImageShown(imageId), 15_000);
    return () => window.clearTimeout(timer);
  }, [question.image]);
  const frozen = session.locked || checking || waiting;
  const busy = useRef(false);
  // Locking disables the answers, which would drop the keyboard focus: it moves on to Next question (A11Y-5).
  const submitButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (session.locked) submitButton.current?.focus();
  }, [session.locked]);

  async function lock() {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    setCheckError(null);
    try {
      await onLock();
    } catch (cause) {
      setCheckError(error(cause));
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (session.locked) onNext();
    else void lock();
  }

  // #68: A–F or 1–6 picks an answer (toggles it for a multi-answer question) and focuses it, so screen readers
  // announce it; Enter still locks the answer through the form.
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const latest = useRef({ session, onChoose, checking: checking || waiting });
  useEffect(() => { latest.current = { session, onChoose, checking: checking || waiting }; });
  useEffect(() => {
    if (session.locked) return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('textarea, select, [contenteditable="true"], input:not([type="radio"]):not([type="checkbox"])')) return;
      // The report dialog, the settings or a leave confirmation is open.
      if (document.querySelector('[aria-modal="true"]')) return;
      const { session: current, onChoose: choose, checking: pending } = latest.current;
      const question = currentQuestion(current);
      if (!question || current.locked || pending || !isChoiceType(question.type)) return;
      const index = shortcutIndex(event.key, question.choices.length);
      if (index === null) return;
      event.preventDefault();
      const choiceId = question.choices[index].id;
      choose(choiceId, isMultiAnswer(question) ? !current.selected.includes(choiceId) : true);
      inputs.current[index]?.focus();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [session.locked, session.index]);
  // Only answers picked by choosing have shortcuts.
  const shownChoices = choosing ? Math.min(question.choices.length, SHORTCUT_COUNT) : 0;

  return (
    <section className="quiz-panel" aria-labelledby={`${id}-prompt`}>
      <div className="quiz-meta">
        <span>{category.shortName}</span>
        <span>{formatTranslation(t.quiz.progress, { number: number(session.index + 1), total: number(total) })}</span>
      </div>
      <progress className="quiz-progress" max={total} value={session.index + 1} aria-label={t.quiz.progressLabel} />
      <p className="selection-hint" id={`${id}-hint`}>{ordering ? t.quiz.putInOrder : matching ? t.quiz.matchItems : texting ? (question.type === 'fill_blank' ? t.quiz.fillBlank : t.quiz.typeAnswer) : !choosing ? t.quiz.typeNumber : multi ? t.quiz.selectAll : t.quiz.selectOne}</p>
      {!session.locked && shownChoices > 0 && (
        <p className="shortcut-hint">
          {formatTranslation(t.quiz.shortcutHint, { letters: `A–${String.fromCharCode(64 + shownChoices)}`, numbers: `1–${shownChoices}` })}
        </p>
      )}
      <QuestionPrompt
        id={`${id}-prompt`}
        type={question.type}
        prompt={question.prompt}
        headingRef={heading}
        blank={{ value: session.typed, disabled: frozen, formId: `${id}-form`, describedBy: `${id}-hint`, onChange: onType }}
      />
      <QuestionImageView image={question.image} eager onShown={setImageShown} />
      <form id={`${id}-form`} onSubmit={submit} noValidate>
        <TypedAnswer type={question.type} value={session.typed} unit={question.unit} disabled={frozen} onChange={onType} />
        {ordering && (
          <OrderAnswer
            items={question.choices}
            order={session.order}
            disabled={frozen}
            placement={(itemId) => itemPlacement(session, itemId)}
            describedBy={`${id}-hint`}
            onMove={onMove}
          />
        )}
        {matching && (
          <MatchAnswer
            items={question.choices}
            matches={question.matches}
            pairs={session.pairs}
            disabled={frozen}
            placement={(itemId) => pairPlacement(session, itemId)}
            describedBy={`${id}-hint`}
            onMatch={onMatch}
          />
        )}
        {choosing && <fieldset className="answer-fieldset" aria-describedby={`${id}-hint`}>
          <legend className="sr-only">{t.quiz.answers}</legend>
          <ol className="answer-list">
            {question.choices.map((choice, index) => {
              const state = choiceState(session, choice.id);
              const shown = choiceText(question.type, choice.text);
              return (
                <li key={choice.id}>
                  <label className={`answer ${state ? answerClass[state] : ''}`.trim()}>
                    <input
                      ref={(element) => { inputs.current[index] = element; }}
                      aria-keyshortcuts={index < SHORTCUT_COUNT ? shortcutKeys(index) : undefined}
                      type={multi ? 'checkbox' : 'radio'}
                      name={`answer-${question.id}`}
                      value={choice.id}
                      checked={session.selected.includes(choice.id)}
                      disabled={frozen}
                      onChange={(event) => onChoose(choice.id, event.target.checked)}
                    />
                    <span className="answer-marker" aria-hidden="true">{String.fromCharCode(65 + index)}</span>
                    <span className="answer-text" lang={shown.lang}>{shown.text}</span>
                    <AnswerState state={state} />
                  </label>
                </li>
              );
            })}
          </ol>
        </fieldset>}
        <div role="status" aria-live="polite">
          {waiting && <p className="quiz-checking">{t.quiz.imageLoading}</p>}
          {checking && <p className="quiz-checking">{t.quiz.checking}</p>}
          {checkError && <p className="error-note">{formatTranslation(t.quiz.checkFailed, { reason: checkError })}</p>}
          {answer && (
            <div className={`feedback ${answer.outcome === 'correct' ? 'feedback-correct' : 'feedback-wrong'}`}>
              {answer.outcome === 'correct' ? <CheckCircleIcon /> : <XCircleIcon />}
              <div>
                <strong>{answer.outcome === 'correct' ? t.quiz.feedbackCorrect : answer.outcome === 'wrong' ? t.quiz.feedbackWrong : t.quiz.feedbackWithdrawn}</strong>
                <p>
                  {answer.outcome === 'correct'
                    ? t.quiz.scoreUpdated
                    : answer.outcome === 'wrong'
                      ? correctText
                      : t.quiz.withdrawnText}
                </p>
                {typo && <p>{formatTranslation(t.quiz.countedAs, { answer: typo })}</p>}
              </div>
            </div>
          )}
        </div>
        {answer && <Explanation text={answer.explanation} sourceUrl={answer.sourceUrl} />}
        <div className="quiz-actions">
          <span className="quiz-credit">
            {question.authorCredit ? formatTranslation(t.quiz.submittedBy, { author: question.authorCredit }) : t.quiz.allianceArchive}
          </span>
          <button ref={submitButton} className="button button-primary button-with-icon quiz-submit" type="submit" disabled={!session.locked && (!ready || checking || waiting)} aria-busy={checking || waiting || undefined}>
            {session.locked ? (last ? t.quiz.viewResults : t.quiz.nextQuestion) : t.quiz.lockAnswer}
            {session.locked && <ArrowRightIcon />}
          </button>
        </div>
      </form>
      {reportable && (
        <div className="quiz-report">
          <ReportButton questionId={question.id} prompt={question.prompt} answer={texting && answer?.outcome === 'wrong' ? answer.answer.text ?? '' : ''} />
        </div>
      )}
    </section>
  );
}

/** The score as a ring (an SVG arc, no inline styles under the CSP), with the score in words for screen readers. */
export function ScoreRing({ score, total, percent }: { score: number; total: number; percent: number }) {
  const { t, number, percent: formatPercent } = useI18n();
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  return (
    <div className="score-ring" role="img" aria-label={formatTranslation(t.quiz.scoreLabel, { score: number(score), total: number(total), percent: formatPercent(percent) })}>
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <circle className="score-ring-track" cx="60" cy="60" r={radius} />
        <circle
          className="score-ring-value"
          cx="60"
          cy="60"
          r={radius}
          strokeDasharray={`${(circumference * percent) / 100} ${circumference}`}
          transform="rotate(-90 60 60)"
        />
      </svg>
      <span className="score-ring-text" aria-hidden="true">
        <strong>{number(score)}<small>/{number(total)}</small></strong>
        <span>{t.quiz.correct}</span>
      </span>
    </div>
  );
}

/**
 * The end-of-quiz review (#44): every question in the order played, with the
 * player's answer, the correct one, and whether it was right in an icon and
 * words (A11Y-1). Closed until opened; a native disclosure, so the keyboard
 * and screen readers work without extra code.
 */
export function AnswerReview({ session, reportable }: { session: QuizSession; reportable: boolean }) {
  const { t, number } = useI18n();
  const choiceText = useChoiceText();
  const numberText = useNumberText();
  const numericKeyText = useNumericKeyText();
  const acceptedText = useAcceptedText();
  const items = reviewAnswers(session);
  const given = (item: typeof items[number]) => (item.order.length ? item.order.join(', ') : item.pairs.length ? pairsText(item.pairs) : item.text !== null ? item.text : item.number !== null ? numberText(item.number, item.unit) : item.chosen.map((text) => choiceText(item.type, text).text).join(', '));
  const key = (item: typeof items[number]) => (item.correctNumber
    ? numericKeyText(item.correctNumber, item.unit)
    : isTextType(item.type)
      ? acceptedText(item.accepted)
      : item.type === 'ordering'
        ? formatTranslation(t.quiz.correctOrder, { items: item.correctOrder.join(', ') })
        : item.type === 'matching'
          ? formatTranslation(t.quiz.correctPairs, { pairs: pairsText(item.correctPairs) })
          : formatTranslation(item.correct.length > 1 ? t.quiz.correctAnswers : t.quiz.correctAnswer, { answers: item.correct.map((text) => choiceText(item.type, text).text).join(', ') }));
  if (!items.length) return null;
  return (
    <details className="answer-review">
      <summary>{t.quiz.reviewAnswers}</summary>
      <ol className="review-list">
        {items.map((item, index) => (
          <li key={item.questionId} className="review-item">
            <p className="review-item-meta">{formatTranslation(t.quiz.progress, { number: number(index + 1), total: number(items.length) })}</p>
            <p className="review-item-prompt" lang="en">{item.type === 'fill_blank' ? <BlankedPrompt prompt={item.prompt} /> : item.prompt}</p>
            <QuestionImageView image={item.image} small />
            <span className={`answer-state ${item.outcome === 'correct' ? 'answer-state-correct' : 'answer-state-wrong'}`}>
              {item.outcome === 'correct' ? <CheckCircleIcon /> : <XCircleIcon />}
              {item.outcome === 'correct' ? t.quiz.stateCorrectChosen : item.outcome === 'wrong' ? t.quiz.stateWrongChosen : t.quiz.stateWithdrawn}
            </span>
            <p>{formatTranslation(t.quiz.reviewChosen, { answers: given(item) })}</p>
            {item.outcome === 'correct' && item.text !== null && countedAs(item.text, item.accepted) && (
              <p>{formatTranslation(t.quiz.countedAs, { answer: countedAs(item.text, item.accepted)! })}</p>
            )}
            {item.outcome === 'wrong' && <p>{key(item)}</p>}
            <Explanation text={item.explanation} sourceUrl={item.sourceUrl} />
            {reportable && <div><ReportButton questionId={item.questionId} prompt={item.prompt} answer={item.outcome === 'wrong' && item.text !== null ? item.text : ''} /></div>}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** The results (#16): score, percentage and rank, then replay or choose another category, and the review (#44). */
/**
 * Share result (#71): the phone's share sheet where there is one, otherwise the
 * clipboard, otherwise a read-only text to copy by hand. Nothing reaches the
 * server, and no third-party widget is involved (SEC-14).
 */
function ShareResult({ category, score, total, percent, rank }: { category: PublicCategory; score: number; total: number; percent: number; rank: string }) {
  const { t, tag } = useI18n();
  return <ShareButton summary={() => shareSummary({ template: t.quiz.shareText, category, score, total, percent, rank, origin: window.location.origin }, { tag })} />;
}

/** The Share result button with its fallbacks; `summary` builds the text when it is pressed. Shared with the Daily Challenge (#110). */
export function ShareButton({ summary: build }: { summary(): { text: string; url: string; combined: string } }) {
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const [manual, setManual] = useState<string | null>(null);

  async function share() {
    const summary = build();
    setStatus('');
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ text: summary.text, url: summary.url });
        return;
      } catch (cause) {
        // The player closed the share sheet: nothing more to do.
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(summary.combined);
      setManual(null);
      setStatus(t.quiz.shareCopied);
    } catch {
      setManual(summary.combined);
      setStatus(t.quiz.shareManual);
    }
  }

  return (
    <div className="share-result">
      <button className="button button-secondary button-with-icon" type="button" onClick={() => void share()}><Share2Icon />{t.quiz.shareResult}</button>
      <p className="share-status" role="status">{status}</p>
      {manual !== null && <TextAreaField label={t.quiz.shareManualLabel} value={manual} readOnly rows={3} autoFocus onFocus={(event) => event.currentTarget.select()} />}
    </div>
  );
}

export function Results({ category, session, reportable = false, onReplay, onAnother, children }: {
  category: PublicCategory;
  session: QuizSession;
  /** A signed-in member can report a problem with each question (#46). */
  reportable?: boolean;
  onReplay(): void;
  onAnother(): void;
  /** Whether the result is saved to a member's history (#21). */
  children?: React.ReactNode;
}) {
  const { t, percent: formatPercent } = useI18n();
  const heading = useViewHeading('results');
  const result = quizResult(session);
  return (
    <section className="results-panel" aria-labelledby="results-heading">
      <ScoreRing score={result.score} total={result.total} percent={result.percent} />
      <div className="results-copy">
        <p className="eyebrow">{t.quiz.resultsEyebrow}</p>
        <h1 id="results-heading" ref={heading} tabIndex={-1}>{t.ranks[result.rank]}</h1>
        <p>{formatTranslation(t.quiz.resultText, { category: category.name, percent: formatPercent(result.percent) })}</p>
        {children}
        <div className="form-actions">
          <button className="button button-primary button-with-icon" type="button" onClick={onReplay}><RotateCcwIcon />{t.quiz.replay}</button>
          <button className="button button-secondary" type="button" onClick={onAnother}>{t.quiz.chooseAnother}</button>
        </div>
        <ShareResult category={category} score={result.score} total={result.total} percent={result.percent} rank={t.ranks[result.rank]} />
      </div>
      <AnswerReview session={session} reportable={reportable} />
    </section>
  );
}
