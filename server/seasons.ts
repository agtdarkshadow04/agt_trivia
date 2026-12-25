import { isUuidV4 } from '../src/lib/api.js';
import { fieldError, type FieldError } from '../src/lib/errors.js';
import { normalizeSeason, seasonErrors, type SeasonInput } from '../src/lib/validation.js';
import { settingValues, type AppContext } from './context.js';
import { withDataWrite } from './dataWrite.js';
import type { Database } from './db.js';
import { HttpError, MaintenanceError } from './http.js';
import type { RunWindow } from './repository/ranked.js';
import * as repo from './repository/seasons.js';
import { readSettings } from './repository/settings.js';

/**
 * Ranked seasons (#111). The Admin defines seasons that never overlap. A
 * ranked run counts towards the season in which it ended; one that ends
 * between seasons counts towards that off-season, whose board starts empty
 * after each season and never enters the Hall of Fame. Before any season
 * the off-season holds every run. When a season ends, a background job keeps
 * its final top `ranked.hallOfFameSize` for good.
 */

export type SeasonStatus = 'upcoming' | 'running' | 'finished';

export function seasonStatus(season: repo.Season, now: Date): SeasonStatus {
  const at = now.toISOString();
  return at < season.startsAt ? 'upcoming' : at < season.endsAt ? 'running' : 'finished';
}

/** The part of a season anyone may see. */
export function publicSeason(season: repo.Season) {
  return { id: season.id, name: season.name, startsAt: season.startsAt, endsAt: season.endsAt };
}

/** A season as the Admin sees it. */
export function adminSeason(season: repo.Season, now: Date) {
  return { ...publicSeason(season), status: seasonStatus(season, now), finalized: season.finalizedAt !== null, version: season.version };
}

/** The span of time a run that ends at `at` counts towards: its season, or the off-season around it. */
export interface Period {
  season: repo.Season | null;
  window: RunWindow;
}

export function periodAt(db: Database, at: Date | string): Period {
  const time = typeof at === 'string' ? at : at.toISOString();
  const seasons = repo.listSeasons(db);
  const season = seasons.find((entry) => entry.startsAt <= time && time < entry.endsAt) ?? null;
  if (season) return { season, window: { from: season.startsAt, to: season.endsAt } };
  const before = seasons.filter((entry) => entry.endsAt <= time).map((entry) => entry.endsAt).sort().at(-1) ?? null;
  const after = seasons.filter((entry) => entry.startsAt > time).map((entry) => entry.startsAt).sort()[0] ?? null;
  return { season: null, window: { from: before, to: after } };
}

export class SeasonService {
  constructor(private readonly context: AppContext, private readonly now: () => Date = () => new Date()) {}

  private get db() {
    return this.context.db;
  }

  list() {
    const now = this.now();
    return repo.listSeasons(this.db).map((season) => adminSeason(season, now));
  }

  private existing(id: string) {
    const season = isUuidV4(id) ? repo.getSeason(this.db, id.toLowerCase()) : null;
    if (!season) throw new HttpError(404, 'not_found', 'No such season.');
    return season;
  }

  /** The checks against time and the other seasons; `current` is the season being changed. */
  private check(input: SeasonInput, current: repo.Season | null) {
    const problems = seasonErrors(input);
    if (problems.length) throw new HttpError(400, 'validation_failed', 'The season is not valid.', { fields: problems });
    const season = normalizeSeason(input);
    const now = this.now().toISOString();
    const status = current ? seasonStatus(current, this.now()) : 'upcoming';
    const more: FieldError[] = [];
    if (status === 'upcoming') {
      if (season.startsAt < now) more.push(fieldError('startsAt', 'in_the_past', 'A new season starts now or later.'));
    } else {
      // A started season keeps its start; a finished one its end too, so its Hall of Fame stays true.
      if (season.startsAt !== current!.startsAt) more.push(fieldError('startsAt', 'locked', 'The season has started: its start stays.'));
      if (status === 'finished' && season.endsAt !== current!.endsAt) more.push(fieldError('endsAt', 'locked', 'The season has ended: its end stays.'));
      else if (status === 'running' && season.endsAt <= now) more.push(fieldError('endsAt', 'in_the_past', 'A running season ends later than now.'));
    }
    const overlap = repo.overlappingSeasons(this.db, season.startsAt, season.endsAt, current?.id ?? null)[0];
    if (overlap && !more.some((problem) => problem.code === 'locked')) {
      more.push(fieldError(overlap.startsAt < season.startsAt ? 'startsAt' : 'endsAt', 'season_overlap', `The season overlaps ${overlap.name}.`, { name: overlap.name }));
    }
    if (more.length) throw new HttpError(400, 'validation_failed', 'The season is not valid.', { fields: more });
    return season;
  }

  create(input: SeasonInput) {
    const season = repo.insertSeason(this.db, this.check(input, null), this.now());
    return adminSeason(season, this.now());
  }

  /**
   * Replaces a season at `version` (`409 conflict` otherwise). An upcoming
   * season changes freely; a running one keeps its start, and its end stays
   * later than now; a finished one changes only its name.
   */
  replace(id: string, version: number, input: SeasonInput) {
    const current = this.existing(id);
    if (current.version !== version) throw conflict();
    const season = this.check(input, current);
    if (!repo.updateSeason(this.db, current.id, version, season, this.now())) throw conflict();
    const changed = (['name', 'startsAt', 'endsAt'] as const).filter((key) => season[key] !== current[key]);
    return { season: adminSeason(repo.getSeason(this.db, current.id)!, this.now()), changed };
  }

  /** Deletes an upcoming season at `version`; a started one answers `409 season_started`. */
  delete(id: string, version: number) {
    const current = this.existing(id);
    if (current.version !== version) throw conflict();
    if (seasonStatus(current, this.now()) !== 'upcoming') throw new HttpError(409, 'season_started', 'A season that has started stays; rename it instead.');
    if (!repo.deleteSeason(this.db, current.id, version)) throw conflict();
    return current;
  }
}

const conflict = () => new HttpError(409, 'conflict', 'The season was changed meanwhile. Reload it and try again.');

/** One finished season's final standings: what its Hall of Fame keeps. */
export type FinalStandings = (season: repo.Season) => repo.HallEntryInput[];

/**
 * Keeps the Hall of Fame of every season that has ended (#111), at most
 * `ranked.hallOfFameSize` places, from the standings `standings` works out.
 * A data write (BAK-8); returns the seasons it finalized.
 */
export function finalizeEndedSeasons(context: AppContext, standings: FinalStandings, now = new Date()) {
  const size = settingValues(context.config, readSettings(context.db))['ranked.hallOfFameSize'];
  const done: repo.Season[] = [];
  for (const season of repo.seasonsToFinalize(context.db, now)) {
    if (repo.finalizeSeason(context.db, season.id, standings(season).slice(0, size), now)) done.push(season);
  }
  return done;
}

/** How often the server looks for seasons that have ended. */
export const SEASON_CHECK_MS = 60_000;

/**
 * The background job that finalizes ended seasons, now and every
 * `SEASON_CHECK_MS`, like the abandoned-run closer (#99): it reads first, takes
 * a data write only when a season waits, and skips a turn during a restore.
 */
export function startSeasonFinalizer(
  context: AppContext,
  standings: FinalStandings,
  log: { info(details: object, message: string): void; error(details: object, message: string): void },
  now: () => Date = () => new Date(),
) {
  let running = false;
  const runOnce = async () => {
    if (running || context.operations.inMaintenance) return 0;
    running = true;
    const end = context.operations.enterActivity();
    try {
      if (!repo.seasonsToFinalize(context.db, now()).length) return 0;
      const done = await withDataWrite(context.operations, () => finalizeEndedSeasons(context, standings, now()));
      for (const season of done) log.info({ source: 'ranked', seasonId: season.id }, `Kept the Hall of Fame of ranked season ${season.name}.`);
      return done.length;
    } catch (error) {
      if (!(error instanceof MaintenanceError)) log.error({ source: 'ranked', err: error }, 'Keeping the Hall of Fame of ended ranked seasons failed.');
      return 0;
    } finally {
      end();
      running = false;
    }
  };
  void runOnce();
  const timer = setInterval(() => void runOnce(), SEASON_CHECK_MS);
  timer.unref();
  return { stop: () => clearInterval(timer), runOnce };
}

/** The Hall of Fame of every finalized season, latest first; places of members no longer shown stay empty. */
export function hallOfFame(context: AppContext) {
  const rows = repo.publicHallRows(context.db);
  return repo.listSeasons(context.db)
    .filter((season) => season.finalizedAt !== null)
    .reverse()
    .map((season) => ({
      ...publicSeason(season),
      entries: rows.filter((row) => row.seasonId === season.id)
        .map(({ place, displayName, rating, runs, accuracy }) => ({ place, displayName, rating, runs, accuracy })),
    }));
}
