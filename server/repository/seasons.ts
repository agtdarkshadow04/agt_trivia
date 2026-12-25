import { randomUUID } from 'node:crypto';
import { assertDataWrite } from '../dataWrite.js';
import type { Database } from '../db.js';

/**
 * Ranked seasons and their Hall of Fame (#111). A season is the half-open
 * span [startsAt, endsAt); seasons never overlap (the service checks it).
 */

export interface Season {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  finalizedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface SeasonRow {
  id: string;
  name: string;
  starts_at: string;
  ends_at: string;
  finalized_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

const toSeason = (row: SeasonRow): Season => ({
  id: row.id,
  name: row.name,
  startsAt: row.starts_at,
  endsAt: row.ends_at,
  finalizedAt: row.finalized_at,
  version: row.version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** Every season, earliest first. */
export function listSeasons(db: Database): Season[] {
  return (db.connection.prepare('SELECT * FROM ranked_seasons ORDER BY starts_at, id').all() as SeasonRow[]).map(toSeason);
}

export function getSeason(db: Database, id: string): Season | null {
  const row = db.connection.prepare('SELECT * FROM ranked_seasons WHERE id = ?').get(id) as SeasonRow | undefined;
  return row ? toSeason(row) : null;
}

/** The seasons other than `exceptId` that share any time with [startsAt, endsAt). */
export function overlappingSeasons(db: Database, startsAt: string, endsAt: string, exceptId: string | null): Season[] {
  return (db.connection.prepare('SELECT * FROM ranked_seasons WHERE starts_at < ? AND ends_at > ? AND id != ? ORDER BY starts_at')
    .all(endsAt, startsAt, exceptId ?? '') as SeasonRow[]).map(toSeason);
}

export function insertSeason(db: Database, input: { name: string; startsAt: string; endsAt: string }, now = new Date()): Season {
  assertDataWrite();
  const id = randomUUID();
  const at = now.toISOString();
  db.connection.prepare(`INSERT INTO ranked_seasons (id, name, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, input.name, input.startsAt, input.endsAt, at, at);
  return getSeason(db, id)!;
}

/** Replaces a season's name and times when its version is still `version`; returns false when it is not. */
export function updateSeason(db: Database, id: string, version: number, input: { name: string; startsAt: string; endsAt: string }, now = new Date()) {
  assertDataWrite();
  return db.connection.prepare(`UPDATE ranked_seasons SET name = ?, starts_at = ?, ends_at = ?, version = version + 1, updated_at = ?
    WHERE id = ? AND version = ?`).run(input.name, input.startsAt, input.endsAt, now.toISOString(), id, version).changes === 1;
}

/** Deletes a season when its version is still `version`; returns false when it is not. */
export function deleteSeason(db: Database, id: string, version: number) {
  assertDataWrite();
  return db.connection.prepare('DELETE FROM ranked_seasons WHERE id = ? AND version = ?').run(id, version).changes === 1;
}

/** The seasons that ended by `now` and whose Hall of Fame is not kept yet, earliest first. */
export function seasonsToFinalize(db: Database, now: Date): Season[] {
  return (db.connection.prepare('SELECT * FROM ranked_seasons WHERE finalized_at IS NULL AND ends_at <= ? ORDER BY ends_at, id')
    .all(now.toISOString()) as SeasonRow[]).map(toSeason);
}

export interface HallEntryInput {
  memberId: string;
  rating: number;
  runs: number;
  accuracy: number;
}

/** Keeps a season's final standings (best first, places from 1) and marks it finalized, once. */
export function finalizeSeason(db: Database, seasonId: string, entries: readonly HallEntryInput[], now = new Date()) {
  assertDataWrite();
  const at = now.toISOString();
  return db.transaction((sqlite) => {
    const marked = sqlite.prepare('UPDATE ranked_seasons SET finalized_at = ? WHERE id = ? AND finalized_at IS NULL').run(at, seasonId).changes === 1;
    if (!marked) return false;
    const insert = sqlite.prepare(`INSERT INTO ranked_hall_of_fame (season_id, place, member_id, rating, runs, accuracy, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    entries.forEach((entry, index) => insert.run(seasonId, index + 1, entry.memberId, entry.rating, entry.runs, entry.accuracy, at, at));
    return true;
  });
}

export interface HallRow {
  seasonId: string;
  place: number;
  displayName: string;
  rating: number;
  runs: number;
  accuracy: number;
}

/**
 * The Hall of Fame entries of members who are active and appear publicly
 * now, by season and place. The places of the others stay empty.
 */
export function publicHallRows(db: Database): HallRow[] {
  return db.connection.prepare(`SELECT ranked_hall_of_fame.season_id AS seasonId, place, members.display_name AS displayName,
      rating, runs, accuracy
    FROM ranked_hall_of_fame JOIN members ON members.id = ranked_hall_of_fame.member_id
    WHERE members.is_active = 1 AND members.leaderboard_opt_in = 1
    ORDER BY season_id, place`).all() as HallRow[];
}
