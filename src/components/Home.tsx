import { useCallback, useEffect, useState } from 'react';
import { imageUrl, type HomePage, type MemberDaily, type MemberSession, type PublicCategory } from '../lib/api';
import { getHome, getMemberDaily } from '../lib/playerApi';
import { formatTranslation } from '../translations';
import { BlankedPrompt } from './AnswerParts';
import { StreakNumbers } from './DailyChallenge';
import { useI18n } from './I18n';
import { ArrowRightIcon, FolderIcon, RefreshIcon, TrophyIcon } from './Icons';
import { useViewHeading } from './useViewHeading';

type HomeState =
  | { status: 'loading' }
  | { status: 'error'; cause: unknown }
  | { status: 'ready'; home: HomePage };

/**
 * The home page at `/` (#109): the featured category, the archive's numbers,
 * the top of the ranked board while Ranked mode is on, and the latest
 * approved questions, and the Daily Challenge (#110). Everything comes in one
 * read and appears at once, so no section pushes another down; the cover
 * keeps its 16:9 box while it loads. A member's Daily Challenge result and
 * streak fill in their panel afterwards.
 * The category list is `?page=play`.
 */
export function Home({ member, onRefresh, onCategories, onChoose, onRankedBoard, onDaily }: {
  /** The signed-in member, whose Daily Challenge result and streak the page shows. */
  member: MemberSession | null | undefined;
  /** Reloads the app's categories and settings with the page, so its buttons find what it shows; never rejects. */
  onRefresh(): Promise<void>;
  onCategories(): void;
  /** Opens a category by its short name. */
  onChoose(shortName: string): void;
  onRankedBoard(): void;
  onDaily(): void;
}) {
  const { t, error, number, date } = useI18n();
  const heading = useViewHeading('home');
  const [state, setState] = useState<HomeState>({ status: 'loading' });
  const load = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const [home] = await Promise.all([getHome(), onRefresh()]);
      setState({ status: 'ready', home });
    } catch (cause) {
      setState({ status: 'error', cause });
    }
  }, [onRefresh]);
  useEffect(() => { void load(); }, [load]);

  return (
    <section className="player-section home" aria-labelledby="home-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{t.home.eyebrow}</p>
          <h1 id="home-heading" ref={heading} tabIndex={-1}>{t.home.title}</h1>
        </div>
        <button className="button button-primary button-with-icon" type="button" onClick={onCategories}><FolderIcon />{t.home.browseAll}</button>
      </div>
      <p className="home-intro">{t.home.intro}</p>
      {state.status === 'loading' && <p className="loading-note" role="status">{t.home.loading}</p>}
      {state.status === 'error' && (
        <div role="alert">
          <p className="error-note">{error(state.cause)}</p>
          <button className="button button-secondary button-with-icon" type="button" onClick={() => void load()}><RefreshIcon />{t.common.retry}</button>
        </div>
      )}
      {state.status === 'ready' && (
        <div className="home-grid">
          <Featured featured={state.home.featured} onChoose={onChoose} />
          {state.home.daily && <DailyPanel daily={state.home.daily} member={member} onDaily={onDaily} />}
          <section className="home-panel" aria-labelledby="home-community">
            <h2 id="home-community">{t.home.communityTitle}</h2>
            <dl className="home-numbers">
              <div><dt>{t.home.questions}</dt><dd>{number(state.home.community.questionCount)}</dd></div>
              <div><dt>{t.home.categories}</dt><dd>{number(state.home.community.categoryCount)}</dd></div>
              <div><dt>{t.home.writers}</dt><dd>{number(state.home.community.writerCount)}</dd></div>
            </dl>
          </section>
          {state.home.rankedBoard && (
            <section className="home-panel" aria-labelledby="home-board">
              <h2 id="home-board">{t.home.boardTitle}</h2>
              {state.home.rankedBoard.length === 0 ? <p className="player-empty">{t.home.boardEmpty}</p> : (
                <ol className="home-board">
                  {state.home.rankedBoard.map((entry) => (
                    <li key={entry.rank}>
                      <span className="home-board-rank" aria-hidden="true">{number(entry.rank)}</span>
                      <span className="home-board-name">{entry.displayName}</span>
                      <span className="home-board-rating">{formatTranslation(t.home.boardRating, { rating: number(entry.rating) })}</span>
                    </li>
                  ))}
                </ol>
              )}
              <button className="button button-secondary button-with-icon" type="button" onClick={onRankedBoard}><TrophyIcon />{t.ranked.boardLink}</button>
            </section>
          )}
          <section className="home-panel home-panel-wide" aria-labelledby="home-recent">
            <h2 id="home-recent">{t.home.recentTitle}</h2>
            {state.home.recentQuestions.length === 0 ? <p className="player-empty">{t.home.recentEmpty}</p> : (
              <ol className="home-recent">
                {state.home.recentQuestions.map((question) => (
                  <li key={question.id}>
                    <p className="home-recent-prompt" lang="en">{question.type === 'fill_blank' ? <BlankedPrompt prompt={question.prompt} /> : question.prompt}</p>
                    <p className="home-recent-meta">
                      <button className="link-button" type="button" onClick={() => onChoose(question.category.shortName)}>
                        <span lang="en">{question.category.name}</span>
                      </button>
                      {' · '}{formatTranslation(t.home.approvedOn, { date: date(question.approvedAt) })}
                      {question.authorCredit && <>{' · '}{formatTranslation(t.quiz.submittedBy, { author: question.authorCredit })}</>}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
    </section>
  );
}

/** Today's Daily Challenge (#110): for a member, whether they finished it and their streak. */
function DailyPanel({ daily, member, onDaily }: { daily: NonNullable<HomePage['daily']>; member: MemberSession | null | undefined; onDaily(): void }) {
  const { t, number } = useI18n();
  const [mine, setMine] = useState<MemberDaily | null>(null);
  const memberId = member?.id ?? null;
  useEffect(() => {
    setMine(null);
    if (!memberId) return undefined;
    let current = true;
    // A failed read only leaves out the member's own result.
    getMemberDaily().then((loaded) => { if (current) setMine(loaded); }, () => undefined);
    return () => { current = false; };
  }, [memberId]);
  const done = mine?.attempt?.finished ? mine.attempt : null;
  return (
    <section className="home-panel home-daily" aria-labelledby="home-daily">
      <h2 id="home-daily">{t.daily.eyebrow}</h2>
      <p>{daily.questionCount === 0 ? t.daily.none : formatTranslation(t.daily.homeText, { count: number(daily.questionCount) })}</p>
      {done && <p>{formatTranslation(t.daily.homeDone, { score: number(done.correctCount), total: number(done.countedCount) })}</p>}
      {mine && <StreakNumbers streak={mine.streak} />}
      {daily.questionCount > 0 && (
        <button className="button button-primary button-with-icon" type="button" onClick={onDaily}>
          {done ? t.daily.homeView : t.daily.homePlay}<ArrowRightIcon />
        </button>
      )}
    </section>
  );
}

/** The featured category: the one a Moderator chose, or the day's (#109). */
function Featured({ featured, onChoose }: { featured: HomePage['featured']; onChoose(shortName: string): void }) {
  const { t, number } = useI18n();
  if (!featured) {
    return (
      <section className="home-panel home-featured" aria-labelledby="home-featured">
        <h2 id="home-featured">{t.home.featuredDaily}</h2>
        <p className="player-empty">{t.home.noFeatured}</p>
      </section>
    );
  }
  const category: PublicCategory = featured.category;
  return (
    <section className="home-panel home-featured" aria-labelledby="home-featured">
      <h2 id="home-featured">{featured.chosen ? t.home.featuredChosen : t.home.featuredDaily}</h2>
      {category.cover && <img className="home-featured-cover" src={imageUrl(category.cover.imageId)} alt={category.cover.alt} lang="en" />}
      <p className="home-featured-name" lang="en">{category.name}</p>
      <p className="home-featured-text" lang="en">{category.description}</p>
      <p className="choice-card-meta">{formatTranslation(t.quiz.categoryMeta, { code: category.shortName, count: number(category.questionCount) })}</p>
      <button className="button button-primary button-with-icon" type="button" onClick={() => onChoose(category.shortName)}>
        {formatTranslation(t.home.playCategory, { name: category.name })}<ArrowRightIcon />
      </button>
    </section>
  );
}
