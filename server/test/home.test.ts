import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { withDataWrite } from '../dataWrite.js';
import { featuredCategory, homePage } from '../home.js';
import { insertCategory, listCategories } from '../repository/categories.js';
import { insertQuestion } from '../repository/questions.js';
import type { TestContext } from './helpers.js';
import { createMember, memberCookie, sampleQuestion, seedQuiz, testContext, totalChanges } from './helpers.js';

/**
 * The home page (#109): one public read with the featured category (chosen
 * by a Moderator, or the day's), the community's numbers, the latest approved
 * questions without their answers, and the top of the ranked board while
 * Ranked mode is on.
 */

const csrf = { 'x-agt-request': '1' };
const DAY = 86_400_000;

describe('the home page (#109)', () => {
  const context: TestContext = testContext();
  let app: FastifyInstance;
  let space: string;
  let empty: string;
  let moderator: Record<string, string>;
  let editor: Record<string, string>;
  before(async () => {
    app = buildApp(context);
    await app.ready();
    ({ category: { id: space } } = await seedQuiz(context, 3));
    await withDataWrite(context.operations, () => {
      const history = insertCategory(context.db, { shortName: 'history', name: 'History', description: 'Old things.', priority: 20 });
      insertQuestion(context.db, sampleQuestion(history.id, 'Who founded the Alliance?', { authorCredit: 'Nova', createdBy: null }), new Date(Date.UTC(2031, 0, 2)));
      insertQuestion(context.db, sampleQuestion(history.id, 'When was the first voyage?', { authorCredit: 'nova' }), new Date(Date.UTC(2031, 0, 3)));
      empty = insertCategory(context.db, { shortName: 'empty', name: 'Empty', description: 'Nothing yet.', priority: 30 }).id;
    });
    await createMember(context, 'h.moderator', 'Moderator');
    await createMember(context, 'h.editor', 'Editor');
    moderator = { cookie: await memberCookie(context, 'h.moderator'), ...csrf };
    editor = { cookie: await memberCookie(context, 'h.editor'), ...csrf };
  });
  after(async () => { await app.close(); context.close(); });

  it('is public, writes nothing, and never carries an answer, a review note or a member ID', async () => {
    const changes = totalChanges(context);
    const response = await app.inject({ url: '/api/home' });
    assert.equal(response.statusCode, 200);
    assert.equal(totalChanges(context), changes);
    const home = response.json();
    // Five approved questions; two credited writers ("Nova" and "nova" are one), the seeded ones have no author.
    assert.deepEqual(home.community, { questionCount: 5, categoryCount: 2, writerCount: 1 });
    assert.equal(home.recentQuestions.length, 5);
    assert.deepEqual(home.recentQuestions.slice(0, 2).map((question: { prompt: string; category: { shortName: string } }) => [question.prompt, question.category.shortName]), [
      ['When was the first voyage?', 'history'],
      ['Who founded the Alliance?', 'history'],
    ]);
    assert.deepEqual(Object.keys(home.recentQuestions[0]).sort(), ['approvedAt', 'authorCredit', 'category', 'id', 'prompt', 'type']);
    const text = response.body;
    for (const secret of ['(right)', '(wrong)', 'isCorrect', 'secret note', 'Hidden', '11111111-1111-4111-8111-111111111111']) assert.ok(!text.includes(secret), secret);
    // Ranked mode is off.
    assert.equal(home.rankedBoard, null);
  });

  it('features a different playable category each UTC day, never an empty one', () => {
    const categories = listCategories(context.db);
    const days = Array.from({ length: 4 }, (_, day) => featuredCategory(categories, new Date(Date.UTC(2031, 0, 1) + day * DAY))!);
    assert.ok(days.every((entry) => !entry.chosen && entry.category.id !== empty));
    assert.notEqual(days[0].category.id, days[1].category.id);
    assert.equal(days[0].category.id, days[2].category.id);
    // The same all day long.
    assert.equal(featuredCategory(categories, new Date(Date.UTC(2031, 0, 1, 23, 59)))!.category.id, days[0].category.id);
    assert.equal(featuredCategory([], new Date()), null);
  });

  it("features the Moderator's category while it has approved questions, and goes back to the rotation without one", async () => {
    const set = await app.inject({ method: 'PUT', url: '/api/member/featured-category', headers: moderator, payload: { categoryId: space, expectedCategoryId: null } });
    assert.equal(set.statusCode, 200);
    assert.deepEqual(set.json(), { categoryId: space });
    let home = (await app.inject({ url: '/api/home' })).json();
    assert.equal(home.featured.category.id, space);
    assert.equal(home.featured.chosen, true);
    assert.equal(home.featured.category.shortName, 'space');
    assert.ok(!('featured' in home.featured.category));
    // The Moderators' list says which one, and only one is.
    let managed = (await app.inject({ url: '/api/member/categories', headers: { cookie: moderator.cookie } })).json();
    assert.deepEqual(managed.filter((category: { featured: boolean }) => category.featured).map((category: { id: string }) => category.id), [space]);
    const version = managed.find((category: { id: string }) => category.id === space).version;
    // An empty category can be chosen, and the home page skips it until it has questions; the version stays.
    await app.inject({ method: 'PUT', url: '/api/member/featured-category', headers: moderator, payload: { categoryId: empty, expectedCategoryId: space } });
    managed = (await app.inject({ url: '/api/member/categories', headers: { cookie: moderator.cookie } })).json();
    assert.deepEqual(managed.filter((category: { featured: boolean }) => category.featured).map((category: { id: string }) => category.id), [empty]);
    assert.equal(managed.find((category: { id: string }) => category.id === space).version, version);
    home = homePage(context, new Date(Date.UTC(2031, 0, 1)));
    assert.equal(home.featured!.chosen, false);
    assert.notEqual(home.featured!.category.id, empty);
    // null brings the rotation back.
    const cleared = await app.inject({ method: 'PUT', url: '/api/member/featured-category', headers: moderator, payload: { categoryId: null, expectedCategoryId: empty } });
    assert.deepEqual(cleared.json(), { categoryId: null });
    managed = (await app.inject({ url: '/api/member/categories', headers: { cookie: moderator.cookie } })).json();
    assert.ok(managed.every((category: { featured: boolean }) => !category.featured));
    const audit = context.logs.listAudit({}, null, 200).filter((entry) => entry.action === 'setFeaturedCategory');
    assert.equal(audit.length, 3);
    assert.ok(audit.every((entry) => entry.outcome === 'success'));
  });

  it('refuses a change made from a stale page with 409, keeping the other Moderator\'s choice', async () => {
    const url = '/api/member/featured-category';
    const featured = async () => (await app.inject({ url: '/api/member/categories', headers: { cookie: moderator.cookie } })).json()
      .filter((category: { featured: boolean }) => category.featured).map((category: { id: string }) => category.id);
    assert.equal((await app.inject({ method: 'PUT', url, headers: moderator, payload: { categoryId: space, expectedCategoryId: null } })).statusCode, 200);
    // Another Moderator features Empty; the first one's page still shows Space featured.
    assert.equal((await app.inject({ method: 'PUT', url, headers: moderator, payload: { categoryId: empty, expectedCategoryId: space.toUpperCase() } })).statusCode, 200);
    for (const payload of [{ categoryId: null, expectedCategoryId: space }, { categoryId: space, expectedCategoryId: space }, { categoryId: space, expectedCategoryId: null }]) {
      const stale = await app.inject({ method: 'PUT', url, headers: moderator, payload });
      assert.equal(stale.statusCode, 409, JSON.stringify(payload));
      assert.equal(stale.json().error, 'conflict');
      assert.deepEqual(await featured(), [empty], 'the other choice stays');
    }
    assert.equal((await app.inject({ method: 'PUT', url, headers: moderator, payload: { categoryId: null, expectedCategoryId: empty } })).statusCode, 200);
    assert.deepEqual(await featured(), []);
  });

  it('lets only Moderators choose, with the CSRF header, and answers 404 for an unknown category', async () => {
    const url = '/api/member/featured-category';
    const payload = { categoryId: space, expectedCategoryId: null };
    assert.equal((await app.inject({ method: 'PUT', url, headers: csrf, payload })).statusCode, 401);
    assert.equal((await app.inject({ method: 'PUT', url, headers: editor, payload })).statusCode, 403);
    assert.equal((await app.inject({ method: 'PUT', url, headers: { cookie: moderator.cookie }, payload })).statusCode, 403);
    for (const categoryId of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      const response = await app.inject({ method: 'PUT', url, headers: moderator, payload: { categoryId, expectedCategoryId: null } });
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().error, 'not_found');
    }
    const managed = (await app.inject({ url: '/api/member/categories', headers: { cookie: moderator.cookie } })).json();
    assert.ok(managed.every((category: { featured: boolean }) => !category.featured));
  });

  it('shows nothing to feature or recent while no question is approved', async () => {
    const fresh = testContext();
    try {
      const now = new Date(Date.UTC(2031, 0, 9, 12));
      const home = homePage(fresh, now);
      assert.deepEqual(home, {
        featured: null, community: { questionCount: 0, categoryCount: 0, writerCount: 0 }, recentQuestions: [], rankedBoard: null,
        // #110: the Daily Challenge is on by default, with nothing to draw yet.
        daily: { day: '2031-01-09', questionCount: 0 },
      });
    } finally { fresh.close(); }
  });
});
