import { randomUUID } from 'node:crypto';
import type { NumericAnswer, QuestionContentFields, QuestionType } from '../../src/lib/questionTypes.js';
import type { NormalizedQuestion, QuestionStatus } from '../../src/lib/validation.js';
import { assertDataWrite } from '../dataWrite.js';
import type { Database } from '../db.js';
import { dayOf } from '../../src/lib/daily.js';
import { leaveOutQuestion } from './daily.js';

/**
 * The `questions` and `question_choices` tables (#15, #100). Callers validate
 * and normalize input first. A question's type-specific content is stored as
 * rows of `question_choices` (see `choiceRows()`), and a Numeric question's
 * answer on the question itself.
 */

export interface Choice {
  id: string;
  position: number;
  text: string;
  isCorrect: boolean;
  /** A Matching question's pair (#104); null otherwise. */
  pairKey: number | null;
}

export interface Question {
  id: string;
  categoryId: string;
  prompt: string;
  status: QuestionStatus;
  authorCredit: string | null;
  createdBy: string | null;
  /** Never public. */
  reviewNote: string;
  approvedBy: string | null;
  approvedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  modifiedBy: string | null;
  type: QuestionType;
  /** In the author's order: answer choices, accepted answers, items in the right order, or a Matching question's left-hand items. */
  choices: Choice[];
  /** A Matching question's right-hand items; empty otherwise. */
  matches: Choice[];
  /** A Numeric question's answer; null otherwise. */
  numeric: NumericAnswer | null;
  /** #106: Markdown as written, shown once the answer is checked; empty for none. */
  explanation: string;
  /** #106: an `http:` or `https:` link; empty for none. */
  sourceUrl: string;
  /** #108: the question's image and its alt text, or null. */
  image: { imageId: string; alt: string } | null;
}

interface QuestionRow {
  id: string;
  category_id: string;
  prompt: string;
  status: QuestionStatus;
  author_credit: string | null;
  created_by: string | null;
  review_note: string;
  approved_by: string | null;
  approved_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  modified_by: string | null;
  type: QuestionType;
  numeric_answer: number | null;
  numeric_tolerance: number | null;
  numeric_unit: string | null;
  explanation: string;
  source_url: string;
  image_id: string | null;
  image_alt: string;
}

interface ChoiceRow {
  id: string;
  question_id: string;
  side: 'main' | 'match';
  position: number;
  text: string;
  is_correct: number;
  pair_key: number | null;
}

/** The questions of `rows` with their choices, read in one query. */
function withChoices(db: Database, rows: QuestionRow[]): Question[] {
  if (!rows.length) return [];
  const choices = new Map<string, { main: Choice[]; match: Choice[] }>(rows.map((row) => [row.id, { main: [], match: [] }]));
  const placeholders = rows.map(() => '?').join(', ');
  const choiceRows = db.connection.prepare(`SELECT id, question_id, side, position, text, is_correct, pair_key FROM question_choices
    WHERE question_id IN (${placeholders}) ORDER BY question_id, side, position`).all(...rows.map((row) => row.id)) as ChoiceRow[];
  for (const row of choiceRows) {
    choices.get(row.question_id)![row.side].push({ id: row.id, position: row.position, text: row.text, isCorrect: row.is_correct === 1, pairKey: row.pair_key });
  }
  return rows.map((row) => ({
    id: row.id,
    categoryId: row.category_id,
    prompt: row.prompt,
    status: row.status,
    authorCredit: row.author_credit,
    createdBy: row.created_by,
    reviewNote: row.review_note,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    modifiedBy: row.modified_by,
    type: row.type,
    choices: choices.get(row.id)!.main,
    matches: choices.get(row.id)!.match,
    numeric: row.type === 'numeric' && row.numeric_answer !== null
      ? { answer: row.numeric_answer, tolerance: row.numeric_tolerance ?? 0, unit: row.numeric_unit ?? '' }
      : null,
    explanation: row.explanation,
    sourceUrl: row.source_url,
    image: row.image_id ? { imageId: row.image_id, alt: row.image_alt } : null,
  }));
}

/** The content fields of a question; unset fields of other types are empty. */
export type ContentInput = Partial<QuestionContentFields>;

/** The `question_choices` rows of a question's content (#100). */
function choiceRows(content: ContentInput) {
  const main = (text: string, position: number, isCorrect: boolean, pairKey: number | null = null) => ({ side: 'main' as const, position, text, isCorrect, pairKey });
  switch (content.type ?? 'choice') {
    case 'choice':
      return (content.choices ?? []).map((choice, index) => main(choice.text, index, choice.isCorrect));
    case 'true_false':
      // Fixed texts: the player UI shows them translated (#101).
      return [main('True', 0, content.isTrue === true), main('False', 1, content.isTrue === false)];
    case 'numeric':
      return [];
    case 'short_answer':
    case 'fill_blank':
      return (content.acceptedAnswers ?? []).map((answer, index) => main(answer, index, true));
    case 'ordering':
      return (content.items ?? []).map((item, index) => main(item, index, false));
    case 'matching':
      return (content.pairs ?? []).flatMap((pair, index) => [
        main(pair.left, index, false, index),
        { side: 'match' as const, position: index, text: pair.right, isCorrect: false, pairKey: index },
      ]);
  }
}

function insertContent(db: Database, questionId: string, content: ContentInput, at: string) {
  const insert = db.connection.prepare(`INSERT INTO question_choices (id, question_id, side, position, text, is_correct, pair_key, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const row of choiceRows(content)) insert.run(randomUUID(), questionId, row.side, row.position, row.text, row.isCorrect ? 1 : 0, row.pairKey, at, at);
}

/** The `questions` columns of a question's type and Numeric answer. */
function typeColumns(content: ContentInput) {
  const type = content.type ?? 'choice';
  const numeric = type === 'numeric' ? content.numeric ?? null : null;
  return [type, numeric?.answer ?? null, numeric?.tolerance ?? null, numeric ? numeric.unit || null : null] as const;
}

/** A stored question's content as its author wrote it (#100). */
export function contentOf(question: Question): QuestionContentFields {
  const empty: QuestionContentFields = { type: question.type, choices: [], isTrue: null, numeric: null, acceptedAnswers: [], items: [], pairs: [] };
  switch (question.type) {
    case 'choice':
      return { ...empty, choices: question.choices.map((choice) => ({ text: choice.text, isCorrect: choice.isCorrect })) };
    case 'true_false':
      return { ...empty, isTrue: question.choices.find((choice) => choice.position === 0)?.isCorrect ?? null };
    case 'numeric':
      return { ...empty, numeric: question.numeric };
    case 'short_answer':
    case 'fill_blank':
      return { ...empty, acceptedAnswers: question.choices.map((choice) => choice.text) };
    case 'ordering':
      return { ...empty, items: question.choices.map((choice) => choice.text) };
    case 'matching':
      return {
        ...empty,
        pairs: question.choices.map((left) => ({ left: left.text, right: question.matches.find((right) => right.pairKey === left.pairKey)?.text ?? '' })),
      };
  }
}

export function getQuestion(db: Database, id: string): Question | null {
  const row = db.connection.prepare('SELECT * FROM questions WHERE id = ?').get(id) as QuestionRow | undefined;
  return row ? withChoices(db, [row])[0] : null;
}

/** The approved questions of a category, oldest first: what a public quiz draws from (#15). */
export function approvedQuestions(db: Database, categoryId: string): Question[] {
  const rows = db.connection.prepare("SELECT * FROM questions WHERE category_id = ? AND status = 'approved' ORDER BY created_at, id")
    .all(categoryId) as QuestionRow[];
  return withChoices(db, rows);
}

/** #106: a question's explanation and source link; left out, none. */
export interface ExplanationInput {
  explanation?: string;
  sourceUrl?: string;
}

export interface NewQuestion extends Omit<NormalizedQuestion, keyof QuestionContentFields | keyof ExplanationInput>, ContentInput, ExplanationInput {
  categoryId: string;
  status: QuestionStatus;
  /** The member who wrote it (#17); null for imported questions. */
  createdBy: string | null;
  /** The member who approved it, when `status` is `approved`. */
  approvedBy?: string | null;
}

/** Inserts a validated, normalized question and its choices in one transaction, and returns it. */
export function insertQuestion(db: Database, input: NewQuestion, now = new Date()): Question {
  assertDataWrite();
  const id = randomUUID();
  const at = now.toISOString();
  db.transaction((sqlite) => {
    sqlite.prepare(`INSERT INTO questions (id, category_id, prompt, status, author_credit, created_by, review_note,
      approved_by, approved_at, version, created_at, updated_at, modified_by, type, numeric_answer, numeric_tolerance, numeric_unit,
      explanation, source_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, input.categoryId, input.prompt, input.status, input.authorCredit, input.createdBy, input.reviewNote,
      input.status === 'approved' ? input.approvedBy ?? null : null, input.status === 'approved' ? at : null, at, at, input.createdBy,
      ...typeColumns(input), input.explanation ?? '', input.sourceUrl ?? '',
    );
    insertContent(db, id, input, at);
  });
  return getQuestion(db, id)!;
}

// --- Authoring and review (#19) ---------------------------------------------------

export interface QuestionPagePosition {
  createdAt: string;
  id: string;
}

export interface QuestionListOptions {
  limit: number;
  after: QuestionPagePosition | null;
  status: QuestionStatus | null;
  categoryId: string | null;
  /** Only the questions this member wrote. */
  createdBy: string | null;
  /** Part of the prompt, ignoring ASCII case. */
  search: string;
}

/** One page of questions, newest first, the ID breaking ties (API-8); `after` is the last question of the previous page. */
export function listQuestions(db: Database, options: QuestionListOptions) {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (options.after) {
    conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
    values.push(options.after.createdAt, options.after.createdAt, options.after.id);
  }
  if (options.status) { conditions.push('status = ?'); values.push(options.status); }
  if (options.categoryId) { conditions.push('category_id = ?'); values.push(options.categoryId); }
  if (options.createdBy) { conditions.push('created_by = ?'); values.push(options.createdBy); }
  if (options.search) {
    conditions.push("prompt LIKE ? ESCAPE '\\'");
    values.push(`%${options.search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.connection.prepare(`SELECT * FROM questions ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...values, options.limit + 1) as QuestionRow[];
  return { questions: withChoices(db, rows.slice(0, options.limit)), more: rows.length > options.limit };
}

/** How many questions have each status, of one author or of everyone. */
export function questionCounts(db: Database, createdBy: string | null): Record<QuestionStatus, number> {
  const rows = db.connection.prepare(`SELECT status, count(*) AS n FROM questions ${createdBy ? 'WHERE created_by = ?' : ''} GROUP BY status`)
    .all(...(createdBy ? [createdBy] : [])) as { status: QuestionStatus; n: number }[];
  const counts: Record<QuestionStatus, number> = { draft: 0, pending: 0, approved: 0, rejected: 0 };
  for (const row of rows) counts[row.status] = row.n;
  return counts;
}

/** Whether another question of the category has the same prompt, ignoring ASCII case. */
export function promptTaken(db: Database, categoryId: string, prompt: string, exceptId: string | null) {
  return db.connection.prepare('SELECT 1 FROM questions WHERE category_id = ? AND prompt = ? COLLATE NOCASE AND id IS NOT ?')
    .get(categoryId, prompt, exceptId) !== undefined;
}

/** The display names of members by ID, for the "written by" of question lists. */
export function memberNames(db: Database, ids: readonly string[]): Map<string, string> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = db.connection.prepare(`SELECT id, display_name FROM members WHERE id IN (${unique.map(() => '?').join(', ')})`)
    .all(...unique) as { id: string; display_name: string }[];
  return new Map(rows.map((row) => [row.id, row.display_name]));
}

export interface QuestionContent extends ContentInput, ExplanationInput {
  categoryId: string;
  prompt: string;
  authorCredit: string | null;
}

/**
 * Replaces a question's content and choices, and optionally its status, when
 * its version is still `version` (optimistic concurrency); returns false when
 * it is not. The version goes up by one.
 */
export function replaceQuestion(db: Database, id: string, version: number, content: QuestionContent, status: QuestionStatus, memberId: string, now = new Date()) {
  assertDataWrite();
  const at = now.toISOString();
  return db.transaction((sqlite) => {
    const result = sqlite.prepare(`UPDATE questions SET category_id = ?, prompt = ?, author_credit = ?, status = ?, version = version + 1,
      updated_at = ?, modified_by = ?, type = ?, numeric_answer = ?, numeric_tolerance = ?, numeric_unit = ?, explanation = ?, source_url = ?
      WHERE id = ? AND version = ?`)
      .run(content.categoryId, content.prompt, content.authorCredit, status, at, memberId, ...typeColumns(content),
        content.explanation ?? '', content.sourceUrl ?? '', id, version);
    if (result.changes === 0) return false;
    sqlite.prepare('DELETE FROM question_choices WHERE question_id = ?').run(id);
    insertContent(db, id, content, at);
    if (status !== 'approved') leaveOutQuestion(db, id, dayOf(now), now);
    return true;
  });
}

export interface StatusChange {
  status: QuestionStatus;
  /** Set on approval, cleared when a question leaves `approved`. */
  approvedBy: string | null;
  approvedAt: string | null;
  reviewNote: string;
}

/** Changes a question's status from `from` when its version is still `version`; returns false when either has changed. */
export function changeQuestionStatus(db: Database, id: string, version: number, from: QuestionStatus, change: StatusChange, memberId: string, now = new Date()) {
  assertDataWrite();
  return db.transaction((sqlite) => {
    const changed = sqlite.prepare(`UPDATE questions SET status = ?, approved_by = ?, approved_at = ?, review_note = ?, version = version + 1,
      updated_at = ?, modified_by = ? WHERE id = ? AND version = ? AND status = ?`)
      .run(change.status, change.approvedBy, change.approvedAt, change.reviewNote, now.toISOString(), memberId, id, version, from).changes === 1;
    if (changed && change.status !== 'approved') leaveOutQuestion(db, id, dayOf(now), now);
    return changed;
  });
}

/**
 * Sets or clears a question's image and alt text (#108), and optionally its
 * status, when its version is still `version`; returns false when it is not.
 * The version goes up by one.
 */
export function setQuestionImage(db: Database, id: string, version: number, image: { imageId: string; alt: string } | null, status: QuestionStatus, memberId: string, now = new Date()) {
  assertDataWrite();
  return db.transaction((sqlite) => {
    const changed = sqlite.prepare(`UPDATE questions SET image_id = ?, image_alt = ?, status = ?, version = version + 1, updated_at = ?, modified_by = ?
      WHERE id = ? AND version = ?`)
      .run(image?.imageId ?? null, image?.alt ?? '', status, now.toISOString(), memberId, id, version).changes === 1;
    if (changed && status !== 'approved') leaveOutQuestion(db, id, dayOf(now), now);
    return changed;
  });
}

/**
 * Deletes a question and its choices when its version is still `version`;
 * returns false when it is not. Today's Daily Challenge attempts waiting for
 * it leave it out first (#110).
 */
export function deleteQuestion(db: Database, id: string, version: number, now = new Date()) {
  assertDataWrite();
  return db.transaction((sqlite) => {
    if (!sqlite.prepare('SELECT 1 FROM questions WHERE id = ? AND version = ?').get(id, version)) return false;
    leaveOutQuestion(db, id, dayOf(now), now);
    return sqlite.prepare('DELETE FROM questions WHERE id = ? AND version = ?').run(id, version).changes === 1;
  });
}
