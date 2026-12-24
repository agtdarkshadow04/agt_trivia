import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { MemberSession } from '../../src/lib/api.js';
import { dayOf } from '../../src/lib/daily.js';
import { buildApp } from '../app.js';
import { DailyService, drawDaily, publicDaily } from '../daily.js';
import { withDataWrite } from '../dataWrite.js';
import { HttpError } from '../http.js';
import { insertCategory } from '../repository/categories.js';
import { changeQuestionStatus, deleteQuestion, getQuestion, insertQuestion } from '../repository/questions.js';
import { writeSettings } from '../repository/settings.js';
import type { TestContext } from './helpers.js';
import { adminWriteHeaders, createMember, memberCookie, sampleQuestion, seedQuiz, testContext, totalChanges } from './helpers.js';

/**
 * The Daily Challenge (#110): the same questions for everyone each UTC day,
 * drawn without writing anything; visitors' checks store nothing; a member's
 * one attempt a day counts from the first answer, each answer final, and
 * finished days make a streak.
 */

const csrf = { 'x-agt-request': '1' };
const DAY = 86_400_000;
const at = (iso: string) => new Date(iso);

/** The right or a wrong answer to a question; no choices for one that is gone. */
const choices = (context: TestContext, id: string, correct: boolean) =>
  ({ choiceIds: (getQuestion(context.db, id.toLowerCase())?.choices ?? []).filter((choice) => choice.isCorrect === correct).map((choice) => choice.id) });
const right = (context: TestContext, id: string) => choices(context, id, true);
const wrong = (context: TestContext, id: string) => choices(context, id, false);

async function expectError(work: () => unknown, statusCode: number, error: string) {
  await assert.rejects(async () => work(), (thrown: unknown) => {
    assert.ok(thrown instanceof HttpError, String(thrown));
    assert.equal(thrown.statusCode, statusCode);
    assert.equal(thrown.error, error);
    return true;
  });
}

/** A context with three categories of approved questions. */
async function seeded() {
  const context = testContext();
  const { category: space } = await seedQuiz(context, 6);
  const ids = await withDataWrite(context.operations, () => {
    const history = insertCategory(context.db, { shortName: 'history', name: 'History', description: 'Old things.', priority: 20 });
    const lore = insertCategory(context.db, { shortName: 'lore', name: 'Lore', description: 'Stories.', priority: 30 });
    for (let index = 0; index < 6; index += 1) {
      insertQuestion(context.db, sampleQuestion(history.id, `History ${index + 1}`));
      insertQuestion(context.db, sampleQuestion(lore.id, `Lore ${index + 1}`));
    }
    return { space: space.id, history: history.id, lore: lore.id };
  });
  return { context, ...ids };
}

describe('the Daily Challenge draw (#110)', () => {
  let context: TestContext;
  let categories: { space: string; history: string; lore: string };
  before(async () => {
    const { context: created, ...ids } = await seeded();
    context = created;
    categories = ids;
  });
  after(() => context.close());

  it('is the same all day, different the next day, spread across the categories, and writes nothing', () => {
    const changes = totalChanges(context);
    const morning = publicDaily(context, at('2031-05-04T00:00:00.000Z'));
    const evening = publicDaily(context, at('2031-05-04T23:59:59.999Z'));
    assert.equal(morning.day, '2031-05-04');
    assert.equal(morning.nextDayAt, '2031-05-05T00:00:00.000Z');
    assert.deepEqual(morning.questions.map((question) => question.id), evening.questions.map((question) => question.id));
    assert.equal(morning.questions.length, 5, 'daily.questionCount defaults to 5');
    assert.deepEqual(morning.questions.map((question) => question.position), [0, 1, 2, 3, 4]);
    const owners = morning.questions.map((question) => getQuestion(context.db, question.id)!.categoryId);
    for (const category of Object.values(categories)) assert.ok(owners.includes(category), 'every category is drawn before any repeats');

    const days = new Set<string>();
    for (let offset = 0; offset < 10; offset += 1) days.add(drawDaily(context, dayOf(new Date(Date.UTC(2031, 4, 4) + offset * DAY)), 5).join());
    assert.ok(days.size >= 9, 'the questions change from day to day');
    assert.equal(totalChanges(context), changes, 'drawing writes nothing (BAK-8)');
  });

  it('never carries an answer, and only draws approved questions of the included categories', async () => {
    const daily = publicDaily(context, at('2031-05-04T12:00:00.000Z'));
    const text = JSON.stringify(daily);
    assert.ok(!/isCorrect|correct|\(right\)"?,"isCorrect|reviewNote|secret note|Hidden/.test(text.replace(/"multiAnswer":(true|false)/g, '')));
    for (const question of daily.questions) assert.equal(getQuestion(context.db, question.id)!.status, 'approved');

    await withDataWrite(context.operations, () => context.db.connection.prepare('UPDATE categories SET daily = 0 WHERE id != ?').run(categories.lore));
    try {
      const only = drawDaily(context, '2031-05-04', 5).map((id) => getQuestion(context.db, id)!.categoryId);
      assert.deepEqual(new Set(only), new Set([categories.lore]));
    } finally {
      await withDataWrite(context.operations, () => context.db.connection.prepare('UPDATE categories SET daily = 1').run());
    }
  });

  it('keeps a day\'s other questions when one is approved or withdrawn mid-day', async () => {
    const before = drawDaily(context, '2031-05-04', 5);
    const added = await withDataWrite(context.operations, () => {
      for (let index = 0; index < 3; index += 1) insertQuestion(context.db, sampleQuestion(categories.space, `Late ${index}`));
      return drawDaily(context, '2031-05-04', 5);
    });
    // A new question takes a place only when its own score is low enough: most of the day stays.
    assert.ok(added.filter((id) => before.includes(id)).length >= 3);
  });

  it('is turned off with daily.enabled, and gives as many questions as there are', async () => {
    await withDataWrite(context.operations, () => writeSettings(context.db, { 'daily.enabled': false }));
    await expectError(() => publicDaily(context), 403, 'daily_closed');
    await withDataWrite(context.operations, () => writeSettings(context.db, { 'daily.enabled': true, 'daily.questionCount': 20 }));
    assert.equal(publicDaily(context).questions.length, 20);
    await withDataWrite(context.operations, () => writeSettings(context.db, { 'daily.questionCount': 5 }));
  });
});

describe('a member\'s Daily Challenge (#110)', () => {
  let context: TestContext;
  let member: MemberSession;
  let other: MemberSession;
  let clock: Date;
  before(async () => {
    ({ context } = await seeded());
    const created = await createMember(context, 'd.player');
    const second = await createMember(context, 'd.other');
    member = { id: created.id, username: created.username, displayName: created.displayName, role: created.role, authSource: 'local' };
    other = { id: second.id, username: second.username, displayName: second.displayName, role: second.role, authSource: 'local' };
  });
  after(() => context.close());

  const service = (who = member) => new DailyService(context, who, () => clock);
  const answer = (who: MemberSession, questionId: string, correct: boolean, day = dayOf(clock)) =>
    withDataWrite(context.operations, () => service(who).answer({ day, questionId, answer: correct ? right(context, questionId) : wrong(context, questionId) }));

  it('starts with the first answer, takes one answer per question, and finishes the day', async () => {
    clock = at('2031-06-01T10:00:00.000Z');
    const changes = totalChanges(context);
    const view = service().view();
    assert.equal(view.attempt, null);
    assert.deepEqual(view.streak, { current: 0, best: 0 });
    assert.equal(totalChanges(context), changes, 'reading writes nothing');
    const ids = view.questions.map((question) => question.id);

    const first = await answer(member, ids[0], true);
    assert.equal(first.check.correct, true);
    assert.equal(first.attempt.correctCount, 1);
    assert.equal(first.attempt.finished, false);
    assert.deepEqual(first.attempt.answers.map((entry) => entry.status), ['answered', 'pending', 'pending', 'pending', 'pending']);

    await expectError(() => answer(member, ids[0], true), 409, 'daily_answered');
    await expectError(() => answer(member, ids[0].toUpperCase(), false), 409, 'daily_answered');

    for (const [index, id] of ids.slice(1).entries()) await answer(member, id, index % 2 === 0);
    const finished = service().view();
    assert.equal(finished.attempt!.finished, true);
    assert.equal(finished.attempt!.correctCount, 3);
    assert.equal(finished.attempt!.countedCount, 5);
    assert.deepEqual(finished.attempt!.answers.map((entry) => entry.correct), [true, true, false, true, false]);
    assert.deepEqual(finished.streak, { current: 1, best: 1 });
    // Another member's day is their own.
    assert.equal(service(other).view().attempt, null);
  });

  it('keeps an attempt\'s questions when the categories change, and leaves out withdrawn ones', async () => {
    clock = at('2031-06-02T09:00:00.000Z');
    const ids = service().view().questions.map((question) => question.id);
    await answer(member, ids[0], true);
    // The Admin leaves out every category: the attempt keeps its questions; a new attempt would have none.
    await withDataWrite(context.operations, () => context.db.connection.prepare('UPDATE categories SET daily = 0').run());
    assert.deepEqual(service().view().questions.map((question) => question.id), ids);
    assert.equal(service(other).view().questions.length, 0);
    await withDataWrite(context.operations, () => context.db.connection.prepare('UPDATE categories SET daily = 1').run());

    // One question is unapproved, another deleted, before the member answers them.
    const unapproved = getQuestion(context.db, ids[1])!;
    const removed = getQuestion(context.db, ids[2])!;
    await withDataWrite(context.operations, () => {
      changeQuestionStatus(context.db, unapproved.id, unapproved.version, 'approved', { status: 'draft', approvedBy: null, approvedAt: null, reviewNote: '' }, member.id, clock);
      deleteQuestion(context.db, removed.id, removed.version, clock);
    });
    assert.deepEqual(service().view().questions.map((question) => question.id), [ids[0], ids[3], ids[4]]);
    assert.deepEqual(service().view().attempt!.answers.map((entry) => entry.status), ['answered', 'left_out', 'left_out', 'pending', 'pending']);
    await expectError(() => answer(member, ids[1], true), 404, 'not_found');
    await expectError(() => answer(member, ids[2], true), 404, 'not_found');
    await answer(member, ids[3], true);
    const last = await answer(member, ids[4], false);
    assert.equal(last.attempt.finished, true, 'the withdrawn questions do not hold the attempt open');
    assert.deepEqual(last.attempt.answers.map((entry) => entry.status), ['answered', 'left_out', 'left_out', 'answered', 'answered']);
    assert.deepEqual([last.attempt.correctCount, last.attempt.countedCount], [2, 3]);
    assert.deepEqual(last.streak, { current: 2, best: 2 }, 'June 1 and 2 in a row');

    // The next day, the last question waiting is withdrawn after the member's other answers: the day still counts.
    clock = at('2031-06-03T09:00:00.000Z');
    const next = service().view().questions.map((question) => question.id);
    for (const id of next.slice(0, -1)) await answer(member, id, true);
    const final = getQuestion(context.db, next[next.length - 1])!;
    await withDataWrite(context.operations, () => changeQuestionStatus(context.db, final.id, final.version, 'approved', { status: 'draft', approvedBy: null, approvedAt: null, reviewNote: '' }, member.id, clock));
    const view = service().view();
    assert.equal(view.attempt!.finished, true);
    assert.equal(view.attempt!.answers[next.length - 1].status, 'left_out');
    assert.deepEqual(view.streak, { current: 3, best: 3 });

    // Fixed and approved again later that day, it stays left out: the day is settled.
    clock = at('2031-06-03T15:00:00.000Z');
    const draft = getQuestion(context.db, final.id)!;
    await withDataWrite(context.operations, () => changeQuestionStatus(context.db, draft.id, draft.version, 'draft',
      { status: 'approved', approvedBy: member.id, approvedAt: clock.toISOString(), reviewNote: '' }, member.id, clock));
    const settled = service().view();
    assert.equal(settled.attempt!.finished, true);
    assert.equal(settled.attempt!.answers[next.length - 1].status, 'left_out');
    await expectError(() => answer(member, final.id, true), 404, 'not_found');
    assert.deepEqual(settled.streak, { current: 3, best: 3 });
  });

  it('settles a day when it ends: later changes to its questions never change it or the streak', async () => {
    const created = await createMember(context, 'd.settled');
    const player: MemberSession = { id: created.id, username: created.username, displayName: created.displayName, role: created.role, authSource: 'local' };
    const unapprove = (id: string) => withDataWrite(context.operations, () => {
      const question = getQuestion(context.db, id)!;
      changeQuestionStatus(context.db, id, question.version, 'approved', { status: 'draft', approvedBy: null, approvedAt: null, reviewNote: '' }, player.id, clock);
    });
    const approve = (id: string) => withDataWrite(context.operations, () => {
      const question = getQuestion(context.db, id)!;
      changeQuestionStatus(context.db, id, question.version, 'draft', { status: 'approved', approvedBy: player.id, approvedAt: clock.toISOString(), reviewNote: '' }, player.id, clock);
    });

    // August 1: four of five answered, the fifth unpublished before it was answered: a finished day.
    clock = at('2031-08-01T10:00:00.000Z');
    const first = service(player).view().questions.map((question) => question.id);
    for (const id of first.slice(0, -1)) await answer(player, id, true);
    await unapprove(first[4]);
    assert.equal(service(player).view().attempt!.finished, true);
    // August 2: played in full. The next day the fifth question of August 1 is approved again.
    clock = at('2031-08-02T10:00:00.000Z');
    for (const question of service(player).view().questions) await answer(player, question.id, true);
    clock = at('2031-08-03T08:00:00.000Z');
    await approve(first[4]);
    assert.deepEqual(service(player).view().streak, { current: 2, best: 2 }, 're-approving a question keeps the past day finished');

    // August 3: abandoned with one question unanswered. The next day that question is unpublished, then deleted.
    const third = service(player).view().questions.map((question) => question.id);
    for (const id of third.slice(0, -1)) await answer(player, id, true);
    assert.equal(service(player).view().attempt!.finished, false);
    clock = at('2031-08-04T08:00:00.000Z');
    await unapprove(third[4]);
    await withDataWrite(context.operations, () => {
      const question = getQuestion(context.db, third[4])!;
      deleteQuestion(context.db, question.id, question.version, clock);
    });
    assert.deepEqual(service(player).view().streak, { current: 0, best: 2 }, 'the abandoned day stays unfinished');
    clock = at('2031-08-03T12:00:00.000Z');
    assert.equal(service(player).view().attempt!.finished, false);
    assert.equal(service(player).view().attempt!.answers[4].status, 'pending');
  });

  it('refuses an answer for another day, so a challenge left open past midnight UTC ends', async () => {
    clock = at('2031-06-04T23:59:00.000Z');
    const ids = service().view().questions.map((question) => question.id);
    clock = at('2031-06-05T00:00:01.000Z');
    await expectError(() => answer(member, ids[0], true, '2031-06-04'), 409, 'daily_day_over');
    await expectError(() => answer(member, ids[0], true, '2031-06-06'), 409, 'daily_day_over');
    assert.equal(service().view().day, '2031-06-05');
  });

  it('counts the streak in days in a row, alive until a day is missed', async () => {
    const play = async (day: string) => {
      clock = at(`${day}T12:00:00.000Z`);
      for (const question of service(other).view().questions) await answer(other, question.id, true);
    };
    await play('2031-07-01');
    await play('2031-07-02');
    await play('2031-07-03');
    clock = at('2031-07-04T08:00:00.000Z');
    assert.deepEqual(service(other).view().streak, { current: 3, best: 3 }, 'today not played yet');
    clock = at('2031-07-05T08:00:00.000Z');
    assert.deepEqual(service(other).view().streak, { current: 0, best: 3 }, 'a missed day ends it');
    await play('2031-07-05');
    assert.deepEqual(service(other).view().streak, { current: 1, best: 3 });
  });

  it('refuses answers to questions that are not today\'s', async () => {
    clock = at('2031-08-01T10:00:00.000Z');
    const today = new Set(service().view().questions.map((question) => question.id));
    const elsewhere = [...drawDaily(context, '2031-08-02', 20)].find((id) => !today.has(id))!;
    await expectError(() => answer(member, elsewhere, true), 404, 'not_found');
    await expectError(() => withDataWrite(context.operations, () => service().answer({ day: '2031-08-01', questionId: 'not-a-uuid', answer: {} })), 404, 'not_found');
    assert.equal(service().view().attempt, null, 'a refused answer starts no attempt');
  });
});

describe('the Daily Challenge routes (#110)', () => {
  let context: TestContext;
  let app: FastifyInstance;
  let player: Record<string, string>;
  before(async () => {
    ({ context } = await seeded());
    app = buildApp(context);
    await app.ready();
    await createMember(context, 'r.player');
    player = { cookie: await memberCookie(context, 'r.player'), ...csrf };
  });
  after(async () => { await app.close(); context.close(); });

  it('lets visitors play today\'s challenge, storing nothing', async () => {
    const daily = (await app.inject({ url: '/api/daily' })).json();
    assert.equal(daily.day, dayOf(new Date()));
    assert.deepEqual((await app.inject({ url: '/api/home' })).json().daily, { day: daily.day, questionCount: daily.questions.length }, 'the home page section');
    assert.equal(daily.questions[0].category.shortName.length > 0, true);
    const changes = totalChanges(context);
    const id = daily.questions[0].id;
    const checked = await app.inject({ method: 'POST', url: '/api/daily/check', headers: csrf, payload: { day: daily.day, questionId: id, answer: right(context, id) } });
    assert.equal(checked.statusCode, 200, checked.body);
    assert.equal(checked.json().correct, true);
    assert.deepEqual(checked.json().correctChoiceIds, right(context, id).choiceIds);
    // Asked again, the same answer: a visitor's check stores nothing.
    assert.equal((await app.inject({ method: 'POST', url: '/api/daily/check', headers: csrf, payload: { day: daily.day, questionId: id, answer: wrong(context, id) } })).json().correct, false);
    assert.equal(totalChanges(context), changes);

    const noCsrf = await app.inject({ method: 'POST', url: '/api/daily/check', payload: { day: daily.day, questionId: id, answer: right(context, id) } });
    assert.equal(noCsrf.statusCode, 403);
    const old = await app.inject({ method: 'POST', url: '/api/daily/check', headers: csrf, payload: { day: '2000-01-01', questionId: id, answer: right(context, id) } });
    assert.equal(old.statusCode, 409);
    assert.deepEqual([old.json().error, old.json().params], ['daily_day_over', { day: daily.day }]);
    const bad = await app.inject({ method: 'POST', url: '/api/daily/check', headers: csrf, payload: { day: 'today', questionId: id, answer: {} } });
    assert.equal(bad.statusCode, 400);
  });

  it('keeps a member\'s answers, refuses a second one, and audits without the answer', async () => {
    const view = (await app.inject({ url: '/api/member/daily', headers: { cookie: player.cookie } })).json();
    assert.equal(view.attempt, null);
    const id = view.questions[0].id;
    const answered = await app.inject({ method: 'POST', url: '/api/member/daily/answers', headers: player, payload: { day: view.day, questionId: id, answer: wrong(context, id) } });
    assert.equal(answered.statusCode, 200, answered.body);
    assert.equal(answered.json().check.correct, false);
    assert.equal(answered.json().attempt.countedCount, 1);
    const again = await app.inject({ method: 'POST', url: '/api/member/daily/answers', headers: player, payload: { day: view.day, questionId: id, answer: right(context, id) } });
    assert.equal(again.statusCode, 409);
    assert.equal(again.json().error, 'daily_answered');

    const entries = context.logs.listAudit({}, null, 100).filter((entry) => entry.action === 'answerDaily');
    assert.deepEqual(entries.map((entry) => entry.outcome).sort(), ['failure', 'success']);
    const success = entries.find((entry) => entry.outcome === 'success')!;
    assert.equal(success.targetType, 'daily_attempt');
    assert.deepEqual(success.details, { day: view.day, position: 0, finished: false });
    for (const choiceId of [...right(context, id).choiceIds, ...wrong(context, id).choiceIds]) assert.ok(!JSON.stringify(entries).includes(choiceId), 'no answer in the audit log');
  });

  it('is for members only, and closed while daily.enabled is off', async () => {
    assert.equal((await app.inject({ url: '/api/member/daily' })).statusCode, 401);
    const admin = await adminWriteHeaders(context);
    assert.equal((await app.inject({ url: '/api/member/daily', headers: { cookie: admin.cookie } })).statusCode, 401, 'the Admin\'s cookie is not a member\'s');
    await withDataWrite(context.operations, () => writeSettings(context.db, { 'daily.enabled': false }));
    try {
      for (const response of [await app.inject({ url: '/api/daily' }), await app.inject({ url: '/api/member/daily', headers: { cookie: player.cookie } })]) {
        assert.equal(response.statusCode, 403);
        assert.equal(response.json().error, 'daily_closed');
      }
      assert.equal((await app.inject({ url: '/api/settings/public' })).json().daily, false);
      assert.equal((await app.inject({ url: '/api/home' })).json().daily, null, 'no home page section');
    } finally {
      await withDataWrite(context.operations, () => writeSettings(context.db, { 'daily.enabled': true }));
    }
  });

  it('lets only the Admin choose the categories, and audits the change', async () => {
    const admin = await adminWriteHeaders(context);
    assert.equal((await app.inject({ url: '/api/admin/daily/categories', headers: { cookie: player.cookie } })).statusCode, 401);
    const list = (await app.inject({ url: '/api/admin/daily/categories', headers: { cookie: admin.cookie } })).json();
    assert.deepEqual(list.map((category: { shortName: string; daily: boolean; questionCount: number }) => [category.shortName, category.daily, category.questionCount]), [
      ['history', true, 6], ['lore', true, 6], ['space', true, 6],
    ]);
    const lore = list.find((category: { shortName: string }) => category.shortName === 'lore').id;
    const changed = await app.inject({ method: 'PUT', url: '/api/admin/daily/categories', headers: admin, payload: { categories: [{ id: lore, daily: false }] } });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(changed.json().categories.find((category: { id: string }) => category.id === lore).daily, false);
    const audit = context.logs.listAudit({}, null, 200).find((entry) => entry.action === 'replaceDailyCategories')!;
    assert.deepEqual(audit.details, { included: [], excluded: [lore] });
    const unknown = await app.inject({ method: 'PUT', url: '/api/admin/daily/categories', headers: admin, payload: { categories: [{ id: '00000000-0000-4000-8000-000000000000', daily: true }] } });
    assert.equal(unknown.statusCode, 400);
    const twice = await app.inject({ method: 'PUT', url: '/api/admin/daily/categories', headers: admin, payload: { categories: [{ id: lore, daily: true }, { id: lore, daily: true }] } });
    assert.equal(twice.statusCode, 400);
  });

  it('refuses answers during a restore (BAK-8)', async () => {
    const view = (await app.inject({ url: '/api/member/daily', headers: { cookie: player.cookie } })).json();
    const id = view.questions[1].id;
    await context.operations.begin('restore');
    try {
      const refused = await app.inject({ method: 'POST', url: '/api/member/daily/answers', headers: player, payload: { day: view.day, questionId: id, answer: right(context, id) } });
      assert.equal(refused.statusCode, 503);
      assert.equal(refused.json().error, 'maintenance');
    } finally {
      context.operations.end('idle');
    }
  });
});
