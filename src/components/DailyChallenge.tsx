import { useCallback, useEffect, useState } from 'react';
import type { DailyAttempt, DailyQuestion, DailyStreak, MemberSession } from '../lib/api';
import { ApiError } from '../lib/client';
import { dailyGrid, dailyShare, type DailyOutcome } from '../lib/daily';
import { answerDaily, checkDailyAnswer, getDaily, getMemberDaily } from '../lib/playerApi';
import { scorePercent } from '../lib/quiz';
import { answerOf, choose, currentQuestion, isFinished, lockAnswer, matchItem, moveItem, nextQuestion, startSession, typeAnswer, type QuizSession } from '../lib/quizSession';
import { COMMON_TRANSLATIONS, formatTranslation } from '../translations';
import { useI18n } from './I18n';
import { ArrowRightIcon, LogInIcon, RefreshIcon } from './Icons';
import { AnswerReview, QuestionView, ScoreRing, ShareButton } from './QuizPlay';
import { useViewHeading } from './useViewHeading';

/** Today's challenge as loaded: a visitor's has no attempt and no streak. */
interface Daily {
  day: string;
  nextDayAt: string;
  questions: DailyQuestion[];
  attempt: DailyAttempt | null;
  streak: DailyStreak | null;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; cause: unknown }
  | { status: 'ready'; daily: Daily };

/** The questions still to play: all of them for a visitor or before the first answer, else the attempt's pending ones. */
function remaining(daily: Daily) {
  return daily.questions.filter((question) => !daily.attempt || daily.attempt.answers[question.position]?.status === 'pending');
}

/** A member's day, question by question, from the server's attempt. */
function attemptOutcomes(attempt: DailyAttempt): DailyOutcome[] {
  return attempt.answers.map((answer) => (answer.status === 'answered' ? (answer.correct ? 'correct' : 'wrong') : 'left_out'));
}

/** A visitor's day from the answers they locked; a withdrawn question is left out. */
function sessionOutcomes(session: QuizSession): DailyOutcome[] {
  return session.answers.map((answer) => (answer.outcome === 'withdrawn' ? 'left_out' : answer.outcome));
}

/**
 * The Daily Challenge at `?page=daily` (#110): the same questions for
 * everyone this UTC day. A visitor plays with each answer checked on the
 * server and nothing stored. A member's first answer starts their one attempt
 * of the day, every answer is final, and they continue where they left off;
 * a finished day shows its result and streak until the next one. Explanations
 * come with each check and in the review (#106).
 */
export function DailyChallenge({ member, onSignIn }: { member: MemberSession | null; onSignIn(): void }) {
  const { t, error, number, dateTime, decimal } = useI18n();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [session, setSession] = useState<QuizSession | null>(null);
  const [dayOver, setDayOver] = useState(false);
  const sessionOver = session !== null && isFinished(session);
  // A member's day is done when the server says so; a visitor's when they played every question.
  const done = state.status === 'ready' && (member ? Boolean(state.daily.attempt?.finished) : sessionOver);
  // Focus moves to each view's heading: the intro, the results, the day being over.
  const view = state.status !== 'ready' ? state.status
    : dayOver ? 'over'
      : session && !sessionOver ? 'playing'
        : done ? 'done' : 'intro';
  const heading = useViewHeading(`daily:${view}`);

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    setSession(null);
    setDayOver(false);
    try {
      const daily: Daily = member ? await getMemberDaily() : { ...(await getDaily()), attempt: null, streak: null };
      setState({ status: 'ready', daily });
    } catch (cause) {
      setState({ status: 'error', cause });
    }
  }, [member]);
  useEffect(() => { void load(); }, [load]);
  // The member played every question loaded, but their attempt still waits for one this page never had (the day's
  // questions changed before their first answer): reloading offers Continue today's challenge with it.
  const unfinished = member !== null && sessionOver && state.status === 'ready' && !state.daily.attempt?.finished;
  useEffect(() => {
    if (unfinished) void load();
  }, [unfinished, load]);

  if (state.status !== 'ready') {
    return (
      <section className="player-section daily" aria-labelledby="daily-heading">
        <p className="eyebrow">{t.daily.eyebrow}</p>
        <h1 id="daily-heading" ref={heading} tabIndex={-1}>{t.daily.title}</h1>
        {state.status === 'loading' && <p className="loading-note" role="status">{t.daily.loading}</p>}
        {state.status === 'error' && (
          <div role="alert">
            <p className="error-note">{error(state.cause)}</p>
            <button className="button button-secondary button-with-icon" type="button" onClick={() => void load()}><RefreshIcon />{t.common.retry}</button>
          </div>
        )}
      </section>
    );
  }

  const { daily } = state;

  async function lock(current: QuizSession) {
    const question = currentQuestion(current);
    const answer = answerOf(current, decimal);
    if (!question || current.locked || !answer) return;
    try {
      if (member) {
        const result = await answerDaily(daily.day, question.id, answer);
        const update = ({ attempt, streak }: { attempt: DailyAttempt | null; streak: DailyStreak | null }) => setState((now) => (
          now.status === 'ready' ? { status: 'ready', daily: { ...now.daily, attempt, streak } } : now));
        if (result !== 'withdrawn') update(result);
        // Withdrawn as it was answered: the server left it out, which may have finished the day; its attempt and
        // streak are read again, keeping this session for the review.
        if (result === 'withdrawn') {
          try {
            update(await getMemberDaily());
          } catch {
            // Reloaded once the session ends, when the attempt still looks open.
          }
        }
        // Locked only now, so View results waits for the attempt to be current.
        setSession((now) => (now && currentQuestion(now)?.id === question.id ? lockAnswer(now, answer, result === 'withdrawn' ? 'withdrawn' : result.check) : now));
      } else {
        const check = await checkDailyAnswer(daily.day, question.id, answer);
        setSession((now) => (now && currentQuestion(now)?.id === question.id ? lockAnswer(now, answer, check) : now));
      }
    } catch (cause) {
      // The day ended while playing: today's is a new challenge.
      if (cause instanceof ApiError && cause.code === 'daily_day_over') {
        setDayOver(true);
        return;
      }
      // Answered meanwhile in another tab: continue from what the server has.
      if (cause instanceof ApiError && cause.code === 'daily_answered') {
        await load();
        return;
      }
      throw cause;
    }
  }

  if (dayOver) {
    return (
      <section className="player-section daily" aria-labelledby="daily-heading">
        <p className="eyebrow">{t.daily.eyebrow}</p>
        <h1 id="daily-heading" ref={heading} tabIndex={-1}>{t.daily.title}</h1>
        <p role="alert">{t.daily.dayOver}</p>
        <button className="button button-primary button-with-icon" type="button" onClick={() => void load()}><RefreshIcon />{t.daily.startToday}</button>
      </section>
    );
  }

  if (session && !isFinished(session)) {
    const question = currentQuestion(session)!;
    const category = daily.questions.find((entry) => entry.id === question.id)!.category;
    return (
      <div className="daily-play">
        <p className="eyebrow">{t.daily.eyebrow}</p>
        <QuestionView
          category={category}
          session={session}
          reportable={Boolean(member)}
          onChoose={(choiceId, checked) => setSession((now) => now && choose(now, choiceId, checked))}
          onType={(text) => setSession((now) => now && typeAnswer(now, text))}
          onMove={(itemId, to) => setSession((now) => now && moveItem(now, itemId, to))}
          onMatch={(itemId, matchId) => setSession((now) => now && matchItem(now, itemId, matchId))}
          onLock={() => lock(session)}
          onNext={() => setSession((now) => now && nextQuestion(now))}
        />
      </div>
    );
  }

  if (done) {
    const outcomes = daily.attempt ? attemptOutcomes(daily.attempt) : sessionOutcomes(session!);
    const score = outcomes.filter((outcome) => outcome === 'correct').length;
    const total = outcomes.filter((outcome) => outcome !== 'left_out').length;
    const scoreText = { score: number(score), total: number(total) };
    return (
      <section className="results-panel daily-results" aria-labelledby="daily-heading">
        <ScoreRing score={score} total={total} percent={scorePercent(score, total)} />
        <div className="results-copy">
          <p className="eyebrow">{t.daily.eyebrow}</p>
          <h1 id="daily-heading" ref={heading} tabIndex={-1}>{t.daily.doneTitle}</h1>
          <p>{formatTranslation(t.daily.resultText, scoreText)}</p>
          <p className="daily-grid" role="img" aria-label={formatTranslation(t.daily.gridLabel, scoreText)}>{dailyGrid(outcomes)}</p>
          {daily.streak && <StreakNumbers streak={daily.streak} />}
          <p>{formatTranslation(t.daily.nextChallenge, { time: dateTime(daily.nextDayAt) })}</p>
          {!member && (
            <p>
              {t.daily.introVisitor}{' '}
              <button className="button button-secondary button-with-icon" type="button" onClick={onSignIn}><LogInIcon />{t.daily.signIn}</button>
            </p>
          )}
          <ShareButton summary={() => dailyShare({
            template: t.daily.shareText,
            streakTemplate: t.daily.shareStreak,
            product: COMMON_TRANSLATIONS.product,
            day: daily.day,
            outcomes,
            streak: daily.streak?.current ?? null,
            number,
            origin: window.location.origin,
          })} />
        </div>
        {session && <AnswerReview session={session} reportable={Boolean(member)} />}
      </section>
    );
  }

  const started = daily.attempt !== null;
  return (
    <section className="player-section daily" aria-labelledby="daily-heading">
      <p className="eyebrow">{t.daily.eyebrow}</p>
      <h1 id="daily-heading" ref={heading} tabIndex={-1}>{t.daily.title}</h1>
      {daily.questions.length === 0 ? <p className="player-empty">{t.daily.none}</p> : (
        <>
          <p>{formatTranslation(t.daily.intro, { count: number(daily.questions.length) })}</p>
          <p>{member ? t.daily.introMember : t.daily.introVisitor}</p>
          {daily.streak && <StreakNumbers streak={daily.streak} />}
          <div className="form-actions">
            <button className="button button-primary button-with-icon" type="button" onClick={() => setSession(startSession(remaining(daily)))}>
              {started ? t.daily.continue : t.daily.start}<ArrowRightIcon />
            </button>
            {!member && <button className="button button-secondary button-with-icon" type="button" onClick={onSignIn}><LogInIcon />{t.daily.signIn}</button>}
          </div>
          {started && daily.attempt && (
            <p className="daily-grid" role="img" aria-label={formatTranslation(t.daily.gridLabel, { score: number(daily.attempt.correctCount), total: number(daily.attempt.countedCount) })}>
              {dailyGrid(attemptOutcomes(daily.attempt).filter((_, index) => daily.attempt!.answers[index].status !== 'pending'))}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** A member's current and best streak (#110). */
export function StreakNumbers({ streak }: { streak: DailyStreak }) {
  const { t, number } = useI18n();
  return (
    <dl className="category-counts daily-streak">
      <div><dt>{t.daily.streakCurrent}</dt><dd>{number(streak.current)}</dd></div>
      <div><dt>{t.daily.streakBest}</dt><dd>{number(streak.best)}</dd></div>
    </dl>
  );
}

/** The member's Daily Challenge streak on My scores (#110); nothing while it is off. */
export function MyDailySummary() {
  const { t } = useI18n();
  const [mine, setMine] = useState<DailyStreak | null>(null);
  useEffect(() => {
    let current = true;
    getMemberDaily().then((loaded) => { if (current) setMine(loaded.streak); }, () => undefined);
    return () => { current = false; };
  }, []);
  if (!mine) return null;
  return (
    <section className="daily-summary" aria-labelledby="daily-summary-heading">
      <h2 id="daily-summary-heading" className="scores-heading">{t.daily.eyebrow}</h2>
      <StreakNumbers streak={mine} />
      <p className="field-help">{t.daily.scoresText}</p>
    </section>
  );
}
