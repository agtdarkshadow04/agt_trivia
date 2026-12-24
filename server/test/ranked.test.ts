import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { withDataWrite } from '../dataWrite.js';
import { abandonedRuns, closeAbandonedRuns, RankedService, startAbandonedRunCloser } from '../ranked.js';
import { insertCategory } from '../repository/categories.js';
import { getMember, setLeaderboardOptIn, toSession, updateMember } from '../repository/members.js';
import { getQuestion, insertQuestion, type Question } from '../repository/questions.js';
import type { TestContext } from './helpers.js';
import { adminCookie, createMember, memberCookie, sampleQuestion, seedQuiz, testContext } from './helpers.js';

/**
 * Ranked mode (#66): the server draws, shows, times and grades every run, and
 * never says whether an answer was right; ratings, the board, the Admin's
 * categories, and who may do what.
 */

const csrf = { 'x-agt-request': '1' };
const config = (extra = '') => `ranked:\n  enabled: true\n  questionsPerRun: 3\n  secondsPerQuestion: 20\n${extra}`;

/** The correct choice IDs of a seeded question. */
const rightOf = (question: Question) => question.choices.filter((choice) => choice.isCorrect).map((choice) => choice.id);
const wrongOf = (question: Question) => question.choices.filter((choice) => !choice.isCorrect).map((choice) => choice.id).slice(0, 1);

/** Adds `count` approved questions to a new category, for a pool larger than one run. */
async function addCategory(context: TestContext, shortName: string, count: number) {
  return withDataWrite(context.operations, () => {
    const category = insertCategory(context.db, { shortName, name: `Category ${shortName}`, description: 'd', priority: 5 });
    const questions = Array.from({ length: count }, (_, index) => insertQuestion(context.db, sampleQuestion(category.id, `${shortName} ${index + 1}`)));
    return { category, questions };
  });
}

/** A service for `username` on a clock the test moves. */
function clocked(context: TestContext, username: string) {
  const id = (context.db.connection.prepare('SELECT id FROM members WHERE username = ?').get(username) as { id: string }).id;
  const clock = { now: new Date(Date.UTC(2031, 0, 1)) };
  const service = new RankedService(context, toSession(getMember(context.db, id)!), () => clock.now);
  const write = <T>(work: (ranked: RankedService) => T) => withDataWrite(context.operations, () => work(service));
  const advance = (ms: number) => { clock.now = new Date(clock.now.getTime() + ms); };
  return { id, clock, service, write, advance };
}

describe('ranked runs over HTTP (#66)', () => {
  // No cooldown: the same 4 questions serve every run of this suite.
  const context = testContext(config('  cooldownDays: 0\n'));
  let app: FastifyInstance;
  let questions: Question[];
  let player: string;
  const byPrompt = new Map<string, Question>();

  before(async () => {
    app = buildApp(context);
    await app.ready();
    ({ questions } = await seedQuiz(context, 4));
    for (const question of questions) byPrompt.set(question.prompt, question);
    // #106: explanations are never part of a ranked run.
    context.db.connection.prepare("UPDATE questions SET explanation = 'Explained in practice only', source_url = 'https://example.org/practice'").run();
    await createMember(context, 'r.player', 'Player');
    await createMember(context, 'r.other', 'Player');
    player = await memberCookie(context, 'r.player');
  });
  after(async () => { await app.close(); context.close(); });

  const as = (cookie: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({
    method, url, headers: { cookie, ...(method === 'GET' ? {} : csrf) }, ...(payload ? { payload } : {}),
  });

  it('needs a member session and the CSRF header, and never takes the Admin session', async () => {
    assert.equal((await app.inject({ method: 'POST', url: '/api/member/ranked/runs', headers: csrf })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/member/ranked/runs', headers: { cookie: player } })).json().error, 'csrf');
    const admin = await adminCookie(context);
    assert.equal((await as(admin, 'POST', '/api/member/ranked/runs')).statusCode, 401);
    assert.equal((await app.inject({ url: '/api/member/ranked/me' })).statusCode, 401);
  });

  it('plays a run to the end without ever saying which answers were right', async () => {
    const started = await as(player, 'POST', '/api/member/ranked/runs');
    assert.equal(started.statusCode, 201);
    const { run } = started.json();
    assert.deepEqual(started.json().notices, []);
    assert.equal(run.status, 'active');
    assert.equal(run.questionCount, 3);
    assert.equal(run.totals, null);

    const bodies: string[] = [];
    const prompts = new Set<string>();
    let right = 0;
    for (let position = 0; position < 3; position += 1) {
      const step = await as(player, 'POST', `/api/member/ranked/runs/${run.id}/next`);
      assert.equal(step.statusCode, 200);
      bodies.push(step.body);
      const { question } = step.json();
      assert.equal(question.position, position);
      assert.equal(question.multi, false);
      assert.deepEqual(Object.keys(question.choices[0]).sort(), ['id', 'text']);
      assert.equal(Date.parse(question.deadline) - Date.parse(question.servedAt), 20_000);
      assert.ok(question.remainingMs > 19_000 && question.remainingMs <= 20_000);
      prompts.add(question.prompt);
      // The first two answered right, the last wrong.
      const seeded = byPrompt.get(question.prompt)!;
      const choiceIds = position < 2 ? rightOf(seeded) : wrongOf(seeded);
      if (position < 2) right += 1;
      const answered = await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position, choiceIds });
      assert.equal(answered.statusCode, 200);
      bodies.push(answered.body);
      assert.equal(answered.json().late, false);
      assert.deepEqual(Object.keys(answered.json()).sort(), ['late', 'run']);
      if (position < 2) assert.equal(answered.json().run.totals, null, 'no totals while the run is active');
    }
    assert.equal(prompts.size, 3, 'three different questions');
    // Nothing until the end says what was right: no correct flags, correct choices or running score.
    for (const body of bodies.slice(0, -1)) assert.doesNotMatch(body, /isCorrect|correctChoiceIds|"correct"|"score"|"points"/);
    for (const body of bodies) assert.doesNotMatch(body, /explanation|Explained|sourceUrl|example\.org/, 'no explanation during a ranked run (#106)');

    const finished = (await as(player, 'GET', `/api/member/ranked/runs/${run.id}`)).json();
    assert.equal(finished.status, 'finished');
    assert.doesNotMatch(JSON.stringify(finished), /explanation|Explained|sourceUrl/);
    assert.equal(finished.closedCount, 3);
    assert.equal(finished.totals.correctCount, right);
    assert.equal(finished.totals.countedCount, 3);
    // Two correct answers in a row: at least 2 × 100, plus the streak bonus of the second.
    assert.ok(finished.totals.score >= 210 && finished.totals.score <= 310, String(finished.totals.score));
    assert.equal(finished.totals.rating, finished.totals.score);
    assert.equal(finished.totals.ratingChange, null);
    assert.equal((await as(player, 'POST', `/api/member/ranked/runs/${run.id}/next`)).json().error, 'run_not_active');

    const mine = (await as(player, 'GET', '/api/member/ranked/me')).json();
    assert.equal(mine.enabled, true);
    assert.equal(mine.questionsPerRun, 3);
    assert.equal(mine.secondsPerQuestion, 20);
    assert.equal(mine.rating, finished.totals.score);
    assert.equal(mine.runs, 1);
    assert.equal(mine.provisional, true);
    assert.equal(mine.rank, null);
    assert.equal(mine.activeRunId, null);
    assert.deepEqual(mine.history.map((entry: { id: string; status: string }) => [entry.id, entry.status]), [[run.id, 'finished']]);
  });

  it('takes only the first answer to the question being shown, and shows it again with the same deadline', async () => {
    const { run } = (await as(player, 'POST', '/api/member/ranked/runs')).json();
    const early = await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position: 0, choiceIds: [questions[0].choices[0].id] });
    assert.equal(early.json().error, 'question_not_current', 'nothing to answer before it is shown');
    const first = (await as(player, 'POST', `/api/member/ranked/runs/${run.id}/next`)).json().question;
    const again = (await as(player, 'POST', `/api/member/ranked/runs/${run.id}/next`)).json().question;
    assert.equal(again.position, 0);
    assert.equal(again.deadline, first.deadline, 'asking again does not restart the time');
    assert.ok(again.remainingMs <= first.remainingMs);
    const seeded = byPrompt.get(first.prompt)!;
    assert.equal((await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position: 1, choiceIds: rightOf(seeded) })).json().error, 'question_not_current');
    assert.equal((await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position: 0, choiceIds: [] })).json().fields[0].code, 'too_few');
    const foreign = byPrompt.get([...byPrompt.keys()].find((prompt) => prompt !== first.prompt)!)!;
    assert.equal((await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position: 0, choiceIds: rightOf(foreign) })).json().fields[0].code, 'not_allowed');
    assert.equal((await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position: 0, choiceIds: rightOf(seeded) })).statusCode, 200);
    assert.equal((await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position: 0, choiceIds: wrongOf(seeded) })).json().error, 'question_not_current', 'the first answer is final');
    // Undeclared properties are refused by the schema.
    assert.equal((await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position: 1, choiceIds: [], correct: true })).statusCode, 400);
  });

  it("keeps one active run per member, forfeits it on a new start, and hides other members' runs", async () => {
    const { run: open } = (await as(player, 'POST', '/api/member/ranked/runs')).json();
    assert.equal((await as(player, 'GET', '/api/member/ranked/me')).json().activeRunId, open.id);
    const other = await memberCookie(context, 'r.other');
    assert.equal((await as(other, 'GET', `/api/member/ranked/runs/${open.id}`)).statusCode, 404);
    assert.equal((await as(other, 'POST', `/api/member/ranked/runs/${open.id}/next`)).statusCode, 404);
    assert.equal((await as(player, 'GET', '/api/member/ranked/runs/not-a-uuid')).statusCode, 404);
    const { run: fresh } = (await as(player, 'POST', '/api/member/ranked/runs')).json();
    const forfeited = (await as(player, 'GET', `/api/member/ranked/runs/${open.id}`)).json();
    assert.equal(forfeited.status, 'forfeited');
    assert.equal(forfeited.totals.score, 0);
    assert.equal(forfeited.totals.countedCount, 3);
    assert.equal((await as(player, 'GET', '/api/member/ranked/me')).json().activeRunId, fresh.id);
  });

  it('audits each step by run and position, never the answers chosen', async () => {
    const { run } = (await as(player, 'POST', '/api/member/ranked/runs')).json();
    const { question } = (await as(player, 'POST', `/api/member/ranked/runs/${run.id}/next`)).json();
    const choiceIds = rightOf(byPrompt.get(question.prompt)!);
    await as(player, 'POST', `/api/member/ranked/runs/${run.id}/answers`, { position: 0, choiceIds });
    const entries = context.logs.listAudit({}, null, 500).filter((entry) => entry.targetId === run.id);
    assert.deepEqual(entries.map((entry) => entry.action).sort(), ['answerRankedQuestion', 'nextRankedQuestion', 'startRankedRun']);
    for (const entry of entries) {
      assert.equal(entry.actorType, 'member');
      assert.doesNotMatch(JSON.stringify(entry), new RegExp(choiceIds[0]));
    }
  });
});

describe('ranked timing and scoring (#66)', () => {
  const context = testContext(config());
  let questions: Question[];
  const byId = new Map<string, Question>();
  const byPrompt = new Map<string, Question>();
  before(async () => {
    ({ questions } = await seedQuiz(context, 3));
    for (const question of questions) { byId.set(question.id, question); byPrompt.set(question.prompt, question); }
    for (const name of ['t.fast', 't.slow', 't.gone']) await createMember(context, name);
  });
  after(() => context.close());

  it('adds a speed bonus falling to 0 at the limit, and a streak bonus for answers in a row', async () => {
    const { write, advance } = clocked(context, 't.fast');
    const run = await write((ranked) => ranked.start());
    const elapsed = [0, 10_000, 20_000];
    for (const ms of elapsed) {
      const { question } = await write((ranked) => ranked.next(run.id));
      advance(ms);
      await write((ranked) => ranked.answer(run.id, question!.position, { choiceIds: rightOf(byPrompt.get(question!.prompt)!) }));
    }
    const { totals } = await write((ranked) => ranked.get(run.id));
    // 150 + (125 + 10) + (100 + 20).
    assert.equal(totals!.score, 405);
    assert.equal(totals!.correctCount, 3);
    assert.equal(totals!.averageAnswerMs, 10_000);
  });

  it('scores a late answer 0, expires an unanswered question, and lets a miss end the streak', async () => {
    const { write, advance } = clocked(context, 't.slow');
    const run = await write((ranked) => ranked.start());
    // In time, right: 150. Within the 2-second allowance, right: 100, no streak bonus after a late answer.
    let { question } = await write((ranked) => ranked.next(run.id));
    await write((ranked) => ranked.answer(run.id, question!.position, { choiceIds: rightOf(byPrompt.get(question!.prompt)!) }));
    ({ question } = await write((ranked) => ranked.next(run.id)));
    advance(22_500);
    const late = await write((ranked) => ranked.answer(run.id, question!.position, { choiceIds: rightOf(byPrompt.get(question!.prompt)!) }));
    assert.equal(late.late, true);
    // The third question is shown, then never answered: asking again after its time expires it and ends the run.
    await write((ranked) => ranked.next(run.id));
    advance(30_000);
    const last = await write((ranked) => ranked.next(run.id));
    assert.equal(last.question, null);
    assert.equal(last.run.status, 'finished');
    assert.equal(last.run.totals!.score, 150);
    assert.equal(last.run.totals!.correctCount, 1);
    assert.equal(last.run.totals!.averageAnswerMs, 0);
  });

  it('leaves out a question unapproved during the run, without counting it', async () => {
    const { write } = clocked(context, 't.gone');
    const run = await write((ranked) => ranked.start());
    const { question } = await write((ranked) => ranked.next(run.id));
    const target = byPrompt.get(question!.prompt)!;
    await withDataWrite(context.operations, () => context.db.connection.prepare("UPDATE questions SET status = 'draft' WHERE id = ?").run(target.id));
    try {
      const answered = await write((ranked) => ranked.answer(run.id, question!.position, { choiceIds: rightOf(target) }));
      assert.equal(answered.late, false);
      for (let index = 0; index < 2; index += 1) {
        const step = await write((ranked) => ranked.next(run.id));
        await write((ranked) => ranked.answer(run.id, step.question!.position, { choiceIds: rightOf(byPrompt.get(step.question!.prompt)!) }));
      }
      const { totals } = await write((ranked) => ranked.get(run.id));
      assert.equal(totals!.countedCount, 2);
      assert.equal(totals!.correctCount, 2);
    } finally {
      await withDataWrite(context.operations, () => context.db.connection.prepare("UPDATE questions SET status = 'approved' WHERE id = ?").run(target.id));
    }
  });

  it('deletes a member\'s runs with the member', async () => {
    const { id } = clocked(context, 't.gone');
    const before = (context.db.connection.prepare('SELECT count(*) AS count FROM ranked_runs WHERE member_id = ?').get(id) as { count: number }).count;
    assert.ok(before > 0);
    await withDataWrite(context.operations, () => context.db.connection.prepare('DELETE FROM members WHERE id = ?').run(id));
    assert.equal((context.db.connection.prepare('SELECT count(*) AS count FROM ranked_runs WHERE member_id = ?').get(id) as { count: number }).count, 0);
    assert.equal((context.db.connection.prepare('SELECT count(*) AS count FROM ranked_answers WHERE run_id NOT IN (SELECT id FROM ranked_runs)').get() as { count: number }).count, 0);
  });
});

describe('ranked runs with other question types (#100)', () => {
  const context = testContext(config());
  const byPrompt = new Map<string, Question>();
  before(async () => {
    await withDataWrite(context.operations, () => {
      const category = insertCategory(context.db, { shortName: 'types', name: 'Types', description: 'd', priority: 5 });
      const empty = { choices: [] };
      for (const question of [
        sampleQuestion(category.id, 'Gravity?', { ...empty, type: 'numeric', numeric: { answer: 9.8, tolerance: 0.1, unit: 'm/s²' } }),
        sampleQuestion(category.id, 'Guide?', { ...empty, type: 'short_answer', acceptedAnswers: ['Atlas'] }),
        sampleQuestion(category.id, 'Order?', { ...empty, type: 'ordering', items: ['One', 'Two', 'Three'] }),
      ]) {
        const stored = insertQuestion(context.db, question);
        byPrompt.set(stored.prompt, stored);
      }
    });
    await createMember(context, 't.types');
  });
  after(() => context.close());

  const rightAnswer = (question: Question) => (question.type === 'numeric' ? { number: 9.79 }
    : question.type === 'short_answer' ? { text: 'atlas' }
      : { order: question.choices.map((item) => item.id) });

  it('shows each type without its answer, refuses an empty or foreign answer, and grades the rest', async () => {
    const { write } = clocked(context, 't.types');
    const run = await write((ranked) => ranked.start());
    for (let index = 0; index < 3; index += 1) {
      const { question } = await write((ranked) => ranked.next(run.id));
      const stored = byPrompt.get(question!.prompt)!;
      assert.equal(question!.type, stored.type);
      assert.equal(question!.unit, stored.type === 'numeric' ? 'm/s²' : '');
      assert.equal(question!.choices.length, stored.type === 'ordering' ? 3 : 0);
      const field = stored.type === 'numeric' ? 'number' : stored.type === 'short_answer' ? 'text' : 'order';
      // A ranked answer is required, and only in the question's own field.
      await assert.rejects(write((ranked) => ranked.answer(run.id, question!.position, {})), (error: { fields: { field: string }[] }) => error.fields[0].field === field);
      await assert.rejects(write((ranked) => ranked.answer(run.id, question!.position, { choiceIds: ['x'] })), (error: { fields: { field: string; code: string }[] }) => (
        error.fields[0].field === 'choiceIds' && error.fields[0].code === 'not_allowed'
      ));
      const answered = await write((ranked) => ranked.answer(run.id, question!.position, rightAnswer(stored)));
      assert.equal('correct' in answered, false, 'a ranked answer never says whether it was right');
    }
    const { totals } = await write((ranked) => ranked.get(run.id));
    assert.equal(totals!.correctCount, 3);
    assert.equal(totals!.countedCount, 3);
  });
});

describe('ranked time limits per question type (#105)', () => {
  // A base of 20 seconds: Numeric gets 30, Short answer and Ordering 40.
  const context = testContext(config());
  const byPrompt = new Map<string, Question>();
  before(async () => {
    await withDataWrite(context.operations, () => {
      const category = insertCategory(context.db, { shortName: 'timed', name: 'Timed', description: 'd', priority: 5 });
      const empty = { choices: [] };
      for (const question of [
        sampleQuestion(category.id, 'Gravity?', { ...empty, type: 'numeric', numeric: { answer: 9.8, tolerance: 0.1, unit: 'm/s²' } }),
        sampleQuestion(category.id, 'Guide?', { ...empty, type: 'short_answer', acceptedAnswers: ['Atlas'] }),
        sampleQuestion(category.id, 'Order?', { ...empty, type: 'ordering', items: ['One', 'Two', 'Three'] }),
      ]) {
        const stored = insertQuestion(context.db, question);
        byPrompt.set(stored.prompt, stored);
      }
    });
    for (const name of ['l.limits', 'l.left', 'l.old']) await createMember(context, name);
  });
  after(() => context.close());

  const limits: Record<string, number> = { numeric: 30_000, short_answer: 40_000, ordering: 40_000 };
  const rightAnswer = (question: Question) => (question.type === 'numeric' ? { number: 9.8 }
    : question.type === 'short_answer' ? { text: 'Atlas' }
      : { order: question.choices.map((item) => item.id) });
  const storedLimit = (runId: string, position: number) => (context.db.connection
    .prepare('SELECT limit_ms AS limitMs FROM ranked_answers WHERE run_id = ? AND position = ?').get(runId, position) as { limitMs: number | null }).limitMs;

  it('gives each question its type\'s limit, stores it when shown, and scores speed against it', async () => {
    const { write, advance } = clocked(context, 'l.limits');
    const run = await write((ranked) => ranked.start());
    for (let position = 0; position < 3; position += 1) {
      assert.equal(storedLimit(run.id, position), null, 'no limit before the question is shown');
      const { question } = await write((ranked) => ranked.next(run.id));
      const stored = byPrompt.get(question!.prompt)!;
      const limitMs = limits[stored.type];
      assert.equal(question!.limitMs, limitMs, stored.type);
      assert.equal(Date.parse(question!.deadline) - Date.parse(question!.servedAt), limitMs);
      assert.equal(question!.remainingMs, limitMs);
      assert.equal(storedLimit(run.id, position), limitMs);
      // Three quarters of its own limit: in time even past the base 20 seconds, with a quarter of the speed bonus.
      advance(limitMs * 0.75);
      const shownAgain = await write((ranked) => ranked.next(run.id));
      assert.equal(shownAgain.question!.limitMs, limitMs, 'shown again with the same limit');
      assert.equal(shownAgain.question!.remainingMs, limitMs / 4);
      const answered = await write((ranked) => ranked.answer(run.id, position, rightAnswer(stored)));
      assert.equal(answered.late, false, stored.type);
    }
    const { totals } = await write((ranked) => ranked.get(run.id));
    assert.equal(totals!.correctCount, 3);
    // 3 × (100 + 50 × ¼, rounded) and the streak bonus of 10 + 20.
    assert.equal(totals!.score, 3 * 113 + 30);
  });

  it('closes a run left before its first question only once every question\'s own limit has run out', async () => {
    const { clock, write } = clocked(context, 'l.left');
    const run = await write((ranked) => ranked.start());
    const started = clock.now.getTime();
    const end = started + 30_000 + 40_000 + 40_000 + 3 * 2_000;
    assert.equal(abandonedRuns(context, new Date(end)).length, 0, 'not before the longer limits have run out');
    assert.deepEqual(abandonedRuns(context, new Date(end + 1)).map((entry) => entry.id), [run.id]);
  });

  it('keeps the base limit for a question shown before limits were stored', async () => {
    const { write, advance } = clocked(context, 'l.old');
    const run = await write((ranked) => ranked.start());
    await write((ranked) => ranked.next(run.id));
    context.db.connection.prepare('UPDATE ranked_answers SET limit_ms = NULL WHERE run_id = ? AND position = 0').run(run.id);
    const { question } = await write((ranked) => ranked.next(run.id));
    assert.equal(question!.limitMs, 20_000);
    advance(25_000);
    const answered = await write((ranked) => ranked.answer(run.id, 0, rightAnswer(byPrompt.get(question!.prompt)!)));
    assert.equal(answered.late, true, 'late against the base limit');
  });
});

describe('abandoned ranked runs (#99)', () => {
  // 3 questions of 20 seconds: each gets 22 seconds with the allowance.
  const context = testContext(config());
  const step = 22_000;
  let questions: Question[];
  const byPrompt = new Map<string, Question>();
  before(async () => {
    ({ questions } = await seedQuiz(context, 3));
    for (const question of questions) byPrompt.set(question.prompt, question);
    for (const name of ['a.left', 'a.middle', 'a.back', 'a.job', 'a.busy']) await createMember(context, name);
  });
  after(() => context.close());

  const status = (runId: string) => (context.db.connection.prepare('SELECT status FROM ranked_runs WHERE id = ?').get(runId) as { status: string }).status;
  const closeAt = (now: Date) => withDataWrite(context.operations, () => closeAbandonedRuns(context, now));

  it('closes a run left before its first question once every question\'s time has run out, and counts it', async () => {
    const { clock, write, service } = clocked(context, 'a.left');
    const run = await write((ranked) => ranked.start());
    const started = clock.now.getTime();
    assert.equal(await closeAt(new Date(started + 3 * step)), 0, 'not before its time has run out');
    assert.equal(status(run.id), 'active');
    assert.equal(await closeAt(new Date(started + 3 * step + 1)), 1);
    assert.equal(status(run.id), 'finished');
    const view = service.get(run.id);
    assert.equal(view.totals!.score, 0);
    assert.equal(view.totals!.countedCount, 3, 'every question expired and counts');
    assert.equal(service.mine().runs, 1, 'the run counts towards the rating');
    assert.equal(service.mine().activeRunId, null);
  });

  it('counts from the last question shown, and keeps what was scored', async () => {
    const { clock, write, advance, service } = clocked(context, 'a.middle');
    const run = await write((ranked) => ranked.start());
    advance(60_000);
    const { question } = await write((ranked) => ranked.next(run.id));
    const servedAt = clock.now.getTime();
    await write((ranked) => ranked.answer(run.id, question!.position, { choiceIds: rightOf(byPrompt.get(question!.prompt)!) }));
    // The member left after answering the first question: it and the two after it each get their time.
    assert.deepEqual(abandonedRuns(context, new Date(servedAt + 3 * step)), []);
    assert.equal(await closeAt(new Date(servedAt + 3 * step)), 0);
    assert.equal(await closeAt(new Date(servedAt + 3 * step + 1)), 1);
    const { totals } = service.get(run.id);
    assert.equal(totals!.score, 150);
    assert.equal(totals!.correctCount, 1);
    assert.equal(totals!.countedCount, 3);
  });

  it('leaves a run in progress alone, and a member back after the time ran out finds it finished', async () => {
    const { write, advance } = clocked(context, 'a.back');
    const run = await write((ranked) => ranked.start());
    let shown = await write((ranked) => ranked.next(run.id));
    advance(10_000);
    await write((ranked) => ranked.answer(run.id, shown.question!.position, { choiceIds: rightOf(byPrompt.get(shown.question!.prompt)!) }));
    // Back within the time: the run carries on.
    advance(30_000);
    shown = await write((ranked) => ranked.next(run.id));
    assert.equal(shown.question!.position, 1);
    assert.equal(shown.run.status, 'active');
    // Gone for longer than the questions left would take: the next step finds the run finished.
    advance(2 * step + 1);
    const back = await write((ranked) => ranked.next(run.id));
    assert.equal(back.question, null);
    assert.equal(back.run.status, 'finished');
    assert.equal(back.run.totals!.correctCount, 1);
  });

  it('runs as a background job that waits for a restore, writing only when there is a run to close (BAK-8)', async () => {
    const { clock, write } = clocked(context, 'a.job');
    const run = await write((ranked) => ranked.start());
    // The job's first look, at startup, comes before the run's time has run out.
    const later = { now: clock.now };
    const logged: string[] = [];
    const log = { info: (_details: object, message: string) => { logged.push(message); }, error: (_details: object, message: string) => { logged.push(message); } };
    const job = startAbandonedRunCloser(context, log, () => later.now);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(status(run.id), 'active');
      later.now = new Date(clock.now.getTime() + 3 * step + 1);
      await context.operations.begin('restore');
      try {
        assert.equal(await job.runOnce(), 0, 'nothing during a restore');
        assert.equal(status(run.id), 'active');
      } finally {
        context.operations.end('idle');
      }
      context.operations.fail(null);
      try {
        assert.equal(await job.runOnce(), 0, 'nothing after a failed restore');
      } finally {
        context.operations.end('idle');
      }
      assert.equal(await job.runOnce(), 1);
      assert.equal(status(run.id), 'finished');
      assert.deepEqual(logged, ['Closed 1 abandoned ranked run.']);
      assert.equal(await job.runOnce(), 0, 'nothing left to close');
    } finally {
      job.stop();
    }
  });

  it('waits for a backup to take its snapshot', async () => {
    const { clock, write } = clocked(context, 'a.busy');
    const run = await write((ranked) => ranked.start());
    const later = { now: clock.now };
    const job = startAbandonedRunCloser(context, { info: () => undefined, error: () => undefined }, () => later.now);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      later.now = new Date(clock.now.getTime() + 3 * step + 1);
      await context.operations.begin('backup');
      const pending = job.runOnce();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(status(run.id), 'active', 'no write while the backup runs');
      context.operations.end('idle');
      assert.equal(await pending, 1);
      assert.equal(status(run.id), 'finished');
    } finally {
      job.stop();
    }
  });
});

describe('questions with an image stay out of ranked runs (#108)', () => {
  const context = testContext(config());
  let app: FastifyInstance;
  before(async () => {
    app = buildApp(context);
    await app.ready();
    await createMember(context, 'i.member');
    await createMember(context, 'i.later');
  });
  after(async () => { await app.close(); context.close(); });

  /** Gives a question an image, as its author would (the file itself is not needed here). */
  const giveImage = (questionId: string) => withDataWrite(context.operations, () => {
    const imageId = randomUUID();
    context.db.connection.prepare(`INSERT INTO images (id, file_name, mime_type, size_bytes, sha256, created_at, updated_at)
      VALUES (?, ?, 'image/png', 1, ?, '2031-01-01T00:00:00.000Z', '2031-01-01T00:00:00.000Z')`).run(imageId, `${imageId}.png`, '0'.repeat(64));
    context.db.connection.prepare("UPDATE questions SET image_id = ?, image_alt = 'A ship' WHERE id = ?").run(imageId, questionId);
  });

  it('never draws them, counts only the others for the Admin, and refuses a run when too few are left', async () => {
    const { category, questions } = await addCategory(context, 'pictured', 4);
    await giveImage(questions[0].id);
    const admin = await adminCookie(context);
    const listed = (await app.inject({ url: '/api/admin/ranked/categories', headers: { cookie: admin } })).json();
    assert.equal(listed.find((entry: { id: string }) => entry.id === category.id).questionCount, 3);
    const { write } = clocked(context, 'i.member');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const run = await write((ranked) => ranked.start());
      const drawn = (context.db.connection.prepare('SELECT question_id AS id FROM ranked_answers WHERE run_id = ?').all(run.id) as { id: string }[]).map((row) => row.id);
      assert.equal(drawn.length, 3);
      assert.ok(!drawn.includes(questions[0].id), 'the question with an image is never drawn');
    }
    await giveImage(questions[1].id);
    await assert.rejects(write((ranked) => ranked.start()), (error: { error: string; params: { reason: string } }) => error.error === 'ranked_unavailable' && error.params.reason === 'too_few_questions');
    await withDataWrite(context.operations, () => context.db.connection.prepare('UPDATE questions SET image_id = NULL, image_alt = \'\' WHERE category_id = ?').run(category.id));
  });

  it('leaves out a question that gains an image after the draw, before it is shown, without counting it', async () => {
    const { write } = clocked(context, 'i.later');
    const run = await write((ranked) => ranked.start());
    const drawn = context.db.connection.prepare('SELECT question_id AS id FROM ranked_answers WHERE run_id = ? ORDER BY position').all(run.id) as { id: string }[];
    await giveImage(drawn[1].id);
    // Three drawn, the second left out: two are shown, and answering the last one ends the run.
    for (let index = 0; index < 2; index += 1) {
      const step = await write((ranked) => ranked.next(run.id));
      assert.ok(step.question);
      const { id } = context.db.connection.prepare('SELECT id FROM questions WHERE prompt = ?').get(step.question.prompt) as { id: string };
      assert.notEqual(id, drawn[1].id);
      await write((ranked) => ranked.answer(run.id, step.question!.position, { choiceIds: rightOf(getQuestion(context.db, id)!) }));
    }
    const { status, totals } = await write((ranked) => ranked.get(run.id));
    assert.equal(status, 'finished');
    assert.equal(totals!.countedCount, 2);
    assert.equal(totals!.correctCount, 2);
  });
});

describe("the ranked draw: the Admin's categories and the cooldown (#66)", () => {
  const context = testContext(config('  cooldownDays: 14\n'));
  let app: FastifyInstance;
  let admin: Record<string, string>;
  before(async () => {
    app = buildApp(context);
    await app.ready();
    admin = { cookie: await adminCookie(context), ...csrf };
    await createMember(context, 'd.member');
  });
  after(async () => { await app.close(); context.close(); });

  it('refuses to start with too few questions in the included categories', async () => {
    const { write } = clocked(context, 'd.member');
    await addCategory(context, 'small', 2);
    await assert.rejects(write((ranked) => ranked.start()), (error: { error: string; params: { reason: string } }) => error.error === 'ranked_unavailable' && error.params.reason === 'too_few_questions');
  });

  it("draws only from the categories the Admin includes, every category by default", async () => {
    const big = await addCategory(context, 'big', 6);
    const listed = (await app.inject({ url: '/api/admin/ranked/categories', headers: { cookie: admin.cookie } })).json();
    assert.deepEqual(listed.map((category: { shortName: string; ranked: boolean; questionCount: number }) => [category.shortName, category.ranked, category.questionCount]), [['big', true, 6], ['small', true, 2]]);
    const small = listed.find((category: { shortName: string }) => category.shortName === 'small');
    const changed = await app.inject({ method: 'PUT', url: '/api/admin/ranked/categories', headers: admin, payload: { categories: [{ id: small.id, ranked: false }] } });
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.json().categories.find((category: { id: string }) => category.id === small.id).ranked, false);
    const audit = context.logs.listAudit({}, null, 200).find((entry) => entry.action === 'replaceRankedCategories')!;
    assert.equal(audit.outcome, 'success');
    const { write } = clocked(context, 'd.member');
    const run = await write((ranked) => ranked.start());
    const drawn = context.db.connection.prepare('SELECT category_id AS categoryId FROM ranked_answers WHERE run_id = ?').all(run.id) as { categoryId: string }[];
    assert.ok(drawn.every((row) => row.categoryId === big.category.id));
    // Unknown categories and members are refused.
    const unknown = await app.inject({ method: 'PUT', url: '/api/admin/ranked/categories', headers: admin, payload: { categories: [{ id: '00000000-0000-4000-8000-000000000000', ranked: true }] } });
    assert.equal(unknown.json().fields[0].code, 'not_allowed');
    const member = await memberCookie(context, 'd.member');
    assert.equal((await app.inject({ url: '/api/admin/ranked/categories', headers: { cookie: member } })).statusCode, 401);
  });

  it('leaves out the questions a member was shown within the cooldown', async () => {
    // 6 included questions, 3 a run: two runs see all of them, and a third must wait.
    const { write, advance } = clocked(context, 'd.member');
    await withDataWrite(context.operations, () => context.db.connection.prepare('DELETE FROM ranked_runs').run());
    const seen = new Set<string>();
    for (let run = 0; run < 2; run += 1) {
      const started = await write((ranked) => ranked.start());
      for (let position = 0; position < 3; position += 1) {
        const { question } = await write((ranked) => ranked.next(started.id));
        seen.add(question!.prompt);
        await write((ranked) => ranked.answer(started.id, question!.position, { choiceIds: [question!.choices[0].id] }));
      }
    }
    assert.equal(seen.size, 6, 'no question twice within the cooldown');
    await assert.rejects(write((ranked) => ranked.start()), (error: { params: { reason: string } }) => error.params.reason === 'cooldown');
    advance(15 * 86_400_000);
    assert.equal((await write((ranked) => ranked.start())).status, 'active');
  });
});

describe('the ranked board (#66)', () => {
  const context = testContext(config('  boardSize: 3\n  cooldownDays: 0\n'));
  let app: FastifyInstance;
  const byPrompt = new Map<string, Question>();
  before(async () => {
    app = buildApp(context);
    await app.ready();
    const { questions } = await seedQuiz(context, 3);
    for (const question of questions) byPrompt.set(question.prompt, question);
    for (const name of ['b.ace', 'b.good', 'b.new', 'b.hidden', 'b.away']) await createMember(context, name);
  });
  after(async () => { await app.close(); context.close(); });

  /** Plays `runs` runs for a member, answering `right` questions of each right, instantly. */
  async function play(username: string, runs: number, right: number) {
    const { write } = clocked(context, username);
    for (let index = 0; index < runs; index += 1) {
      const run = await write((ranked) => ranked.start());
      for (let position = 0; position < 3; position += 1) {
        const { question } = await write((ranked) => ranked.next(run.id));
        const seeded = byPrompt.get(question!.prompt)!;
        await write((ranked) => ranked.answer(run.id, question!.position, { choiceIds: position < right ? rightOf(seeded) : wrongOf(seeded) }));
      }
    }
  }

  it('is closed while Ranked mode is off', async () => {
    const closed = testContext();
    const closedApp = buildApp(closed);
    try {
      assert.equal((await closedApp.inject('/api/ranked/leaderboard')).json().error, 'ranked_closed');
    } finally {
      await closedApp.close();
      closed.close();
    }
  });

  it('ranks opted-in active members by rating, lists newcomers as provisional, and shows display names only', async () => {
    await play('b.ace', 3, 3);
    await play('b.good', 3, 2);
    await play('b.new', 1, 3);
    await play('b.hidden', 3, 3);
    await play('b.away', 3, 3);
    const ids = Object.fromEntries(['b.ace', 'b.good', 'b.new', 'b.away'].map((name) => [name, clocked(context, name).id]));
    await withDataWrite(context.operations, () => {
      for (const id of Object.values(ids)) setLeaderboardOptIn(context.db, id, true);
      const away = getMember(context.db, ids['b.away'])!;
      updateMember(context.db, away.id, { displayName: away.displayName, role: away.role, isActive: false });
    });
    const board = (await app.inject('/api/ranked/leaderboard')).json();
    assert.equal(board.ratingRuns, 10);
    assert.equal(board.provisionalRuns, 3);
    assert.deepEqual(board.entries.map((entry: { rank: number; displayName: string; runs: number; accuracy: number }) => [entry.rank, entry.displayName, entry.runs, entry.accuracy]), [
      [1, 'Display b.ace', 3, 100],
      [2, 'Display b.good', 3, 67],
    ]);
    assert.ok(board.entries[0].rating > board.entries[1].rating);
    assert.deepEqual(board.provisional.map((entry: { displayName: string; runs: number }) => [entry.displayName, entry.runs]), [['Display b.new', 1]]);
    // No usernames, IDs or anything else about the members (API-3).
    assert.doesNotMatch(JSON.stringify(board), /"b\.ace"|username|memberId|"id"/);
    for (const entry of board.entries) assert.deepEqual(Object.keys(entry).sort(), ['accuracy', 'displayName', 'rank', 'rating', 'runs']);
    // #109: the home page shows the top of the same board, display names only.
    const home = (await app.inject('/api/home')).json();
    assert.deepEqual(home.rankedBoard, board.entries.slice(0, 3));

    // The member's own view: their rank once ranked, none while provisional.
    const ace = await memberCookie(context, 'b.ace');
    assert.equal((await app.inject({ url: '/api/member/ranked/me', headers: { cookie: ace } })).json().rank, 1);
    const fresh = await memberCookie(context, 'b.new');
    const mine = (await app.inject({ url: '/api/member/ranked/me', headers: { cookie: fresh } })).json();
    assert.equal(mine.provisional, true);
    assert.equal(mine.rank, null);
  });
});
