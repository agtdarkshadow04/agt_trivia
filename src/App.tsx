import { useCallback, useEffect, useRef, useState } from 'react';
import type { CategoryStats, MemberSession, PublicCategory, PublicQuiz, PublicSettings, QuizLength } from './lib/api';
import { checkAnswer, getMemberSession, getMemberStats, getPublicSettings, getQuestionCounts, getQuiz, listCategories } from './lib/playerApi';
import { canAuthor } from './lib/questionRules';
import { answerOf, choose, currentQuestion, isFinished, isInProgress, lockAnswer, matchItem, moveItem, nextQuestion, startSession, typeAnswer, type QuizSession } from './lib/quizSession';
import { categoryParam, findCategory, pageParam, searchForPage, searchWithCategory, type Page } from './lib/routes';
import { COMMON_TRANSLATIONS, formatTranslation } from './translations';
import { CategoryList } from './components/CategoryList';
import { ConfirmDialog } from './components/Dialog';
import { useI18n } from './components/I18n';
import { RefreshIcon } from './components/Icons';
import { Layout } from './components/Layout';
import { SignIn } from './components/MemberAccount';
import { BackToCategories, LengthChoice, QuestionView, Results } from './components/QuizPlay';
import { QuestionWorkshop } from './components/QuestionWorkshop';
import { DailyChallenge } from './components/DailyChallenge';
import { RankedBoard } from './components/RankedBoard';
import { RankedPage } from './components/RankedPlay';
import { CategoryManager } from './components/CategoryManager';
import { Home } from './components/Home';
import { imageLimits } from './lib/validation';
import { SaveResult, ScoresPage } from './components/ScoreHistory';

type Data =
  | { status: 'loading' }
  | { status: 'error'; cause: unknown }
  | { status: 'ready'; settings: PublicSettings; categories: PublicCategory[] };

/** The quiz of the chosen category: none yet (choose a length), loading, failed, or being played. */
type Play =
  | null
  | { status: 'loading'; length: QuizLength }
  | { status: 'error'; length: QuizLength; cause: unknown }
  | { status: 'playing'; length: QuizLength; quiz: PublicQuiz; session: QuizSession };

/** A visible loading or error state with a retry (FE-5, A11Y-4). */
function LoadState({ message, cause, onRetry }: { message: string; cause?: unknown; onRetry?(): void }) {
  const { t, error } = useI18n();
  if (cause === undefined) {
    return <section className="status-panel" role="status"><span className="loader" aria-hidden="true" /><p>{message}</p></section>;
  }
  return (
    <section className="status-panel" role="alert">
      <p className="error-note">{error(cause)}</p>
      {onRetry && <button className="button button-primary button-with-icon" type="button" onClick={onRetry}><RefreshIcon />{t.common.retry}</button>}
    </section>
  );
}

/**
 * The player UI (#16), ported from 1.x: the categories, a quiz length, the
 * questions with feedback, and the results. The chosen category lives in the
 * address as `?category=<shortName>` (FE-4), so it can be shared and Back works.
 */
export function App() {
  const { t, number, decimal } = useI18n();
  const [data, setData] = useState<Data>({ status: 'loading' });
  const [search, setSearch] = useState(() => window.location.search);
  const [play, setPlay] = useState<Play>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // #17: the signed-in member; undefined until the session has been read.
  const [member, setMember] = useState<MemberSession | null | undefined>(undefined);
  const [status, setStatus] = useState('');
  // #19: the questions waiting for review, for a Moderator's header.
  const [reviewCount, setReviewCount] = useState<number | null>(null);
  // #67: where the player wanted to go while a quiz was in progress, until they confirm or keep playing.
  const [leaving, setLeaving] = useState<(() => void) | null>(null);

  // #66: a ranked run being played; leaving it asks first too.
  const [rankedActive, setRankedActive] = useState(false);
  // #67: a quiz with at least one locked answer and no results yet is lost by leaving it.
  const inProgress = (play?.status === 'playing' && isInProgress(play.session)) || rankedActive;
  const inProgressRef = useRef(inProgress);
  const searchRef = useRef(search);
  const leavingByBack = useRef(false);
  useEffect(() => { inProgressRef.current = inProgress; searchRef.current = search; });
  /** Runs `action` at once, or after the player confirms leaving the quiz in progress. */
  const guard = useCallback((action: () => void) => {
    if (inProgressRef.current) setLeaving(() => action);
    else action();
  }, []);
  // Reloading or closing the tab gets the browser's own prompt.
  useEffect(() => {
    if (!inProgress) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [inProgress]);

  useEffect(() => {
    getMemberSession().then(setMember, () => setMember(null));
  }, []);

  const load = useCallback(async () => {
    setData({ status: 'loading' });
    try {
      const [settings, categories] = await Promise.all([getPublicSettings(), listCategories()]);
      setData({ status: 'ready', settings, categories });
    } catch (cause) {
      setData({ status: 'error', cause });
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** After an approval or unpublishing the categories' question counts change; reload them quietly. */
  const reloadCategories = useCallback(async () => {
    try {
      const categories = await listCategories();
      setData((current) => (current.status === 'ready' ? { ...current, categories } : current));
    } catch {
      // The old counts stay until the next load.
    }
  }, []);

  /**
   * #109: the home page shows what the server has now (a newly featured or
   * playable category, Ranked mode turned on), so its buttons need the same
   * categories and settings; reloaded quietly with it, never throwing.
   */
  const refreshShared = useCallback(async () => {
    try {
      const [settings, categories] = await Promise.all([getPublicSettings(), listCategories()]);
      setData((current) => (current.status === 'ready' ? { status: 'ready', settings, categories } : current));
    } catch {
      // The old ones stay until the next load.
    }
  }, []);

  const memberId = member?.id ?? null;
  const memberRole = member?.role ?? null;
  const refreshCounts = useCallback(() => {
    if (memberRole !== 'Moderator') { setReviewCount(null); return; }
    // #46: open reports wait for a Moderator too.
    getQuestionCounts().then((counts) => setReviewCount((counts.reviewQueue ?? 0) + (counts.openReports ?? 0)), () => setReviewCount(null));
  }, [memberRole]);
  useEffect(() => { refreshCounts(); }, [refreshCounts, memberId]);

  // #69: a signed-in member's best per category, on the category cards and the length choice. A failed read only
  // leaves them out: it is extra information.
  const [stats, setStats] = useState<ReadonlyMap<string, CategoryStats> | null>(null);
  const refreshStats = useCallback(() => {
    if (!memberId) { setStats(null); return; }
    getMemberStats().then((list) => setStats(new Map(list.map((entry) => [entry.categoryId, entry]))), () => setStats(null));
  }, [memberId]);
  useEffect(() => { refreshStats(); }, [refreshStats]);

  // Back and Forward move between the list and the categories (FE-4). During a quiz in progress the quiz's entry is
  // put back and the player asked first; leaving goes back for real (#67).
  useEffect(() => {
    const follow = () => {
      if (inProgressRef.current && !leavingByBack.current) {
        window.history.pushState(null, '', `${window.location.pathname}${searchRef.current}`);
        setLeaving(() => () => { leavingByBack.current = true; window.history.back(); });
        return;
      }
      leavingByBack.current = false;
      setSearch(window.location.search); setPlay(null); setNotice(null); setStatus('');
    };
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, []);

  const siteTitle = data.status === 'ready' ? data.settings.siteTitle : COMMON_TRANSLATIONS.product;
  useEffect(() => { document.title = siteTitle; }, [siteTitle]);

  const page = pageParam(search);
  const code = page ? null : categoryParam(search);
  const category = data.status === 'ready' ? findCategory(data.categories, code) : null;
  const playable = category !== null && category.questionCount > 0;

  // FE-4: normalize a deep link: the category's own spelling, or the category list (#109) when it cannot be played.
  useEffect(() => {
    if (data.status !== 'ready' || code === null) return;
    const next = playable ? searchWithCategory(window.location.search, category.shortName) : searchForPage('play');
    if (next !== window.location.search) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${next}${window.location.hash}`);
      setSearch(next);
    }
    if (!playable) setNotice(formatTranslation(category ? t.quiz.emptyCategory : t.quiz.unknownCategory, { code }));
  }, [data, code, category, playable, t]);

  const go = useCallback((next: string) => {
    window.history.pushState(null, '', `${window.location.pathname}${next}`);
    setSearch(next);
    setPlay(null);
    setNotice(null);
  }, []);
  /** A category, or the category list (`?page=play`, #109) for null; a page such as the sign-in is left behind. Asks first during a quiz (#67). */
  const navigate = useCallback((shortName: string | null) => guard(() => { setStatus(''); go(shortName === null ? searchForPage('play') : searchWithCategory('', shortName)); }), [go, guard]);
  /** #109: the home page at `/`. */
  const goHome = useCallback(() => guard(() => { setStatus(''); go(''); }), [go, guard]);
  const openPage = useCallback((target: Page) => guard(() => { setStatus(''); go(searchForPage(target)); }), [go, guard]);

  // A signed-in member has nothing to do on the sign-in page, and only Editors and Moderators have question
  // pages (Moderators the review queue); anyone else goes back to the game (FE-4).
  const allowedPage = page === null || page === 'play' || member === undefined
    || (page === 'login' ? member === null
      : page === 'scores' ? member !== null
        : page === 'questions' ? member !== null && canAuthor(member.role)
          : page === 'ranked' ? member !== null && (data.status !== 'ready' || data.settings.ranked)
            : page === 'board' ? data.status !== 'ready' || data.settings.ranked
            : page === 'daily' ? data.status !== 'ready' || data.settings.daily
            : member?.role === 'Moderator');
  useEffect(() => {
    if (!allowedPage) {
      window.history.replaceState(window.history.state, '', window.location.pathname);
      setSearch('');
    }
  }, [allowedPage]);

  const startQuiz = useCallback(async (target: PublicCategory, length: QuizLength) => {
    setPlay({ status: 'loading', length });
    try {
      const quiz = await getQuiz(target.id, length);
      setPlay({ status: 'playing', length, quiz, session: startSession(quiz.questions) });
    } catch (cause) {
      setPlay({ status: 'error', length, cause });
    }
  }, []);

  const update = (change: (session: QuizSession) => QuizSession) => setPlay((current) => (
    current?.status === 'playing' ? { ...current, session: change(current.session) } : current
  ));

  /** #98: the server checks the answer; it is locked only once the check is back, and only in the same quiz. Throws when the check fails. */
  async function lockCurrent(attemptId: string, attemptToken: string, session: QuizSession) {
    const question = currentQuestion(session);
    const answer = answerOf(session, decimal);
    if (!question || session.locked || !answer) return;
    const check = await checkAnswer(attemptToken, question.id, answer);
    setPlay((current) => (
      current?.status === 'playing' && current.quiz.attempt.id === attemptId ? { ...current, session: lockAnswer(current.session, answer, check) } : current
    ));
  }

  let content;
  if (!allowedPage || (page !== null && page !== 'play' && page !== 'login' && page !== 'board' && member === undefined)) {
    content = <LoadState message={t.common.loading} />;
  } else if ((page === 'questions' || page === 'review') && member) {
    content = data.status === 'ready'
      ? <QuestionWorkshop mode={page} member={member} categories={data.categories} maxImageBytes={data.settings.maxImageBytes} onChanged={() => { refreshCounts(); void reloadCategories(); }} />
      : data.status === 'error' ? <LoadState message="" cause={data.cause} onRetry={() => void load()} /> : <LoadState message={t.common.loading} />;
  } else if (page === 'ranked' && member) {
    content = <RankedPage onActive={setRankedActive} onBoard={() => openPage('board')} />;
  } else if (page === 'board') {
    content = <RankedBoard signedIn={Boolean(member)} onPlay={() => openPage('ranked')} />;
  } else if (page === 'daily' && member !== undefined) {
    content = <DailyChallenge member={member} onSignIn={() => openPage('login')} />;
  } else if (page === 'scores' && member) {
    content = <ScoresPage onCleared={refreshStats} />;
  } else if (page === 'categories' && member) {
    content = <CategoryManager maxImageBytes={data.status === 'ready' ? data.settings.maxImageBytes : imageLimits.maxImageBytes.max} onChanged={() => void reloadCategories()} />;
  } else if (page === 'login') {
    content = member === null
      ? <SignIn agtSignIn={data.status === 'ready' && data.settings.iam.signIn} onSignedIn={(signedIn) => { setMember(signedIn); go(''); setStatus(formatTranslation(t.login.signedIn, { name: signedIn.displayName })); }} />
      : <LoadState message={t.quiz.loadingCategories} />;
  } else if (data.status === 'loading') content = <LoadState message={t.quiz.loadingCategories} />;
  else if (data.status === 'error') content = <LoadState message="" cause={data.cause} onRetry={() => void load()} />;
  else if (page === null && code === null) {
    content = <Home member={member} onRefresh={refreshShared} onCategories={() => navigate(null)} onChoose={(shortName) => navigate(shortName)} onRankedBoard={() => openPage('board')} onDaily={() => openPage('daily')} />;
  } else if (!playable) {
    content = <CategoryList categories={data.categories} stats={stats} notice={notice} onChoose={(chosen) => navigate(chosen.shortName)} onRankedBoard={data.settings.ranked ? () => openPage('board') : undefined} />;
  } else if (play === null) {
    content = (
      <>
        <BackToCategories onBack={() => navigate(null)} />
        <LengthChoice
          category={category}
          best={stats?.get(category.id) ?? null}
          shortLength={data.settings.quizShortLength}
          longLength={data.settings.quizLongLength}
          onChoose={(length) => void startQuiz(category, length)}
        />
      </>
    );
  } else if (play.status !== 'playing') {
    content = (
      <>
        <BackToCategories onBack={() => navigate(null)} />
        {play.status === 'loading'
          ? <LoadState message={t.quiz.loadingQuiz} />
          : <LoadState message="" cause={play.cause} onRetry={() => void startQuiz(category, play.length)} />}
      </>
    );
  } else if (play.quiz.questions.length === 0) {
    content = (
      <>
        <BackToCategories onBack={() => navigate(null)} />
        <p className="admin-notice" role="status">{t.quiz.emptyQuiz}</p>
      </>
    );
  } else if (isFinished(play.session)) {
    content = (
      <Results category={category} session={play.session} reportable={Boolean(member)} onReplay={() => void startQuiz(category, play.length)} onAnother={() => navigate(null)}>
        <SaveResult member={member} categoryId={category.id} length={play.length} attemptToken={play.quiz.attempt.token} answers={play.session.answers} onSignIn={() => openPage('login')} onSaved={refreshStats} />
      </Results>
    );
  } else {
    content = (
      <>
        <BackToCategories onBack={() => navigate(null)}>
          <p className="quiz-score">{formatTranslation(t.quiz.score, { score: number(play.session.score) })}</p>
        </BackToCategories>
        <QuestionView
          category={category}
          session={play.session}
          reportable={Boolean(member)}
          onChoose={(choiceId, checked) => update((session) => choose(session, choiceId, checked))}
          onType={(text) => update((session) => typeAnswer(session, text))}
          onMove={(itemId, to) => update((session) => moveItem(session, itemId, to))}
          onMatch={(itemId, matchId) => update((session) => matchItem(session, itemId, matchId))}
          onLock={() => lockCurrent(play.quiz.attempt.id, play.quiz.attempt.token, play.session)}
          onNext={() => update(nextQuestion)}
        />
      </>
    );
  }

  return (
    <Layout
      siteTitle={siteTitle}
      supportUrl={data.status === 'ready' ? data.settings.supportUrl : null}
      member={member}
      status={status}
      reviewCount={reviewCount}
      ranked={data.status === 'ready' && data.settings.ranked}
      currentPage={page}
      onHome={goHome}
      onOpenPage={openPage}
      onMemberChanged={setMember}
      onSignedOut={() => { setMember(null); setStatus(t.login.signedOut); }}
    >
      <div className="player">{content}</div>
      {leaving && (
        <ConfirmDialog
          title={rankedActive ? t.ranked.leaveTitle : t.quiz.leaveTitle}
          description={rankedActive ? t.ranked.leaveText : t.quiz.leaveText}
          confirmLabel={t.quiz.leaveQuiz}
          cancelLabel={t.quiz.keepPlaying}
          danger
          onConfirm={() => { setLeaving(null); leaving(); }}
          onCancel={() => setLeaving(null)}
        />
      )}
    </Layout>
  );
}
