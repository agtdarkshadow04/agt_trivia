import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { adminCookie, createMember, memberCookie, seedQuiz, testContext } from './helpers.js';

/**
 * A member's own preferences (#49): whether they appear on the public ranked
 * board (#66). The per-category leaderboards are gone since 3.0.0 (#96).
 */

const csrf = { 'x-agt-request': '1' };

describe('member preferences', () => {
  const context = testContext();
  let app: FastifyInstance;
  const cookies: Record<string, string> = {};

  before(async () => {
    app = buildApp(context);
    await app.ready();
    for (const name of ['ada', 'bob']) {
      await createMember(context, `pref.${name}`);
      cookies[name] = await memberCookie(context, `pref.${name}`);
    }
  });
  after(async () => { await app.close(); context.close(); });

  const preferences = (name: string, optIn?: boolean) => app.inject(optIn === undefined
    ? { url: '/api/member/preferences', headers: { cookie: cookies[name] } }
    : { method: 'PUT', url: '/api/member/preferences', headers: { cookie: cookies[name], ...csrf }, payload: { leaderboardOptIn: optIn } });

  it('keeps each member\'s choice, off by default, for themselves only', async () => {
    assert.deepEqual((await preferences('ada')).json(), { leaderboardOptIn: false });
    assert.equal((await app.inject('/api/member/preferences')).statusCode, 401);
    const admin = await adminCookie(context);
    assert.equal((await app.inject({ url: '/api/member/preferences', headers: { cookie: admin } })).statusCode, 401, 'the Admin is not a member');
    const noCsrf = await app.inject({ method: 'PUT', url: '/api/member/preferences', headers: { cookie: cookies.ada }, payload: { leaderboardOptIn: true } });
    assert.equal(noCsrf.json().error, 'csrf');
    assert.equal((await preferences('ada', 'yes' as unknown as boolean)).statusCode, 400);
    const turnedOn = await preferences('ada', true);
    assert.equal(turnedOn.statusCode, 200);
    assert.deepEqual(turnedOn.json(), { preferences: { leaderboardOptIn: true }, notices: [] }, 'API-2 (#63)');
    assert.deepEqual((await preferences('ada')).json(), { leaderboardOptIn: true });
    assert.deepEqual((await preferences('bob')).json(), { leaderboardOptIn: false }, 'nobody else changed');
    const entry = context.logs.listAudit({}, null, 100).find((candidate) => candidate.action === 'replaceMemberPreferences')!;
    assert.deepEqual(entry.details, { leaderboardOptIn: true });
  });

  it('has no per-category leaderboards any more (#96)', async () => {
    const { category } = await seedQuiz(context);
    const response = await app.inject(`/api/categories/${category.id}/leaderboard`);
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error, 'not_found');
    assert.equal('leaderboards' in (await app.inject('/api/settings/public')).json(), false);
    const settings = (await app.inject({ url: '/api/admin/settings', headers: { cookie: await adminCookie(context) } })).json();
    assert.doesNotMatch(JSON.stringify(settings), /leaderboards\./);
  });
});
