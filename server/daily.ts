import { createHmac, randomBytes } from 'node:crypto';
import type { AnswerCheck, MemberSession } from '../src/lib/api.js';
import { isUuidV4 } from '../src/lib/api.js';
import { dailyStreak, dayOf, nextDayStart } from '../src/lib/daily.js';
import { fieldError, type FieldError } from '../src/lib/errors.js';
import type { PlayerAnswer } from '../src/lib/questionTypes.js';
import { settingValues, type AppContext } from './context.js';
import { asOperation } from './dataWrite.js';
import type { Database } from './db.js';
import { HttpError } from './http.js';
import { answerCheck, assertValidAnswer, publicQuestion } from './quizRoutes.js';
import { getCategory } from './repository/categories.js';
import * as repo from './repository/daily.js';
import { getQuestion, type Question } from './repository/questions.js';
import { getSecret, insertSecretIfMissing } from './repository/secrets.js';
import { readSettings } from './repository/settings.js';

/**
 * The Daily Challenge (#110): the same questions for everyone each UTC day.
 *
 * The day's questions are worked out, never stored: each approved question of
 * the included categories gets a score, an HMAC of the day and its ID under a
 * key in `app_secrets` (SEC-8), and the lowest scores are picked, spread
 * across the categories. Drawing writes nothing (BAK-8), nobody can tell the
 * next day's questions without the key, and approving a question mid-day
 * changes the day's set only when its own score is low enough.
 *
 * Visitors check answers without anything being stored. A member's attempt
 * counts from their first answer: it is created then, with the day's
 * questions as they were, and the first answer to each question is final.
 */

/** The `app_secrets` name of the key. */
export const DAILY_KEY_NAME = 'daily_challenge_key';

/**
 * Creates the Daily Challenge key unless the database has one; run at startup
 * before the server listens, and at the end of a restore (BAK-4 step 5), like
 * the quiz attempt key. Returns whether a key was created.
 */
export function ensureDailyKey(db: Database, now = new Date()): boolean {
  return asOperation(() => insertSecretIfMissing(db, DAILY_KEY_NAME, randomBytes(32).toString('base64url'), now));
}

function dailyKey(db: Database) {
  const key = getSecret(db, DAILY_KEY_NAME);
  if (!key) throw new Error('The Daily Challenge key is missing from app_secrets.');
  return key;
}

function settings(context: AppContext) {
  return settingValues(context.config, readSettings(context.db));
}

function requireOpen(context: AppContext) {
  const values = settings(context);
  if (!values['daily.enabled']) throw new HttpError(403, 'daily_closed', 'The Daily Challenge is turned off.');
  return values;
}

/**
 * The IDs of `day`'s questions, in the order they are played: the lowest
 * scores of each included category, taken in turn from the categories, the
 * category with the lowest score first, so one large category cannot fill
 * the challenge.
 */
export function drawDaily(context: AppContext, day: string, count: number): string[] {
  const key = Buffer.from(dailyKey(context.db), 'base64url');
  const score = (id: string) => createHmac('sha256', key).update(`${day}\n${id}`).digest('hex');
  const byCategory = new Map<string, { id: string; score: string }[]>();
  for (const question of repo.dailyPool(context.db)) {
    const list = byCategory.get(question.categoryId) ?? [];
    list.push({ id: question.id, score: score(question.id) });
    byCategory.set(question.categoryId, list);
  }
  const lists = [...byCategory.values()].map((list) => list.sort((a, b) => (a.score < b.score ? -1 : 1)));
  lists.sort((a, b) => (a[0].score < b[0].score ? -1 : 1));
  const picked: string[] = [];
  for (let round = 0; picked.length < count && lists.some((list) => round < list.length); round += 1) {
    for (const list of lists) {
      if (picked.length < count && round < list.length) picked.push(list[round].id);
    }
  }
  return picked;
}

/** The day being played: the client's day must be today's, so a challenge left open past midnight UTC ends. */
function requireToday(day: string, now: Date) {
  if (day !== dayOf(now)) throw new HttpError(409, 'daily_day_over', "That day's challenge is over; start today's.", { params: { day: dayOf(now) } });
}

function playable(question: Question | null): question is Question {
  return question !== null && question.status === 'approved';
}

/** One of the day's questions as anyone sees it, with its place and category (API-3). */
function dailyQuestion(context: AppContext, question: Question, position: number, random: () => number) {
  const category = getCategory(context.db, question.categoryId)!;
  return { position, category: { shortName: category.shortName, name: category.name }, ...publicQuestion(question, random) };
}

/** Today's challenge as anyone sees it: the questions without their answers (API-3). */
export function publicDaily(context: AppContext, now = new Date(), random: () => number = Math.random) {
  const values = requireOpen(context);
  const day = dayOf(now);
  const questions = drawDaily(context, day, values['daily.questionCount'])
    .map((id) => getQuestion(context.db, id))
    .filter(playable)
    .map((question, position) => dailyQuestion(context, question, position, random));
  return { day, nextDayAt: nextDayStart(now).toISOString(), questions };
}

/** Checks a visitor's answer to one of today's questions. Nothing is stored. */
export function checkDaily(context: AppContext, body: { day: string; questionId: string; answer: PlayerAnswer }, now = new Date()): AnswerCheck {
  const values = requireOpen(context);
  requireToday(body.day, now);
  const questionId = body.questionId.toLowerCase();
  const question = isUuidV4(questionId) && drawDaily(context, body.day, values['daily.questionCount']).includes(questionId) ? getQuestion(context.db, questionId) : null;
  if (!playable(question)) throw new HttpError(404, 'not_found', "The question is not part of today's challenge.");
  assertValidAnswer(question, body.answer);
  return answerCheck(question, body.answer);
}

/**
 * An attempt as its member sees it: each question's outcome once answered,
 * never the answers given. A question no longer playable is left out, so the
 * attempt is finished once no playable question waits for an answer.
 */
function attemptView(db: Database, attempt: repo.DailyAttempt) {
  const waiting = (answer: repo.DailyAnswer) => answer.status === 'pending' && answer.questionId !== null && playable(getQuestion(db, answer.questionId));
  return {
    questionCount: attempt.questionCount,
    correctCount: attempt.correctCount,
    countedCount: attempt.countedCount,
    finished: !attempt.answers.some(waiting),
    answers: attempt.answers.map((answer) => ({
      position: answer.position,
      status: answer.status === 'pending' && !waiting(answer) ? 'left_out' as const : answer.status,
      correct: answer.status === 'answered' && answer.correct,
    })),
  };
}

export class DailyService {
  constructor(
    private readonly context: AppContext,
    private readonly member: MemberSession,
    private readonly now: () => Date = () => new Date(),
    private readonly random: () => number = Math.random,
  ) {}

  private get db() {
    return this.context.db;
  }

  private streak(today: string) {
    return dailyStreak(repo.finishedDays(this.db, this.member.id), today);
  }

  /**
   * Today's challenge for the member: their attempt's questions once they
   * have one (still playable ones only), otherwise the day's draw; the attempt
   * so far, and their streak. Reading writes nothing.
   */
  view() {
    const values = requireOpen(this.context);
    const now = this.now();
    const day = dayOf(now);
    const attempt = repo.getAttempt(this.db, this.member.id, day);
    const ids = attempt
      ? attempt.answers.map((answer) => answer.questionId)
      : drawDaily(this.context, day, values['daily.questionCount']);
    const questions = ids.flatMap((id, position) => {
      const question = id ? getQuestion(this.db, id) : null;
      return playable(question) ? [dailyQuestion(this.context, question, position, this.random)] : [];
    });
    return { day, nextDayAt: nextDayStart(now).toISOString(), questions, attempt: attempt ? attemptView(this.db, attempt) : null, streak: this.streak(day) };
  }

  /**
   * Records the member's answer to one of today's questions and returns its
   * check. The first answer creates the attempt with the day's questions;
   * each question takes one answer (`409 daily_answered` after that). The
   * attempt's questions unapproved or deleted since are left out of it.
   */
  answer(body: { day: string; questionId: string; answer: PlayerAnswer }) {
    const values = requireOpen(this.context);
    const now = this.now();
    requireToday(body.day, now);
    const existing = repo.getAttempt(this.db, this.member.id, body.day);
    const ids = existing ? existing.answers.map((answer) => answer.questionId) : drawDaily(this.context, body.day, values['daily.questionCount']);
    const questionId = body.questionId.toLowerCase();
    const position = isUuidV4(questionId) ? ids.indexOf(questionId) : -1;
    if (position < 0) throw new HttpError(404, 'not_found', "The question is not part of today's challenge.");
    if (existing) this.leaveOutWithdrawn(existing, now);
    const status = existing ? repo.getAttempt(this.db, this.member.id, body.day)!.answers[position].status : 'pending';
    if (status === 'answered') throw new HttpError(409, 'daily_answered', 'This question has been answered already.');
    const question = getQuestion(this.db, questionId);
    if (status === 'left_out' || !playable(question)) throw new HttpError(404, 'not_found', "The question is not part of today's challenge any more.");
    assertValidAnswer(question, body.answer);
    const check = answerCheck(question, body.answer);
    const attempt = existing ?? repo.insertAttempt(this.db, this.member.id, body.day, ids.filter((id): id is string => id !== null), now);
    if (!repo.closeAnswer(this.db, attempt.id, position, { status: 'answered', correct: check.correct }, now)) {
      throw new HttpError(409, 'daily_answered', 'This question has been answered already.');
    }
    const updated = repo.getAttempt(this.db, this.member.id, body.day)!;
    return { attemptId: updated.id, position, check, attempt: attemptView(this.db, updated), streak: this.streak(body.day) };
  }

  /** Closes the attempt's pending questions that were unapproved or deleted since as left out. */
  private leaveOutWithdrawn(attempt: repo.DailyAttempt, now: Date) {
    for (const answer of attempt.answers) {
      if (answer.status === 'pending' && !(answer.questionId && playable(getQuestion(this.db, answer.questionId)))) {
        repo.closeAnswer(this.db, attempt.id, answer.position, { status: 'left_out' }, now);
      }
    }
  }
}

/** The Admin's view of the categories the Daily Challenge draws from. */
export function dailyCategories(context: AppContext) {
  return repo.dailyCategories(context.db);
}

/** Includes or leaves out categories; an unknown or repeated category is a field error. */
export function setDailyCategories(context: AppContext, changes: readonly { id: string; daily: boolean }[]) {
  const known = new Map(repo.dailyCategories(context.db).map((category) => [category.id, category]));
  const problems: FieldError[] = [];
  const seen = new Set<string>();
  const normalized = changes.map((change, index) => {
    const id = change.id.toLowerCase();
    if (!isUuidV4(id) || !known.has(id)) problems.push(fieldError(`categories.${index}`, 'not_allowed', 'No such category.'));
    else if (seen.has(id)) problems.push(fieldError(`categories.${index}`, 'duplicate', 'Each category is listed once.'));
    seen.add(id);
    return { id, daily: change.daily };
  });
  if (problems.length) throw new HttpError(400, 'validation_failed', 'The categories are not valid.', { fields: problems });
  const changed = normalized.filter((change) => known.get(change.id)!.daily !== change.daily);
  repo.setCategoriesDaily(context.db, changed);
  return { categories: repo.dailyCategories(context.db), changed };
}
