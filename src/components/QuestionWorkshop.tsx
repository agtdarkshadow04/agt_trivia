import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import type { MemberQuestion, MemberQuestionStatus, MemberSession, PublicCategory, QuestionImage } from '../lib/api';
import { memberImageUrl, roleAtLeast } from '../lib/api';
import { fieldErrorText, type FieldError } from '../lib/errors';
import { changeQuestionStatus, createQuestion, deleteQuestion, listQuestions, rejectQuestion, removeQuestionImage, replaceQuestion, setQuestionImage } from '../lib/playerApi';
import { AVAILABLE_QUESTION_TYPES, type QuestionType } from '../lib/questionTypes';
import { parseNumberInput } from '../lib/numberInput';
import { moveInList } from '../lib/quizSession';
import { canAddAcceptedAnswer, canAddChoice, canAddItem, canAddPair, canRemoveAcceptedAnswer, canRemoveChoice, canRemoveItem, canRemovePair, choiceLetter, draftBody, draftErrors, draftFromQuestion, emptyDraft, type QuestionDraft } from '../lib/questionForm';
import { allowedQuestionActions, canChangeCredit, defaultCredit, type QuestionAction } from '../lib/questionRules';
import { codePointCount, errorsOf, explanationText, imageAltError, imageFileError, imageLimits, IMAGE_TYPES, isWebUrl, megabytes, questionLimits, questionNotices, reviewNoteError } from '../lib/validation';
import { formatTranslation } from '../translations';
import { matchingAnswer } from '../lib/answerMatching';
import { BlankedPrompt, isTextType, pairsText, useAcceptedText, useChoiceText, useNumericKeyText } from './AnswerParts';
import { ConfirmDialog, Dialog } from './Dialog';
import { Explanation } from './Explanation';
import { formErrors, noFormErrors, SelectField, TextAreaField, TextField } from './Field';
import { useI18n } from './I18n';
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, CheckCircleIcon, ImageIcon, PencilIcon, PlusIcon, RotateCcwIcon, SendIcon, TrashIcon, XCircleIcon } from './Icons';
import { QuestionImageView } from './QuestionImage';
import { ReportsPanel } from './QuestionReports';
import { useViewHeading } from './useViewHeading';

/**
 * The question workshop (#19): `?page=questions` lists the member's questions
 * (Moderators can show everyone's) with the question form, and `?page=review`
 * is the Moderators' review queue. What a member may do comes from
 * `src/lib/questionRules.ts`, the rules the server enforces.
 */

type Mode = 'questions' | 'review';

type ListState =
  | { status: 'loading' }
  | { status: 'error'; cause: unknown }
  | { status: 'ready'; items: MemberQuestion[]; nextCursor: string | null; more: 'idle' | 'loading' };

/** The status as words, never colour alone (A11Y-1). */
function StatusBadge({ status }: { status: MemberQuestionStatus }) {
  const { t } = useI18n();
  return <span className={`question-status question-status-${status}`}>{t.authoring.statuses[status]}</span>;
}

/** The writing guidelines of the 1.x sheet, as help text. */
function Guidelines() {
  const { t } = useI18n();
  return (
    <aside className="question-guidelines" aria-labelledby="question-guidelines-title">
      <h2 id="question-guidelines-title">{t.authoring.guidelinesTitle}</h2>
      <ul>
        {Object.values(t.authoring.guidelines).map((line) => <li key={line}>{line}</li>)}
      </ul>
    </aside>
  );
}

/** The question as players see it once they have answered: the correct answers marked in words and with an icon. */
function QuestionPreview({ draft, credit, categoryName, image }: { draft: QuestionDraft; credit: string; categoryName: string; image: QuestionImage | null }) {
  const { t, decimal } = useI18n();
  const choiceText = useChoiceText();
  const numericKeyText = useNumericKeyText();
  const acceptedText = useAcceptedText();
  const prompt = draft.prompt.trim();
  const accepted = draft.acceptedAnswers.map((text) => text.trim()).filter(Boolean);
  const items = draft.items.map((text) => text.trim()).filter(Boolean);
  const pairs = draft.pairs.map((pair) => ({ left: pair.left.trim(), right: pair.right.trim() })).filter((pair) => pair.left || pair.right);
  // #101: True/False shows its two fixed answers; Numeric the answer that counts.
  const choices = draft.type === 'true_false'
    ? [{ text: 'True', isCorrect: draft.isTrue }, { text: 'False', isCorrect: !draft.isTrue }]
    : draft.choices;
  const correct = choices.filter((choice) => choice.isCorrect).length;
  const answer = parseNumberInput(draft.numericAnswer, decimal);
  const tolerance = draft.numericTolerance.trim() ? parseNumberInput(draft.numericTolerance, decimal) : 0;
  return (
    <section className="question-preview" aria-labelledby="question-preview-title">
      <h2 id="question-preview-title">{t.authoring.previewTitle}</h2>
      <p className="preview-intro">{t.authoring.previewText}</p>
      <div className="quiz-panel">
        {categoryName && <div className="quiz-meta"><span lang="en">{categoryName}</span></div>}
        <p className="selection-hint">
          {draft.type === 'ordering' ? t.quiz.putInOrder : draft.type === 'matching' ? t.quiz.matchItems : draft.type === 'numeric' ? t.quiz.typeNumber : draft.type === 'short_answer' ? t.quiz.typeAnswer : draft.type === 'fill_blank' ? t.quiz.fillBlank : correct > 1 ? t.quiz.selectAll : t.quiz.selectOne}
        </p>
        <p className="question-prompt preview-prompt" lang="en">{prompt ? (draft.type === 'fill_blank' ? <BlankedPrompt prompt={prompt} /> : prompt) : t.authoring.previewEmpty}</p>
        <QuestionImageView image={image} member />
        {isTextType(draft.type) ? (
          <p className="preview-number">
            <CheckCircleIcon />
            <span lang="en">{accepted.length ? acceptedText(accepted) : t.authoring.previewNoAccepted}</span>
          </p>
        ) : draft.type === 'ordering' ? (
          // #103: the items in the right order; players get them shuffled.
          items.length ? (
            <ol className="answer-list">
              {items.map((item, index) => (
                <li key={index}>
                  <span className="answer answer-correct">
                    <span className="answer-marker" aria-hidden="true">{index + 1}</span>
                    <span className="answer-text" lang="en">{item}</span>
                  </span>
                </li>
              ))}
            </ol>
          ) : <p className="preview-number">{t.authoring.previewNoItems}</p>
        ) : draft.type === 'matching' ? (
          // #104: each item with its match; players get both sides shuffled.
          pairs.length ? (
            <ol className="answer-list">
              {pairs.map((pair, index) => (
                <li key={index}>
                  <span className="answer answer-correct">
                    <span className="answer-marker" aria-hidden="true">{choiceLetter(index)}</span>
                    <span className="answer-text" lang="en">{pairsText([{ left: pair.left || '—', right: pair.right || '—' }])}</span>
                  </span>
                </li>
              ))}
            </ol>
          ) : <p className="preview-number">{t.authoring.previewNoPairs}</p>
        ) : draft.type === 'numeric' ? (
          <p className="preview-number">
            <CheckCircleIcon />
            {answer === null || tolerance === null ? t.authoring.previewNoNumber : numericKeyText({ answer, tolerance }, draft.numericUnit.trim())}
          </p>
        ) : (
          <ol className="answer-list">
            {choices.map((choice, index) => {
              const shown = choiceText(draft.type, choice.text);
              return (
                <li key={index}>
                  <span className={`answer ${choice.isCorrect ? 'answer-correct' : 'answer-muted'}`}>
                    <span className="answer-marker" aria-hidden="true">{choiceLetter(index)}</span>
                    <span className="answer-text" lang={shown.lang}>{shown.text.trim() || '—'}</span>
                    {choice.isCorrect && <span className="answer-state answer-state-correct"><CheckCircleIcon />{t.authoring.correctAnswer}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <Explanation text={draft.explanation} sourceUrl={isWebUrl(draft.sourceUrl.trim()) ? draft.sourceUrl.trim() : ''} />
        <div className="quiz-actions">
          <span className="quiz-credit">{credit.trim() ? formatTranslation(t.quiz.submittedBy, { author: credit.trim() }) : t.quiz.allianceArchive}</span>
        </div>
      </div>
    </section>
  );
}

/** A new question, or one being changed, with the guidelines and the live preview. */
function QuestionForm({ member, categories, question, onDone, onBack }: {
  member: MemberSession;
  categories: PublicCategory[];
  /** null for a new question. */
  question: MemberQuestion | null;
  onDone(question: MemberQuestion, message: string, notices: FieldError[]): void;
  onBack(): void;
}) {
  const { t, decimal, number } = useI18n();
  const heading = useViewHeading(question ? `edit:${question.id}` : 'new-question');
  const withCredit = canChangeCredit(member.role);
  const ownCredit = defaultCredit(member.displayName, questionLimits.authorCredit.max) ?? '';
  const [draft, setDraft] = useState<QuestionDraft>(() => (question ? draftFromQuestion(question, decimal) : emptyDraft('', ownCredit)));
  const [errors, setErrors] = useState(noFormErrors);
  const [busy, setBusy] = useState(false);
  const maySubmit = question === null || allowedQuestionActions(member, question).includes('submit');
  const labels: Record<string, string> = {
    ...Object.fromEntries(draft.choices.map((_, index) => [`choices.${index}`, formatTranslation(t.authoring.answerLabel, { letter: choiceLetter(index) })])),
    ...Object.fromEntries(draft.acceptedAnswers.map((_, index) => [`acceptedAnswers.${index}`, formatTranslation(t.authoring.acceptedLabel, { number: number(index + 1) })])),
    ...Object.fromEntries(draft.items.map((_, index) => [`items.${index}`, formatTranslation(t.authoring.itemLabel, { number: number(index + 1) })])),
    ...Object.fromEntries(draft.pairs.flatMap((_, index) => [
      [`pairs.${index}.left`, formatTranslation(t.authoring.itemLabel, { number: number(index + 1) })],
      [`pairs.${index}.right`, formatTranslation(t.authoring.pairMatchLabel, { number: number(index + 1) })],
    ])),
  };
  // #102: "Try an answer" shows whether an answer would count, by the rules the server grades with.
  const [tryText, setTryText] = useState('');
  const tried = tryText.trim() ? matchingAnswer(tryText, draft.acceptedAnswers.filter((text) => text.trim())) : null;
  const promptNotice = questionNotices(draft).find((notice) => notice.field === 'prompt');
  const categoryName = categories.find((category) => category.id === draft.categoryId)?.name ?? '';

  const change = (update: Partial<QuestionDraft>) => setDraft((current) => ({ ...current, ...update }));
  const changeAccepted = (index: number, text: string) => setDraft((current) => ({
    ...current,
    acceptedAnswers: current.acceptedAnswers.map((answer, position) => (position === index ? text : answer)),
  }));
  const changeItem = (index: number, text: string) => setDraft((current) => ({
    ...current,
    items: current.items.map((item, position) => (position === index ? text : item)),
  }));
  const changePair = (index: number, update: Partial<QuestionDraft['pairs'][number]>) => setDraft((current) => ({
    ...current,
    pairs: current.pairs.map((pair, position) => (position === index ? { ...pair, ...update } : pair)),
  }));
  const changeChoice = (index: number, update: Partial<QuestionDraft['choices'][number]>) => setDraft((current) => ({
    ...current,
    choices: current.choices.map((choice, position) => (position === index ? { ...choice, ...update } : choice)),
  }));

  async function save(submit: boolean) {
    const problems = draftErrors(draft, withCredit, decimal);
    setErrors(formErrors(problems, t, labels));
    if (problems.length) return;
    setBusy(true);
    try {
      const body = draftBody(draft, withCredit, decimal);
      let result = question ? await replaceQuestion(question.id, question.version, body) : await createQuestion(body);
      let message = question ? t.authoring.saved : t.authoring.created;
      if (submit) {
        result = { ...result, question: await changeQuestionStatus(result.question.id, result.question.version, 'submit') };
        message = t.authoring.submitted;
      }
      onDone(result.question, message, result.notices);
    } catch (cause) {
      setErrors(formErrors(cause, t, labels));
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void save(false);
  }

  return (
    <section className="player-section" aria-labelledby="question-form-title">
      <div className="quiz-bar">
        <button className="button button-secondary button-with-icon" type="button" onClick={onBack}><ArrowLeftIcon />{t.authoring.back}</button>
      </div>
      <div className="section-heading">
        <div>
          <p className="eyebrow">{t.authoring.eyebrow}</p>
          <h1 id="question-form-title" ref={heading} tabIndex={-1}>{question ? t.authoring.editTitle : t.authoring.newTitle}</h1>
        </div>
        {question && <StatusBadge status={question.status} />}
      </div>
      {question?.reviewNote && (
        <div className="question-note">
          <strong>{t.authoring.reviewNote}</strong>
          <p lang="en">{question.reviewNote}</p>
        </div>
      )}
      {question?.status === 'approved' && <p className="admin-notice">{t.authoring.approvedNotice}</p>}
      <div className="question-workspace">
        <div className="question-form-column">
          {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
          <form className="stack-form question-form" noValidate onSubmit={onSubmit}>
            <SelectField label={t.fields.categoryId} value={draft.categoryId} onChange={(event) => change({ categoryId: event.target.value })} required error={errors.fields.categoryId}>
              <option value="">{t.authoring.chooseCategory}</option>
              {categories.map((category) => <option key={category.id} value={category.id} lang="en">{category.name}</option>)}
            </SelectField>
            <TextAreaField
              label={t.fields.prompt}
              value={draft.prompt}
              rows={3}
              lang="en"
              onChange={(event) => change({ prompt: event.target.value })}
              required
              help={promptNotice
                ? formatTranslation(t.fieldErrors.too_many_words, { field: t.fields.prompt, max: questionLimits.promptWords, count: promptNotice.params?.count ?? 0 })
                : draft.type === 'fill_blank' ? t.authoring.blankHelp : t.authoring.promptHelp}
              error={errors.fields.prompt}
            />
            <fieldset className="question-type">
              <legend>{t.fields.type}</legend>
              <div className="question-type-options">
                {AVAILABLE_QUESTION_TYPES.map((type) => (
                  <label key={type} className="check-field">
                    <input type="radio" name="question-type" value={type} checked={draft.type === type} onChange={() => change({ type: type as QuestionType })} />
                    {t.authoring.types[type as keyof typeof t.authoring.types]}
                  </label>
                ))}
              </div>
              {errors.fields.type && <p className="field-error">{errors.fields.type}</p>}
            </fieldset>
            {draft.type === 'true_false' && (
              <fieldset className="question-choices">
                <legend>{t.fields.isTrue}</legend>
                <p className="field-help">{t.authoring.trueFalseHelp}</p>
                {errors.fields.isTrue && <p className="field-error">{errors.fields.isTrue}</p>}
                <div className="question-type-options">
                  {[true, false].map((value) => (
                    <label key={String(value)} className="check-field">
                      <input type="radio" name="question-is-true" checked={draft.isTrue === value} onChange={() => change({ isTrue: value })} />
                      {value ? t.quiz.trueLabel : t.quiz.falseLabel}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {draft.type === 'numeric' && (
              <fieldset className="question-choices">
                <legend>{t.authoring.numericTitle}</legend>
                <TextField
                  label={t.fields['numeric.answer']}
                  value={draft.numericAnswer}
                  inputMode="decimal"
                  autoComplete="off"
                  onChange={(event) => change({ numericAnswer: event.target.value })}
                  required
                  help={formatTranslation(t.quiz.numberHelp, { separator: decimal })}
                  error={errors.fields['numeric.answer']}
                />
                <TextField
                  label={t.fields['numeric.tolerance']}
                  value={draft.numericTolerance}
                  inputMode="decimal"
                  autoComplete="off"
                  onChange={(event) => change({ numericTolerance: event.target.value })}
                  help={t.authoring.numericToleranceHelp}
                  error={errors.fields['numeric.tolerance']}
                />
                <TextField
                  label={t.fields['numeric.unit']}
                  value={draft.numericUnit}
                  lang="en"
                  maxLength={questionLimits.unit.max}
                  autoComplete="off"
                  onChange={(event) => change({ numericUnit: event.target.value })}
                  help={t.authoring.numericUnitHelp}
                  error={errors.fields['numeric.unit']}
                />
              </fieldset>
            )}
            {isTextType(draft.type) && (
              <fieldset className="question-choices">
                <legend>{t.fields.acceptedAnswers}</legend>
                <p className="field-help">{t.authoring.acceptedHelp}</p>
                {errors.fields.acceptedAnswers && <p className="field-error">{errors.fields.acceptedAnswers}</p>}
                <ol className="question-choice-list">
                  {draft.acceptedAnswers.map((answer, index) => {
                    const label = formatTranslation(t.authoring.acceptedLabel, { number: number(index + 1) });
                    return (
                      <li key={index} className="question-choice">
                        <TextField
                          label={label}
                          value={answer}
                          lang="en"
                          autoComplete="off"
                          maxLength={questionLimits.choiceText.max * 2}
                          onChange={(event) => changeAccepted(index, event.target.value)}
                          required={index === 0}
                          error={errors.fields[`acceptedAnswers.${index}`]}
                        />
                        {canRemoveAcceptedAnswer(draft) && (
                          <div className="question-choice-actions">
                            <button
                              className="button button-secondary button-icon"
                              type="button"
                              aria-label={formatTranslation(t.authoring.removeAccepted, { number: number(index + 1) })}
                              title={formatTranslation(t.authoring.removeAccepted, { number: number(index + 1) })}
                              onClick={() => change({ acceptedAnswers: draft.acceptedAnswers.filter((_, position) => position !== index) })}
                            >
                              <TrashIcon />
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
                {canAddAcceptedAnswer(draft) && (
                  <div className="form-actions">
                    <button className="button button-secondary button-with-icon" type="button" onClick={() => change({ acceptedAnswers: [...draft.acceptedAnswers, ''] })}>
                      <PlusIcon />{t.authoring.addAccepted}
                    </button>
                  </div>
                )}
                <div className="answer-try">
                  <TextField
                    label={t.authoring.tryLabel}
                    value={tryText}
                    lang="en"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={questionLimits.choiceText.max}
                    help={t.authoring.tryHelp}
                    onChange={(event) => setTryText(event.target.value)}
                  />
                  <p className="answer-try-result" role="status">
                    {tryText.trim() && (tried !== null
                      ? <span className="answer-state answer-state-correct"><CheckCircleIcon />{formatTranslation(t.authoring.tryAccepted, { answer: tried })}</span>
                      : <span className="answer-state answer-state-wrong"><XCircleIcon />{t.authoring.tryRejected}</span>)}
                  </p>
                </div>
              </fieldset>
            )}
            {draft.type === 'ordering' && (
              <fieldset className="question-choices">
                <legend>{t.fields.items}</legend>
                <p className="field-help">{t.authoring.itemsHelp}</p>
                {errors.fields.items && <p className="field-error">{errors.fields.items}</p>}
                <ol className="question-choice-list">
                  {draft.items.map((item, index) => {
                    const label = formatTranslation(t.authoring.itemLabel, { number: number(index + 1) });
                    return (
                      <li key={index} className="question-choice">
                        <TextField
                          label={label}
                          value={item}
                          lang="en"
                          autoComplete="off"
                          maxLength={questionLimits.choiceText.max * 2}
                          onChange={(event) => changeItem(index, event.target.value)}
                          required
                          error={errors.fields[`items.${index}`]}
                        />
                        <div className="question-choice-actions">
                          <button
                            className="button button-secondary button-icon"
                            type="button"
                            disabled={index === 0}
                            aria-label={formatTranslation(t.authoring.moveItemUp, { number: number(index + 1) })}
                            title={formatTranslation(t.authoring.moveItemUp, { number: number(index + 1) })}
                            onClick={() => change({ items: moveInList(draft.items, index, index - 1) })}
                          >
                            <ArrowUpIcon />
                          </button>
                          <button
                            className="button button-secondary button-icon"
                            type="button"
                            disabled={index === draft.items.length - 1}
                            aria-label={formatTranslation(t.authoring.moveItemDown, { number: number(index + 1) })}
                            title={formatTranslation(t.authoring.moveItemDown, { number: number(index + 1) })}
                            onClick={() => change({ items: moveInList(draft.items, index, index + 1) })}
                          >
                            <ArrowDownIcon />
                          </button>
                          {canRemoveItem(draft) && (
                            <button
                              className="button button-secondary button-icon"
                              type="button"
                              aria-label={formatTranslation(t.authoring.removeItem, { number: number(index + 1) })}
                              title={formatTranslation(t.authoring.removeItem, { number: number(index + 1) })}
                              onClick={() => change({ items: draft.items.filter((_, position) => position !== index) })}
                            >
                              <TrashIcon />
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
                {canAddItem(draft) && (
                  <div className="form-actions">
                    <button className="button button-secondary button-with-icon" type="button" onClick={() => change({ items: [...draft.items, ''] })}>
                      <PlusIcon />{t.authoring.addItem}
                    </button>
                  </div>
                )}
              </fieldset>
            )}
            {draft.type === 'matching' && (
              <fieldset className="question-choices">
                <legend>{t.fields.pairs}</legend>
                <p className="field-help">{t.authoring.pairsHelp}</p>
                {errors.fields.pairs && <p className="field-error">{errors.fields.pairs}</p>}
                <ol className="question-choice-list">
                  {draft.pairs.map((pair, index) => (
                    <li key={index} className="question-choice question-pair">
                      <TextField
                        label={formatTranslation(t.authoring.itemLabel, { number: number(index + 1) })}
                        value={pair.left}
                        lang="en"
                        autoComplete="off"
                        maxLength={questionLimits.choiceText.max * 2}
                        onChange={(event) => changePair(index, { left: event.target.value })}
                        required
                        error={errors.fields[`pairs.${index}.left`]}
                      />
                      <TextField
                        label={formatTranslation(t.authoring.pairMatchLabel, { number: number(index + 1) })}
                        value={pair.right}
                        lang="en"
                        autoComplete="off"
                        maxLength={questionLimits.choiceText.max * 2}
                        onChange={(event) => changePair(index, { right: event.target.value })}
                        required
                        error={errors.fields[`pairs.${index}.right`]}
                      />
                      {canRemovePair(draft) && (
                        <div className="question-choice-actions">
                          <button
                            className="button button-secondary button-icon"
                            type="button"
                            aria-label={formatTranslation(t.authoring.removePair, { number: number(index + 1) })}
                            title={formatTranslation(t.authoring.removePair, { number: number(index + 1) })}
                            onClick={() => change({ pairs: draft.pairs.filter((_, position) => position !== index) })}
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
                {canAddPair(draft) && (
                  <div className="form-actions">
                    <button className="button button-secondary button-with-icon" type="button" onClick={() => change({ pairs: [...draft.pairs, { left: '', right: '' }] })}>
                      <PlusIcon />{t.authoring.addPair}
                    </button>
                  </div>
                )}
              </fieldset>
            )}
            {draft.type === 'choice' && <fieldset className="question-choices">
              <legend>{t.fields.choices}</legend>
              <p className="field-help" id="question-choices-help">{t.authoring.answersHelp}</p>
              {errors.fields.choices && <p className="field-error">{errors.fields.choices}</p>}
              <ol className="question-choice-list">
                {draft.choices.map((choice, index) => {
                  const letter = choiceLetter(index);
                  return (
                    <li key={index} className="question-choice">
                      <TextField
                        label={formatTranslation(t.authoring.answerLabel, { letter })}
                        value={choice.text}
                        lang="en"
                        onChange={(event) => changeChoice(index, { text: event.target.value })}
                        required
                        error={errors.fields[`choices.${index}`]}
                      />
                      <div className="question-choice-actions">
                        <label className="check-field">
                          <input type="checkbox" checked={choice.isCorrect} onChange={(event) => changeChoice(index, { isCorrect: event.target.checked })} aria-label={formatTranslation(t.authoring.correctLabel, { letter })} />
                          {t.authoring.correct}
                        </label>
                        {canRemoveChoice(draft) && (
                          <button
                            className="button button-secondary button-icon"
                            type="button"
                            aria-label={formatTranslation(t.authoring.removeAnswer, { letter })}
                            title={formatTranslation(t.authoring.removeAnswer, { letter })}
                            onClick={() => change({ choices: draft.choices.filter((_, position) => position !== index) })}
                          >
                            <TrashIcon />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
              {canAddChoice(draft) && (
                <div className="form-actions">
                  <button className="button button-secondary button-with-icon" type="button" onClick={() => change({ choices: [...draft.choices, { text: '', isCorrect: false }] })}>
                    <PlusIcon />{t.authoring.addAnswer}
                  </button>
                </div>
              )}
            </fieldset>}
            <TextAreaField
              label={t.fields.explanation}
              value={draft.explanation}
              rows={4}
              lang="en"
              onChange={(event) => change({ explanation: event.target.value })}
              help={[
                t.authoring.explanationHelp,
                draft.explanation.trim() ? '' : t.authoring.explanationMissing,
                // Counted as the server counts it: trailing whitespace left out.
                formatTranslation(t.authoring.explanationCount, { count: number(codePointCount(explanationText(draft.explanation))), max: number(questionLimits.explanation.max) }),
              ].filter(Boolean).join(' ')}
              error={errors.fields.explanation}
            />
            <TextField
              label={t.fields.sourceUrl}
              type="url"
              value={draft.sourceUrl}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => change({ sourceUrl: event.target.value })}
              help={t.authoring.sourceUrlHelp}
              error={errors.fields.sourceUrl}
            />
            {withCredit ? (
              <TextField label={t.fields.authorCredit} value={draft.authorCredit} onChange={(event) => change({ authorCredit: event.target.value })} help={t.authoring.creditHelp} error={errors.fields.authorCredit} />
            ) : (
              <p className="field-help">{formatTranslation(t.authoring.creditFixed, { name: (question ? question.authorCredit : ownCredit) || '—' })}</p>
            )}
            {!question && <p className="field-help">{t.authoring.imageLater}</p>}
            <div className="form-actions">
              <button className="button button-primary" type="submit" disabled={busy}>{busy ? t.authoring.saving : question ? t.authoring.saveChanges : t.authoring.save}</button>
              {maySubmit && (
                <button className="button button-secondary button-with-icon" type="button" disabled={busy} onClick={() => void save(true)}><SendIcon />{t.authoring.saveSubmit}</button>
              )}
            </div>
          </form>
        </div>
        <div className="question-side-column">
          <QuestionPreview draft={draft} credit={withCredit ? draft.authorCredit : (question ? question.authorCredit ?? '' : ownCredit)} categoryName={categoryName} image={question?.image ?? null} />
          <Guidelines />
        </div>
      </div>
    </section>
  );
}

/** A Moderator's reason for rejecting a question; the author sees it. */
function RejectDialog({ question, onRejected, onCancel }: { question: MemberQuestion; onRejected(question: MemberQuestion): void; onCancel(): void }) {
  const { t } = useI18n();
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState(noFormErrors);
  const [busy, setBusy] = useState(false);
  const id = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problems = errorsOf(reviewNoteError(note));
    setErrors(formErrors(problems, t));
    if (problems.length) return;
    setBusy(true);
    try {
      onRejected(await rejectQuestion(question.id, question.version, note));
    } catch (cause) {
      setErrors(formErrors(cause, t));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={t.authoring.rejectTitle}
      description={t.authoring.rejectText}
      onClose={() => { if (!busy) onCancel(); }}
      footer={(
        <>
          <button className="button button-danger" type="submit" form={id} disabled={busy}>{t.authoring.rejectConfirm}</button>
          <button className="button button-secondary" type="button" disabled={busy} onClick={onCancel}>{t.common.cancel}</button>
        </>
      )}
    >
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      <form id={id} className="stack-form" noValidate onSubmit={(event) => void submit(event)}>
        <TextAreaField label={t.fields.reviewNote} value={note} rows={4} lang="en" onChange={(event) => setNote(event.target.value)} required error={errors.fields.reviewNote} />
      </form>
    </Dialog>
  );
}

const actionIcons: Partial<Record<QuestionAction, typeof PencilIcon>> = {
  edit: PencilIcon, submit: SendIcon, approve: CheckCircleIcon, reject: XCircleIcon, unpublish: RotateCcwIcon, delete: TrashIcon,
};

/** One question in a list: its text, answers, status, note and the member's actions. */
function QuestionCard({ question, member, categoryName, showAuthor, openAction, imageOpen, onAction, onImage }: {
  question: MemberQuestion;
  /** The action whose dialog is open for this question, if any. */
  openAction: QuestionAction | null;
  /** Whether its image dialog is open (#108). */
  imageOpen: boolean;
  member: MemberSession;
  categoryName: string;
  showAuthor: boolean;
  onAction(action: QuestionAction): void;
  onImage(): void;
}) {
  const { t } = useI18n();
  const id = useId();
  const choiceText = useChoiceText();
  const numericKeyText = useNumericKeyText();
  const acceptedText = useAcceptedText();
  const actions = allowedQuestionActions(member, question);
  // #101: a True/False question shows its two answers, a Numeric one its answer and range.
  const choices = question.type === 'true_false'
    ? [{ id: 'true', text: 'True', isCorrect: question.isTrue === true }, { id: 'false', text: 'False', isCorrect: question.isTrue === false }]
    : question.choices;
  return (
    <article className="question-card" aria-labelledby={`${id}-prompt`}>
      <div className="question-card-meta">
        <StatusBadge status={question.status} />
        <span lang="en">{categoryName}</span>
        {showAuthor && <span>{question.createdByName ? formatTranslation(t.authoring.writtenBy, { name: question.createdByName }) : t.authoring.noAuthor}</span>}
      </div>
      <p className="question-card-type">{t.authoring.types[question.type as keyof typeof t.authoring.types] ?? question.type}</p>
      <h2 id={`${id}-prompt`} className="question-card-prompt" lang="en">{question.type === 'fill_blank' ? <BlankedPrompt prompt={question.prompt} /> : question.prompt}</h2>
      <QuestionImageView image={question.image} member small />
      {isTextType(question.type) ? (
        <p className="question-card-number" lang="en">{acceptedText(question.acceptedAnswers)}</p>
      ) : question.type === 'ordering' ? (
        <ol className="question-card-answers" aria-label={t.authoring.rightOrder}>
          {question.items.map((item, index) => (
            <li key={index}>
              <span aria-hidden="true">{index + 1}</span>
              <span lang="en">{item}</span>
            </li>
          ))}
        </ol>
      ) : question.type === 'matching' ? (
        <ol className="question-card-answers" aria-label={t.authoring.rightPairs}>
          {question.pairs.map((pair, index) => (
            <li key={index}>
              <span aria-hidden="true">{choiceLetter(index)}</span>
              <span lang="en">{pairsText([pair])}</span>
            </li>
          ))}
        </ol>
      ) : question.numeric ? (
        <p className="question-card-number">{numericKeyText(question.numeric, question.numeric.unit)}</p>
      ) : (
        <ol className="question-card-answers">
          {choices.map((choice, index) => {
            const shown = choiceText(question.type, choice.text);
            return (
              <li key={choice.id}>
                <span aria-hidden="true">{choiceLetter(index)}</span>
                <span lang={shown.lang}>{shown.text}</span>
                {choice.isCorrect && <span className="answer-state answer-state-correct"><CheckCircleIcon />{t.authoring.correctAnswer}</span>}
              </li>
            );
          })}
        </ol>
      )}
      {question.explanation.trim() || question.sourceUrl
        ? <Explanation text={question.explanation} sourceUrl={question.sourceUrl} />
        : <p className="question-card-hint">{t.authoring.noExplanation}</p>}
      {question.reviewNote && (
        <div className="question-note">
          <strong>{t.authoring.reviewNote}</strong>
          <p lang="en">{question.reviewNote}</p>
        </div>
      )}
      {actions.length > 0 && (
        <div className="form-actions" role="group" aria-label={formatTranslation(t.authoring.actionsLabel, { prompt: question.prompt })}>
          {actions.map((action) => {
            const Icon = actionIcons[action]!;
            const primary = action === 'approve' || action === 'submit';
            const danger = action === 'delete' || action === 'reject';
            const button = (
              <button
                key={action}
                className={`button ${primary ? 'button-primary' : danger ? 'button-danger' : 'button-secondary'} button-with-icon`}
                type="button"
                onClick={() => onAction(action)}
                {...(danger ? { 'aria-haspopup': 'dialog' as const, 'aria-expanded': openAction === action } : {})}
              >
                <Icon />{t.authoring.actions[action]}
              </button>
            );
            // #108: whoever may change the question may change its image.
            return action !== 'edit' ? button : [
              button,
              <button key="image" className="button button-secondary button-with-icon" type="button" aria-haspopup="dialog" aria-expanded={imageOpen} onClick={onImage}>
                <ImageIcon />{t.authoring.imageAction}
              </button>,
            ];
          })}
        </div>
      )}
    </article>
  );
}

/**
 * A question's image and its alt text (#108): a new file replaces the
 * current image; without one, only the alt text changes. There is no preview
 * of a chosen file (the CSP's `img-src` is `'self'`), only of the current image.
 */
function QuestionImageDialog({ question, maxImageBytes, onSaved, onClose }: {
  question: MemberQuestion;
  maxImageBytes: number;
  onSaved(message: string): void;
  onClose(): void;
}) {
  const { t, number } = useI18n();
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState(question.image?.alt ?? '');
  const [errors, setErrors] = useState(noFormErrors);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // FE-6: the server's own checks first; it checks the file's contents again.
    const problems = errorsOf(
      file ? imageFileError(file, maxImageBytes) : question.image ? null : imageFileError({ size: 0, type: '' }, maxImageBytes),
      imageAltError(alt),
    );
    setErrors(formErrors(problems, t));
    if (problems.length) return;
    setBusy(true);
    try {
      await setQuestionImage(question.id, question.version, file, alt);
      onSaved(t.authoring.imageSaved);
    } catch (cause) {
      setErrors(formErrors(cause, t));
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await removeQuestionImage(question.id, question.version);
      onSaved(t.authoring.imageRemoved);
    } catch (cause) {
      setConfirmRemove(false);
      setErrors(formErrors(cause, t));
      setBusy(false);
    }
  }

  // The confirmation replaces the form, so opening it forgets the chosen file: a file no longer shown must never be uploaded.
  if (confirmRemove) {
    return (
      <ConfirmDialog
        title={t.authoring.removeImageTitle}
        description={t.authoring.removeImageText}
        confirmLabel={t.authoring.removeImage}
        danger
        busy={busy}
        onConfirm={() => void remove()}
        onCancel={() => setConfirmRemove(false)}
      />
    );
  }

  return (
    <Dialog
      title={t.authoring.imageTitle}
      eyebrow={t.authoring.eyebrow}
      onClose={() => { if (!busy) onClose(); }}
      footer={(
        <>
          <button className="button button-primary" type="submit" form={id} disabled={busy}>{busy ? t.authoring.saving : t.authoring.saveImage}</button>
          {question.image && (
            <button className="button button-danger" type="button" disabled={busy} onClick={() => { setFile(null); setConfirmRemove(true); }}>{t.authoring.removeImage}</button>
          )}
          <button className="button button-secondary" type="button" disabled={busy} onClick={onClose}>{t.common.cancel}</button>
        </>
      )}
    >
      <p className="question-card-prompt" lang="en">{question.type === 'fill_blank' ? <BlankedPrompt prompt={question.prompt} /> : question.prompt}</p>
      <p className="field-help">{t.authoring.imageRanked}</p>
      {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
      <form id={id} className="stack-form" noValidate onSubmit={(event) => void submit(event)}>
        <TextField
          label={t.fields.image}
          type="file"
          accept={IMAGE_TYPES.join(',')}
          required={!question.image}
          help={formatTranslation(question.image ? t.authoring.imageReplaceHelp : t.authoring.imageHelp, { size: number(megabytes(maxImageBytes)) })}
          error={errors.fields.image}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <TextAreaField
          label={t.fields.alt}
          value={alt}
          rows={2}
          lang="en"
          maxLength={imageLimits.alt.max * 2}
          required
          help={t.authoring.imageAltHelp}
          error={errors.fields.alt}
          onChange={(event) => setAlt(event.target.value)}
        />
        {question.image ? (
          <figure className="cover-preview">
            <img className="question-image-current" src={memberImageUrl(question.image.imageId)} alt={question.image.alt} lang="en" />
            <figcaption>{t.authoring.imageCurrent}</figcaption>
          </figure>
        ) : <p className="empty-note">{t.authoring.noImage}</p>}
      </form>
    </Dialog>
  );
}

const statusFilters: (MemberQuestionStatus | '')[] = ['', 'draft', 'pending', 'approved', 'rejected'];

export function QuestionWorkshop({ mode, member, categories, maxImageBytes, onChanged }: {
  mode: Mode;
  member: MemberSession;
  categories: PublicCategory[];
  /** `uploads.maxImageBytes`, for the image dialog's own check (#108). */
  maxImageBytes: number;
  /** After every change, so the header's review count can follow. */
  onChanged(): void;
}) {
  const { t, error, number } = useI18n();
  const moderator = roleAtLeast(member.role, 'Moderator');
  const heading = useViewHeading(`workshop:${mode}`);
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [statusFilter, setStatusFilter] = useState<MemberQuestionStatus | ''>('');
  const [everyone, setEveryone] = useState(false);
  // #73: the text search, applied a moment after typing stops or on Enter, and the category.
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => window.clearTimeout(timer);
  }, [searchInput]);
  const [editing, setEditing] = useState<MemberQuestion | 'new' | null>(null);
  const [rejecting, setRejecting] = useState<MemberQuestion | null>(null);
  const [deleting, setDeleting] = useState<MemberQuestion | null>(null);
  const [imaging, setImaging] = useState<MemberQuestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [notices, setNotices] = useState<string[]>([]);
  const [actionError, setActionError] = useState('');

  const filters = { q: search || undefined, categoryId: categoryFilter || undefined };
  const query = mode === 'review'
    ? { status: 'pending' as const, ...filters }
    : { status: statusFilter || undefined, mine: !(moderator && everyone), ...filters };
  const searching = Boolean(search || categoryFilter);
  function clearFilters() {
    setSearchInput('');
    setSearch('');
    setCategoryFilter('');
    if (mode !== 'review') setStatusFilter('');
  }
  const queryKey = JSON.stringify(query);

  const load = useCallback(async () => {
    setList({ status: 'loading' });
    try {
      const page = await listQuestions(JSON.parse(queryKey) as typeof query);
      setList({ status: 'ready', items: page.items, nextCursor: page.nextCursor, more: 'idle' });
    } catch (cause) {
      setList({ status: 'error', cause });
    }
  }, [queryKey]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    setEditing(null); setMessage(''); setNotices([]); setActionError('');
    setSearchInput(''); setSearch(''); setCategoryFilter('');
  }, [mode]);

  async function loadMore() {
    if (list.status !== 'ready' || !list.nextCursor) return;
    setList({ ...list, more: 'loading' });
    try {
      const page = await listQuestions({ ...query, cursor: list.nextCursor });
      setList({ status: 'ready', items: [...list.items, ...page.items], nextCursor: page.nextCursor, more: 'idle' });
    } catch (cause) {
      setList({ ...list, more: 'idle' });
      setActionError(error(cause));
    }
  }

  /** A notice of a saved question (API-2) in the reader's words. */
  const noticeText = (notice: FieldError) => (notice.code === 'duplicate'
    ? t.authoring.duplicateNotice
    : notice.code === 'recommended' && notice.field === 'explanation'
      ? t.authoring.explanationMissing
      : fieldErrorText(notice, t.fields[notice.field as keyof typeof t.fields] ?? notice.field, t));

  const categoryName = (id: string) => categories.find((category) => category.id === id)?.name ?? '';

  function done(text: string, noticeTexts: string[] = []) {
    setMessage(text);
    setNotices(noticeTexts);
    setActionError('');
    onChanged();
    void load();
  }

  async function act(question: MemberQuestion, action: QuestionAction) {
    setMessage('');
    setActionError('');
    if (action === 'edit') { setEditing(question); return; }
    if (action === 'reject') { setRejecting(question); return; }
    if (action === 'delete') { setDeleting(question); return; }
    setBusy(true);
    try {
      await changeQuestionStatus(question.id, question.version, action);
      done({ submit: t.authoring.submitted, approve: t.authoring.approved, unpublish: t.authoring.unpublished }[action]);
    } catch (cause) {
      setActionError(error(cause));
      void load();
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    try {
      await deleteQuestion(deleting.id, deleting.version);
      setDeleting(null);
      done(t.authoring.deleted);
    } catch (cause) {
      setDeleting(null);
      setActionError(error(cause));
      void load();
    } finally {
      setBusy(false);
    }
  }

  const statusLine = (
    <div role="status" className="workshop-status">
      {message && <p className="success-note">{message}</p>}
      {notices.length > 0 && (
        <div className="admin-notice">
          <strong>{t.authoring.noticesTitle}</strong>
          <ul>{notices.map((notice) => <li key={notice}>{notice}</li>)}</ul>
        </div>
      )}
    </div>
  );

  if (editing !== null) {
    return (
      <QuestionForm
        member={member}
        categories={categories}
        question={editing === 'new' ? null : editing}
        onBack={() => setEditing(null)}
        onDone={(_question, text, received) => { setEditing(null); done(text, received.map(noticeText)); }}
      />
    );
  }

  const review = mode === 'review';
  return (
    <section className="player-section" aria-labelledby="workshop-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{t.authoring.eyebrow}</p>
          <h1 id="workshop-title" ref={heading} tabIndex={-1}>{review ? t.authoring.reviewTitle : t.authoring.questionsTitle}</h1>
        </div>
        {!review && (
          <button className="button button-primary button-with-icon" type="button" onClick={() => { setMessage(''); setNotices([]); setEditing('new'); }}>
            <PlusIcon />{t.authoring.newQuestion}
          </button>
        )}
      </div>
      <p className="workshop-intro">{review ? t.authoring.reviewText : t.authoring.questionsText}</p>
      {statusLine}
      {actionError && <p className="error-note" role="alert">{actionError}</p>}
      <form className="workshop-filters" role="search" onSubmit={(event) => { event.preventDefault(); setSearch(searchInput.trim()); }}>
        <TextField
          type="search"
          label={t.authoring.searchLabel}
          value={searchInput}
          maxLength={300}
          autoComplete="off"
          onChange={(event) => setSearchInput(event.target.value)}
        />
        <SelectField label={t.fields.categoryId} value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
          <option value="">{t.authoring.allCategories}</option>
          {[...categories].sort((a, b) => a.name.localeCompare(b.name, 'en')).map((category) => <option key={category.id} value={category.id} lang="en">{category.name}</option>)}
        </SelectField>
        {!review && (
          <SelectField label={t.authoring.status} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as MemberQuestionStatus | '')}>
            {statusFilters.map((value) => <option key={value} value={value}>{value ? t.authoring.statuses[value] : t.authoring.allStatuses}</option>)}
          </SelectField>
        )}
        {!review && moderator && (
          <SelectField label={t.authoring.show} value={everyone ? 'all' : 'mine'} onChange={(event) => setEveryone(event.target.value === 'all')}>
            <option value="mine">{t.authoring.showMine}</option>
            <option value="all">{t.authoring.showAll}</option>
          </SelectField>
        )}
      </form>
      <p className="sr-only" role="status">
        {searching && list.status === 'ready' ? formatTranslation(t.authoring.shownCount, { count: number(list.items.length) }) : ''}
      </p>
      {list.status === 'loading' && <p className="loading-note" role="status">{t.authoring.loading}</p>}
      {list.status === 'error' && (
        <div role="alert">
          <p className="error-note">{error(list.cause)}</p>
          <button className="button button-secondary" type="button" onClick={() => void load()}>{t.common.retry}</button>
        </div>
      )}
      {list.status === 'ready' && (list.items.length === 0 ? (
        searching ? (
          <div className="workshop-empty">
            <p className="empty-note">{t.authoring.noMatches}</p>
            <button className="button button-secondary" type="button" onClick={clearFilters}>{t.authoring.clearFilters}</button>
          </div>
        ) : <p className="empty-note">{review ? t.authoring.reviewEmpty : statusFilter ? t.authoring.emptyFiltered : t.authoring.empty}</p>
      ) : (
        <ul className="question-list" aria-busy={busy}>
          {list.items.map((question) => (
            <li key={question.id}>
              <QuestionCard
                question={question}
                member={member}
                categoryName={categoryName(question.categoryId)}
                showAuthor={review || everyone}
                openAction={rejecting?.id === question.id ? 'reject' : deleting?.id === question.id ? 'delete' : null}
                imageOpen={imaging?.id === question.id}
                onAction={(action) => { if (!busy) void act(question, action); }}
                onImage={() => { if (!busy) { setMessage(''); setActionError(''); setImaging(question); } }}
              />
            </li>
          ))}
        </ul>
      ))}
      {list.status === 'ready' && list.nextCursor && (
        <div className="form-actions">
          <button className="button button-secondary" type="button" disabled={list.more === 'loading'} onClick={() => void loadMore()}>{list.more === 'loading' ? t.common.loading : t.authoring.loadMore}</button>
        </div>
      )}
      {rejecting && (
        <RejectDialog
          question={rejecting}
          onCancel={() => setRejecting(null)}
          onRejected={() => { setRejecting(null); done(t.authoring.rejected); }}
        />
      )}
      {imaging && (
        <QuestionImageDialog
          question={imaging}
          maxImageBytes={maxImageBytes}
          onClose={() => setImaging(null)}
          onSaved={(text) => { setImaging(null); done(text); }}
        />
      )}
      {review && <ReportsPanel onChanged={onChanged} />}
      {deleting && (
        <ConfirmDialog
          title={t.authoring.deleteTitle}
          description={t.authoring.deleteText}
          confirmLabel={t.authoring.deleteConfirm}
          danger
          busy={busy}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleting(null)}
        />
      )}
    </section>
  );
}
