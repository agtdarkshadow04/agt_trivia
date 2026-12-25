import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { withDataWrite } from '../dataWrite.js';
import { publicRankedBoard, RankedService, seasonStandings } from '../ranked.js';
import { deleteMember } from '../repository/members.js';
import { insertSeason } from '../repository/seasons.js';
import { writeSettings } from '../repository/settings.js';
import { finalizeEndedSeasons, hallOfFame, periodAt, startSeasonFinalizer } from '../seasons.js';
import type { TestContext } from './helpers.js';
import { adminWriteHeaders, createMember, memberCookie, testContext } from './helpers.js';

/**
 * Ranked seasons and the Hall of Fame (#111): the Admin plans seasons that
 * never overlap; a run counts towards the season in which it ended, or the
 * off-season; a finished season keeps its final top places, and a member who
 * stops appearing publicly leaves their place empty.
 */

const csrf = { 'x-agt-request': '1' };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (time: number) => new Date(time).toISOString();

/** A finished run of `member` that ended at `at` with `score` points. */
function run(context: TestContext, memberId: string, at: string, score: number) {
  context.db.connection.prepare(`INSERT INTO ranked_runs (id, member_id, status, question_count, seconds_per_question, score, correct_count, counted_count,
      started_at, finished_at, created_at, updated_at) VALUES (?, ?, 'finished', 10, 20, ?, 5, 10, ?, ?, ?, ?)`)
    .run(randomUUID(), memberId, score, at, at, at, at);
}

const optIn = (context: TestContext, memberId: string, on: boolean) => (
  context.db.connection.prepare('UPDATE members SET leaderboard_opt_in = ? WHERE id = ?').run(on ? 1 : 0, memberId));

const season = (context: TestContext, name: string, startsAt: number, endsAt: number) => (
  withDataWrite(context.operations, () => insertSeason(context.db, { name, startsAt: iso(startsAt), endsAt: iso(endsAt) }, new Date(startsAt - DAY))));

describe('the Admin\'s ranked seasons (#111)', () => {
  let context: TestContext;
  let app: FastifyInstance;
  let admin: Record<string, string>;
  const now = Date.now();
  before(async () => {
    context = testContext();
    app = await buildApp(context);
    admin = await adminWriteHeaders(context);
  });
  after(async () => {
    await app.close();
    context.close();
  });

  const create = (payload: object) => app.inject({ method: 'POST', url: '/api/admin/ranked/seasons', headers: admin, payload });
  const fields = (response: { json(): { fields?: { field: string; code: string }[] } }) => response.json().fields?.map(({ field, code }) => `${field}:${code}`);

  it('creates, lists, changes and deletes an upcoming season, and audits each by name', async () => {
    const created = await create({ name: ' Season One ', startsAt: iso(now + DAY), endsAt: iso(now + 30 * DAY) });
    assert.equal(created.statusCode, 201, created.body);
    const { season: first } = created.json();
    assert.equal(first.name, 'Season One');
    assert.equal(first.status, 'upcoming');
    assert.equal(first.finalized, false);
    // Any zone is stored as UTC.
    const zoned = await create({ name: 'Two', startsAt: '2099-01-01T02:00:00+02:00', endsAt: '2099-02-01T00:00:00Z' });
    assert.equal(zoned.json().season.startsAt, '2099-01-01T00:00:00.000Z');

    const list = (await app.inject({ url: '/api/admin/ranked/seasons', headers: { cookie: admin.cookie } })).json();
    assert.deepEqual(list.map((entry: { name: string }) => entry.name), ['Season One', 'Two']);

    const moved = await app.inject({
      method: 'PUT', url: `/api/admin/ranked/seasons/${first.id}`, headers: admin,
      payload: { name: 'Season 1', startsAt: iso(now + 2 * DAY), endsAt: iso(now + 20 * DAY), version: first.version },
    });
    assert.equal(moved.statusCode, 200, moved.body);
    assert.equal(moved.json().season.version, first.version + 1);
    const stale = await app.inject({
      method: 'PUT', url: `/api/admin/ranked/seasons/${first.id}`, headers: admin,
      payload: { name: 'Old', startsAt: iso(now + 2 * DAY), endsAt: iso(now + 20 * DAY), version: first.version },
    });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error, 'conflict');
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/admin/ranked/seasons/${first.id}?version=${first.version}`, headers: admin })).statusCode, 409);
    const deleted = await app.inject({ method: 'DELETE', url: `/api/admin/ranked/seasons/${first.id}?version=${first.version + 1}`, headers: admin });
    assert.equal(deleted.statusCode, 204);

    const audit = context.logs.listAudit({}, null, 100).filter((entry) => entry.action.endsWith('RankedSeason') && entry.outcome === 'success');
    assert.deepEqual(audit.map((entry) => entry.action).sort(), ['createRankedSeason', 'createRankedSeason', 'deleteRankedSeason', 'replaceRankedSeason']);
    const replaced = audit.find((entry) => entry.action === 'replaceRankedSeason')!;
    assert.deepEqual(replaced.details, { name: 'Season 1', changed: ['name', 'startsAt', 'endsAt'] });
  });

  it('refuses a missing name, an end before the start, a start in the past and an overlap', async () => {
    assert.deepEqual(fields(await create({ name: '', startsAt: 'soon', endsAt: '' })), ['name:required', 'startsAt:invalid_format', 'endsAt:required']);
    assert.deepEqual(fields(await create({ name: 'Back', startsAt: iso(now + 3 * DAY), endsAt: iso(now + 2 * DAY) })), ['endsAt:not_after_start']);
    assert.deepEqual(fields(await create({ name: 'Past', startsAt: iso(now - DAY), endsAt: iso(now + DAY) })), ['startsAt:in_the_past']);
    const overlap = await create({ name: 'Clash', startsAt: '2099-01-15T00:00:00Z', endsAt: '2099-03-01T00:00:00Z' });
    assert.deepEqual(fields(overlap), ['startsAt:season_overlap']);
    assert.equal(overlap.json().fields[0].params.name, 'Two');
    // Touching ends do not overlap: [start, end).
    assert.equal((await create({ name: 'Three', startsAt: '2099-02-01T00:00:00Z', endsAt: '2099-03-01T00:00:00Z' })).statusCode, 201);
  });

  it('keeps a running season\'s start and a finished season\'s times, and refuses to delete either', async () => {
    const running = await season(context, 'Running', now - DAY, now + DAY);
    const finished = await season(context, 'Finished', now - 10 * DAY, now - 5 * DAY);
    const put = (target: { id: string; version: number }, payload: object) => app.inject({
      method: 'PUT', url: `/api/admin/ranked/seasons/${target.id}`, headers: admin, payload: { ...payload, version: target.version },
    });
    assert.deepEqual(fields(await put(running, { name: 'Running', startsAt: iso(now - 2 * DAY), endsAt: iso(now + DAY) })), ['startsAt:locked']);
    assert.deepEqual(fields(await put(running, { name: 'Running', startsAt: running.startsAt, endsAt: iso(now - HOUR) })), ['endsAt:in_the_past']);
    assert.deepEqual(fields(await put(running, { name: 'Running', startsAt: running.startsAt, endsAt: iso(now - 9 * DAY + 1) })), ['endsAt:not_after_start']);
    assert.deepEqual(fields(await put(running, { name: 'Running', startsAt: running.startsAt, endsAt: '2099-01-02T00:00:00Z' })), ['endsAt:season_overlap']);
    const longer = await put(running, { name: 'Running longer', startsAt: running.startsAt, endsAt: iso(now + 3 * DAY) });
    assert.equal(longer.statusCode, 200, longer.body);
    assert.equal(longer.json().season.status, 'running');
    assert.deepEqual(fields(await put(finished, { name: 'Finished', startsAt: finished.startsAt, endsAt: iso(now - 4 * DAY) })), ['endsAt:locked']);
    assert.equal((await put(finished, { name: 'Renamed', startsAt: finished.startsAt, endsAt: finished.endsAt })).statusCode, 200);
    for (const target of [{ ...running, version: running.version + 1 }, { ...finished, version: finished.version + 1 }]) {
      const refused = await app.inject({ method: 'DELETE', url: `/api/admin/ranked/seasons/${target.id}?version=${target.version}`, headers: admin });
      assert.equal(refused.statusCode, 409);
      assert.equal(refused.json().error, 'season_started');
    }
  });

  it('is for the Admin only, with the CSRF header', async () => {
    const member = await createMember(context, 's.member');
    const payload = { name: 'Nope', startsAt: '2098-01-01T00:00:00Z', endsAt: '2098-02-01T00:00:00Z' };
    assert.equal((await app.inject({ method: 'POST', url: '/api/admin/ranked/seasons', headers: csrf, payload })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/admin/ranked/seasons', headers: { cookie: await memberCookie(context, member.username!), ...csrf }, payload })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/admin/ranked/seasons', headers: { cookie: admin.cookie }, payload })).statusCode, 403);
    assert.equal((await app.inject({ url: '/api/admin/ranked/seasons' })).statusCode, 401);
  });
});

describe('season boards and the Hall of Fame (#111)', () => {
  let context: TestContext;
  let app: FastifyInstance;
  const members: Record<string, { id: string; displayName: string }> = {};
  // Season A: day 10 to day 20; season B: day 30 to day 40.
  const t0 = Date.parse('2031-03-01T00:00:00.000Z');
  const day = (n: number) => t0 + n * DAY;
  before(async () => {
    context = testContext();
    app = await buildApp(context);
    await withDataWrite(context.operations, () => writeSettings(context.db, { 'ranked.enabled': true, 'ranked.hallOfFameSize': 2 }));
    for (const name of ['ada', 'bo', 'cy', 'di']) {
      const created = await createMember(context, `s.${name}`);
      members[name] = { id: created.id, displayName: created.displayName };
      optIn(context, created.id, true);
    }
    await season(context, 'Season A', day(10), day(20));
    await season(context, 'Season B', day(30), day(40));
    // Before season A: Ada is best.
    for (let index = 0; index < 3; index += 1) run(context, members.ada.id, iso(day(1) + index * HOUR), 900);
    // Season A: Bo first, Cy second, Di third, Ada provisional with two runs.
    for (let index = 0; index < 3; index += 1) {
      run(context, members.bo.id, iso(day(11) + index * HOUR), 800);
      run(context, members.cy.id, iso(day(12) + index * HOUR), 700);
      run(context, members.di.id, iso(day(13) + index * HOUR), 600);
    }
    run(context, members.ada.id, iso(day(14)), 1000);
    run(context, members.ada.id, iso(day(15)), 1000);
    // A run ending exactly at the end belongs to the off-season after it.
    run(context, members.di.id, iso(day(20)), 50);
  });
  after(async () => {
    await app.close();
    context.close();
  });

  const names = (entries: { displayName: string }[]) => entries.map((entry) => entry.displayName);

  it('works out the season or the off-season around a time', () => {
    assert.deepEqual(periodAt(context.db, new Date(day(5))).window, { from: null, to: iso(day(10)) });
    assert.equal(periodAt(context.db, new Date(day(15))).season!.name, 'Season A');
    assert.deepEqual(periodAt(context.db, new Date(day(20))).window, { from: iso(day(20)), to: iso(day(30)) });
    assert.deepEqual(periodAt(context.db, new Date(day(50))).window, { from: iso(day(40)), to: null });
  });

  it('shows each season\'s board, and an off-season board that starts empty after each season', () => {
    const before = publicRankedBoard(context, new Date(day(5)));
    assert.equal(before.season, null);
    assert.equal(before.periodEndsAt, iso(day(10)));
    assert.deepEqual(names(before.entries), [members.ada.displayName]);

    const during = publicRankedBoard(context, new Date(day(16)));
    assert.deepEqual(during.season, { id: during.season!.id, name: 'Season A', startsAt: iso(day(10)), endsAt: iso(day(20)) });
    assert.deepEqual(names(during.entries), [members.bo.displayName, members.cy.displayName, members.di.displayName]);
    assert.deepEqual(names(during.provisional), [members.ada.displayName]);

    const offSeason = publicRankedBoard(context, new Date(day(25)));
    assert.equal(offSeason.season, null);
    assert.deepEqual([offSeason.periodStartsAt, offSeason.periodEndsAt], [iso(day(20)), iso(day(30))]);
    assert.deepEqual(offSeason.entries, []);
    assert.deepEqual(names(offSeason.provisional), [members.di.displayName]);
  });

  it('gives a member their rating, runs and rank of the season', () => {
    const mine = new RankedService(context, { ...members.ada, username: 's.ada', role: 'Player', authSource: 'local' }, () => new Date(day(16))).mine();
    assert.equal(mine.season!.name, 'Season A');
    assert.deepEqual([mine.runs, mine.rating, mine.provisional, mine.rank], [2, 1000, true, null]);
    const bo = new RankedService(context, { ...members.bo, username: 's.bo', role: 'Player', authSource: 'local' }, () => new Date(day(16))).mine();
    assert.deepEqual([bo.runs, bo.rating, bo.rank], [3, 800, 1]);
  });

  it('keeps a finished season\'s top places once, by the board as it ended, and only finished seasons', async () => {
    const standings = seasonStandings(context);
    // Season A has not ended: nothing to keep.
    assert.deepEqual(await withDataWrite(context.operations, () => finalizeEndedSeasons(context, standings, new Date(day(19)))), []);
    // Cy stops appearing publicly before the end: the Hall is the public board as it ended.
    optIn(context, members.cy.id, false);
    const done = await withDataWrite(context.operations, () => finalizeEndedSeasons(context, standings, new Date(day(20))));
    assert.deepEqual(done.map((entry) => entry.name), ['Season A']);
    assert.deepEqual(await withDataWrite(context.operations, () => finalizeEndedSeasons(context, standings, new Date(day(21)))), [], 'kept once');
    let hall = hallOfFame(context);
    assert.deepEqual(hall.map((entry) => entry.name), ['Season A']);
    assert.deepEqual(hall[0].entries.map(({ place, displayName, rating }) => [place, displayName, rating]),
      [[1, members.bo.displayName, 800], [2, members.di.displayName, 600]], 'the top ranked.hallOfFameSize, provisional members left out');
    optIn(context, members.cy.id, true);

    // Bo stops appearing publicly later: their place stays empty, and comes back with them.
    optIn(context, members.bo.id, false);
    hall = hallOfFame(context);
    assert.deepEqual(hall[0].entries.map(({ place, displayName }) => [place, displayName]), [[2, members.di.displayName]]);
    optIn(context, members.bo.id, true);
    assert.equal(hallOfFame(context)[0].entries.length, 2);
    // A deleted member leaves the Hall.
    await withDataWrite(context.operations, () => deleteMember(context.db, members.di.id));
    assert.deepEqual(hallOfFame(context)[0].entries.map(({ place }) => place), [1]);
  });

  it('serves the Hall of Fame publicly while Ranked mode is on, display names only', async () => {
    const response = await app.inject({ url: '/api/ranked/hall-of-fame' });
    assert.equal(response.statusCode, 200);
    const [first] = response.json();
    assert.deepEqual(Object.keys(first).sort(), ['endsAt', 'entries', 'id', 'name', 'startsAt']);
    assert.deepEqual(Object.keys(first.entries[0]).sort(), ['accuracy', 'displayName', 'place', 'rating', 'runs']);
    await withDataWrite(context.operations, () => writeSettings(context.db, { 'ranked.enabled': false }));
    const closed = await app.inject({ url: '/api/ranked/hall-of-fame' });
    assert.equal(closed.statusCode, 403);
    assert.equal(closed.json().error, 'ranked_closed');
    await withDataWrite(context.operations, () => writeSettings(context.db, { 'ranked.enabled': true }));
  });

  it('finalizes ended seasons in a background job that skips a restore', async () => {
    const logged: string[] = [];
    const log = { info: (_details: object, message: string) => logged.push(message), error: (_details: object, message: string) => logged.push(message) };
    const job = startSeasonFinalizer(context, seasonStandings(context), log, () => new Date(day(41)));
    job.stop();
    // The job's first turn runs at once.
    for (let tries = 0; tries < 100 && hallOfFame(context).length < 2; tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(await job.runOnce(), 0, 'nothing is left to keep');
    assert.deepEqual(hallOfFame(context).map((entry) => entry.name), ['Season B', 'Season A']);
    assert.deepEqual(hallOfFame(context)[0].entries, [], 'nobody finished enough runs in Season B');
    assert.ok(logged.some((message) => message.includes('Season B')));
  });
});
