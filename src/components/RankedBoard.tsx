import { useCallback, useEffect, useState } from 'react';
import type { HallOfFameSeason, MyRanked, RankedLeaderboard } from '../lib/api';
import { ApiError } from '../lib/client';
import { getHallOfFame, getMemberPreferences, getMyRanked, getRankedLeaderboard } from '../lib/playerApi';
import { formatTranslation } from '../translations';
import { useI18n } from './I18n';
import { RefreshIcon, TimerIcon } from './Icons';
import { useViewHeading } from './useViewHeading';

type BoardState =
  | { status: 'loading' }
  | { status: 'closed' }
  | { status: 'error'; cause: unknown }
  | { status: 'ready'; board: RankedLeaderboard; hall: HallOfFameSeason[] };

/**
 * `?page=board` (#66): the one ranked board, public while Ranked mode is on.
 * Members who chose to appear publicly, by display name only, best
 * rating first; members with few runs below, as provisional. #111: the
 * board is the current season's, or the off-season's, with every finished
 * season's Hall of Fame below it.
 */
export function RankedBoard({ signedIn, onPlay }: { signedIn: boolean; onPlay(): void }) {
  const { t, error, number, percent, dateTime } = useI18n();
  const heading = useViewHeading('ranked:board');
  const [state, setState] = useState<BoardState>({ status: 'loading' });
  const [optedIn, setOptedIn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!signedIn) { setOptedIn(null); return; }
    getMemberPreferences().then((preferences) => setOptedIn(preferences.leaderboardOptIn), () => setOptedIn(null));
  }, [signedIn]);

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      // The Hall of Fame is an extra: the board shows without it.
      const [board, hall] = await Promise.all([getRankedLeaderboard(), getHallOfFame().catch(() => [])]);
      setState({ status: 'ready', board, hall });
    } catch (cause) {
      setState(cause instanceof ApiError && cause.code === 'ranked_closed' ? { status: 'closed' } : { status: 'error', cause });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // #111: the season this board is, or the off-season; nothing before any season.
  const board = state.status === 'ready' ? state.board : null;
  const period = !board ? null
    : board.season ? formatTranslation(t.ranked.seasonNow, { name: board.season.name, date: dateTime(board.season.endsAt) })
      : board.periodEndsAt ? formatTranslation(t.ranked.offSeasonUntil, { date: dateTime(board.periodEndsAt) })
        : board.periodStartsAt ? t.ranked.offSeason : null;

  const table = (caption: string, rows: readonly { rank?: number; displayName: string; rating: number; runs: number; accuracy: number }[], ranked: boolean) => (
    <div className="leaderboard-scroll" tabIndex={0} role="region" aria-label={caption}>
      <table className="leaderboard-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {ranked && <th scope="col">{t.ranked.boardRank}</th>}
            <th scope="col">{t.leaderboard.traveller}</th>
            <th scope="col">{t.ranked.ratingLabel}</th>
            <th scope="col">{t.ranked.boardRuns}</th>
            <th scope="col">{t.ranked.boardAccuracy}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.displayName}-${index}`}>
              {ranked && <td>{number(row.rank!)}</td>}
              <th scope="row">{row.displayName}</th>
              <td>{number(row.rating)}</td>
              <td>{number(row.runs)}</td>
              <td>{percent(row.accuracy)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <section className="player-section leaderboard" aria-labelledby="ranked-board-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{t.ranked.eyebrow}</p>
          <h1 id="ranked-board-heading" ref={heading} tabIndex={-1}>{t.ranked.boardTitle}</h1>
        </div>
        {signedIn && <button className="button button-primary button-with-icon" type="button" onClick={onPlay}><TimerIcon />{t.ranked.playRanked}</button>}
      </div>
      {state.status === 'loading' && <p className="loading-note" role="status">{t.ranked.boardLoading}</p>}
      {state.status === 'closed' && <p className="admin-notice" role="status">{t.errors.ranked_closed}</p>}
      {state.status === 'error' && (
        <div role="alert">
          <p className="error-note">{error(state.cause)}</p>
          <button className="button button-secondary button-with-icon" type="button" onClick={() => void load()}><RefreshIcon />{t.common.retry}</button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          {period && <p className="ranked-season">{period}</p>}
          <p className="workshop-intro">{formatTranslation(t.ranked.boardIntro, { runs: number(state.board.ratingRuns), count: number(state.board.provisionalRuns) })}</p>
          {state.board.entries.length === 0 && state.board.provisional.length === 0 && <p className="empty-note">{t.ranked.boardEmpty}</p>}
          {state.board.entries.length > 0 && table(t.ranked.boardCaption, state.board.entries, true)}
          {state.board.provisional.length > 0 && (
            <>
              <h2 className="scores-heading">{t.ranked.boardProvisional}</h2>
              {table(t.ranked.boardProvisional, state.board.provisional, false)}
            </>
          )}
          {signedIn && optedIn === false && <p className="field-help">{t.leaderboard.joinHint}</p>}
          {state.hall.length > 0 && <HallOfFame seasons={state.hall} />}
        </>
      )}
    </section>
  );
}

/** #111: every finished season's final top places, latest first; a member no longer shown leaves their place empty. */
function HallOfFame({ seasons }: { seasons: readonly HallOfFameSeason[] }) {
  const { t, number, date } = useI18n();
  return (
    <section className="hall-of-fame" aria-labelledby="hall-of-fame-heading">
      <h2 id="hall-of-fame-heading" className="scores-heading">{t.ranked.hallTitle}</h2>
      <p className="field-help">{t.ranked.hallIntro}</p>
      {seasons.map((season) => (
        <article key={season.id} className="hall-season" aria-labelledby={`hall-${season.id}`}>
          <h3 id={`hall-${season.id}`}>{season.name}</h3>
          <p className="field-help hall-dates">{formatTranslation(t.ranked.hallDates, { start: date(season.startsAt), end: date(season.endsAt) })}</p>
          {season.entries.length === 0 ? <p className="empty-note">{t.ranked.hallEmpty}</p> : (
            <ol className="hall-entries">
              {season.entries.map((entry) => (
                <li key={entry.place} value={entry.place}>
                  <span className="hall-name">{entry.displayName}</span>
                  <span className="hall-rating">{formatTranslation(t.ranked.hallRating, { rating: number(entry.rating) })}</span>
                </li>
              ))}
            </ol>
          )}
        </article>
      ))}
    </section>
  );
}

/** A member's own ranked standing on My scores (#66): only while Ranked mode is on, or once they have played. */
export function MyRankedSummary() {
  const { t, number, percent, date } = useI18n();
  const [mine, setMine] = useState<MyRanked | null>(null);
  useEffect(() => {
    getMyRanked().then(setMine, () => setMine(null));
  }, []);
  if (!mine || (!mine.enabled && mine.runs === 0)) return null;
  return (
    <section className="ranked-summary" aria-labelledby="ranked-summary-heading">
      <h2 id="ranked-summary-heading" className="scores-heading">{t.ranked.scoresTitle}</h2>
      {mine.enabled && mine.season && <p className="field-help">{formatTranslation(t.ranked.scoresSeason, { name: mine.season.name })}</p>}
      <dl className="category-counts">
        <div><dt>{t.ranked.ratingLabel}</dt><dd>{mine.rating === null ? t.ranked.scoresUnranked : number(mine.rating)}</dd></div>
        <div><dt>{t.ranked.scoresRank}</dt><dd>{mine.rank === null ? t.ranked.scoresUnranked : number(mine.rank)}</dd></div>
        <div><dt>{t.ranked.boardRuns}</dt><dd>{number(mine.runs)}</dd></div>
        {mine.accuracy !== null && <div><dt>{t.ranked.boardAccuracy}</dt><dd>{percent(mine.accuracy)}</dd></div>}
      </dl>
      {mine.history.length > 0 && (
        <>
          <h3 className="ranked-summary-recent">{t.ranked.scoresRecent}</h3>
          <ul className="ranked-history">
            {mine.history.map((run) => (
              <li key={run.id}>
                <span>{formatTranslation(t.ranked.scoresRun, { score: number(run.score), correct: number(run.correctCount), total: number(run.countedCount) })}</span>
                {run.status === 'forfeited' && <span className="ranked-note"> · {t.ranked.scoresForfeited}</span>}
                <time dateTime={run.finishedAt}> · {date(run.finishedAt)}</time>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
