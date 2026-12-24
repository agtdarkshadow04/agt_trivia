import { randomUUID } from 'node:crypto';
import { assertDataWrite } from '../dataWrite.js';
import type { Database } from '../db.js';

/**
 * The Daily Challenge tables (#110): the categories it draws from, and the
 * members' attempts with whether each answer was right (never the answer).
 */

/** The approved questions of the categories the Daily Challenge includes: what it draws from. */
export function dailyPool(db: Database): { id: string; categoryId: string }[] {
  return db.connection.prepare(`SELECT questions.id AS id, questions.category_id AS categoryId
    FROM questions JOIN categories ON categories.id = questions.category_id
    WHERE questions.status = 'approved' AND categories.daily = 1 ORDER BY questions.id`).all() as { id: string; categoryId: string }[];
}

export interface DailyCategoryRow {
  id: string;
  shortName: string;
  name: string;
  questionCount: number;
  daily: boolean;
}

/** Every category with its approved questions and whether the Daily Challenge draws from it, by name. */
export function dailyCategories(db: Database): DailyCategoryRow[] {
  const rows = db.connection.prepare(`SELECT categories.id AS id, short_name AS shortName, name, daily,
      (SELECT count(*) FROM questions WHERE questions.category_id = categories.id AND questions.status = 'approved') AS questionCount
    FROM categories ORDER BY name COLLATE NOCASE, id`).all() as (Omit<DailyCategoryRow, 'daily'> & { daily: number })[];
  return rows.map((row) => ({ ...row, daily: row.daily === 1 }));
}

/** Includes or leaves out categories; returns how many changed. Unknown IDs change nothing. */
export function setCategoriesDaily(db: Database, changes: readonly { id: string; daily: boolean }[]): number {
  assertDataWrite();
  let changed = 0;
  db.transaction(() => {
    const update = db.connection.prepare('UPDATE categories SET daily = ? WHERE id = ? AND daily != ?');
    for (const { id, daily } of changes) changed += update.run(daily ? 1 : 0, id, daily ? 1 : 0).changes;
  });
  return changed;
}

export type DailyAnswerStatus = 'pending' | 'answered' | 'left_out';

export interface DailyAnswer {
  position: number;
  questionId: string | null;
  status: DailyAnswerStatus;
  correct: boolean;
  answeredAt: string | null;
}

export interface DailyAttempt {
  id: string;
  memberId: string;
  day: string;
  questionCount: number;
  correctCount: number;
  countedCount: number;
  finishedAt: string | null;
  answers: DailyAnswer[];
}

interface AttemptRow {
  id: string;
  member_id: string;
  day: string;
  question_count: number;
  correct_count: number;
  counted_count: number;
  finished_at: string | null;
}

interface AnswerRow {
  position: number;
  question_id: string | null;
  status: DailyAnswerStatus;
  correct: number;
  answered_at: string | null;
}

function toAttempt(db: Database, row: AttemptRow): DailyAttempt {
  const answers = (db.connection.prepare('SELECT position, question_id, status, correct, answered_at FROM daily_answers WHERE attempt_id = ? ORDER BY position')
    .all(row.id) as AnswerRow[]).map((answer) => ({
    position: answer.position,
    questionId: answer.question_id,
    status: answer.status,
    correct: answer.correct === 1,
    answeredAt: answer.answered_at,
  }));
  return {
    id: row.id,
    memberId: row.member_id,
    day: row.day,
    questionCount: row.question_count,
    correctCount: row.correct_count,
    countedCount: row.counted_count,
    finishedAt: row.finished_at,
    answers,
  };
}

/** A member's attempt on `day`, with its answers in order, or null. */
export function getAttempt(db: Database, memberId: string, day: string): DailyAttempt | null {
  const row = db.connection.prepare('SELECT * FROM daily_attempts WHERE member_id = ? AND day = ?').get(memberId, day) as AttemptRow | undefined;
  return row ? toAttempt(db, row) : null;
}

/** Creates a member's attempt on `day` with the day's questions in order, every one pending. */
export function insertAttempt(db: Database, memberId: string, day: string, questionIds: readonly string[], now: Date): DailyAttempt {
  assertDataWrite();
  const id = randomUUID();
  const at = now.toISOString();
  db.transaction((sqlite) => {
    sqlite.prepare(`INSERT INTO daily_attempts (id, member_id, day, question_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, memberId, day, questionIds.length, at, at);
    const answer = sqlite.prepare(`INSERT INTO daily_answers (attempt_id, position, question_id, status, created_at, updated_at)
      VALUES (?, ?, ?, 'pending', ?, ?)`);
    questionIds.forEach((questionId, position) => answer.run(id, position, questionId, at, at));
  });
  return getAttempt(db, memberId, day)!;
}

/**
 * Closes a pending answer as answered (with whether it was right) or left out;
 * returns false when it was not pending any more. The attempt's totals follow,
 * and it is finished once no answer is pending.
 */
export function closeAnswer(db: Database, attemptId: string, position: number, outcome: { status: 'answered'; correct: boolean } | { status: 'left_out' }, now: Date): boolean {
  assertDataWrite();
  const at = now.toISOString();
  return db.transaction((sqlite) => {
    const closed = sqlite.prepare(`UPDATE daily_answers SET status = ?, correct = ?, answered_at = ?, updated_at = ?
      WHERE attempt_id = ? AND position = ? AND status = 'pending'`)
      .run(outcome.status, outcome.status === 'answered' && outcome.correct ? 1 : 0, outcome.status === 'answered' ? at : null, at, attemptId, position).changes === 1;
    if (!closed) return false;
    settleAttempt(db, attemptId, at);
    return true;
  });
}

/** Recomputes an attempt's totals; it is finished, from `at` on, once no answer is pending. */
function settleAttempt(db: Database, attemptId: string, at: string) {
  db.connection.prepare(`UPDATE daily_attempts SET
      correct_count = (SELECT count(*) FROM daily_answers WHERE attempt_id = daily_attempts.id AND status = 'answered' AND correct = 1),
      counted_count = (SELECT count(*) FROM daily_answers WHERE attempt_id = daily_attempts.id AND status = 'answered'),
      finished_at = CASE WHEN EXISTS (SELECT 1 FROM daily_answers WHERE attempt_id = daily_attempts.id AND status = 'pending') THEN NULL
        ELSE coalesce(finished_at, ?) END,
      updated_at = ?
    WHERE id = ?`).run(at, at, attemptId);
}

/**
 * A question leaves `approved` or is deleted: in the same write, today's
 * attempts that still wait for it leave it out, and those it was the last
 * one of are finished now. Attempts of past days stay as they ended, so a
 * later change to a question never changes a past day or a streak.
 */
export function leaveOutQuestion(db: Database, questionId: string, day: string, now: Date) {
  assertDataWrite();
  const at = now.toISOString();
  db.transaction((sqlite) => {
    const attempts = sqlite.prepare(`SELECT DISTINCT daily_answers.attempt_id AS id FROM daily_answers
      JOIN daily_attempts ON daily_attempts.id = daily_answers.attempt_id
      WHERE daily_answers.question_id = ? AND daily_answers.status = 'pending' AND daily_attempts.day = ?`).all(questionId, day) as { id: string }[];
    const leaveOut = sqlite.prepare(`UPDATE daily_answers SET status = 'left_out', updated_at = ?
      WHERE attempt_id = ? AND question_id = ? AND status = 'pending'`);
    for (const { id } of attempts) {
      leaveOut.run(at, id, questionId);
      settleAttempt(db, id, at);
    }
  });
}

/**
 * The days a member finished an attempt, oldest first: what their streak is
 * counted from. Whether a day was finished is stored when it happens
 * (`finished_at`), so it never changes afterwards.
 */
export function finishedDays(db: Database, memberId: string): string[] {
  return (db.connection.prepare('SELECT day FROM daily_attempts WHERE member_id = ? AND finished_at IS NOT NULL ORDER BY day')
    .all(memberId) as { day: string }[]).map((row) => row.day);
}
