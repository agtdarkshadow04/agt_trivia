import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * Matching questions (#104): a Moderator writes one in a category of their
 * own and approves it; a visitor matches the shuffled items with one dropdown
 * each, a match used again being taken from the other item and announced, and
 * sees which pairs were right after a wrong answer; the screen fits every
 * width, and 300 px at twice the text size; and a ranked run takes Matching
 * answers. The test deletes its questions and category, and puts Ranked mode
 * and the other categories back as they were.
 */

const password = 'Member-Password-1!';
const prompt = 'Match each race with what it is known for.';
const rightPairs = [['Gek', 'Traders'], ['Korvax', 'Scholars'], ['Vykeen', 'Warriors'], ['Autophage', 'Wanderers']] as const;
/** The right pairs as text, in the order the items were drawn. */
async function pairsShown(page: Page) {
  const drawn = await page.locator('.match-item label').allTextContents();
  return drawn.map((left) => `${left} → ${rightPairs.find(([candidate]) => candidate === left)![1]}`).join(', ');
}
let admin: APIRequestContext;
let moderatorApi: APIRequestContext;
let categoryId = '';
let rankedBefore: { id: string; ranked: boolean }[] = [];

const write = { 'x-agt-request': '1' };

async function settings(values: Record<string, unknown>) {
  const response = await admin.put('/api/admin/settings', { headers: write, data: { values } });
  expect(response.status(), await response.text()).toBe(200);
}

async function rankedCategories(categories: { id: string; ranked: boolean }[]) {
  const response = await admin.put('/api/admin/ranked/categories', { headers: write, data: { categories } });
  expect(response.status(), await response.text()).toBe(200);
}

test.beforeAll(async ({ playwright }) => {
  const baseURL = test.info().project.use.baseURL;
  admin = await playwright.request.newContext({ baseURL, storageState: adminState });
  const created = await admin.post('/api/admin/members', {
    headers: write,
    data: { username: 'e2e.matchmaker', displayName: 'Traveller Matchmaker', role: 'Moderator', password },
  });
  if (created.status() === 400) expect((await created.json()).fields[0].code).toBe('duplicate');
  else expect(created.status(), await created.text()).toBe(201);
  moderatorApi = await playwright.request.newContext({ baseURL });
  expect((await moderatorApi.post('/api/member/login', { headers: write, data: { username: 'e2e.matchmaker', password } })).status()).toBe(200);
  const category = await moderatorApi.post('/api/member/categories', {
    headers: write,
    data: { shortName: 'matched', name: 'Matched pairs', description: 'Match things up.', priority: 92 },
  });
  if (category.status() === 400) {
    // A retry: the category is still there.
    const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; shortName: string }[];
    categoryId = list.find((entry) => entry.shortName === 'matched')!.id;
  } else {
    expect(category.status(), await category.text()).toBe(201);
    categoryId = (await category.json()).category.id;
  }
});

test.afterAll(async () => {
  const page = await (await moderatorApi.get(`/api/member/questions?categoryId=${categoryId}&mine=false&limit=100`)).json() as { items: { id: string; version: number }[] };
  for (const question of page.items) {
    expect((await moderatorApi.delete(`/api/member/questions/${question.id}?version=${question.version}`, { headers: write })).status()).toBe(204);
  }
  const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; version: number }[];
  const category = list.find((entry) => entry.id === categoryId);
  if (category) expect((await moderatorApi.delete(`/api/member/categories/${categoryId}?version=${category.version}`, { headers: write })).status()).toBe(204);
  await moderatorApi.dispose();
  await admin.dispose();
});

async function signIn(page: Page) {
  await page.goto('/?page=login');
  await page.getByLabel('Username').fill('e2e.matchmaker');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
}

const card = (page: Page, text: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: text, exact: true }) });
const matchFor = (page: Page, left: string) => page.getByLabel(left, { exact: true });

async function startQuiz(page: Page) {
  await page.goto('/?category=matched');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  await expect(page.getByText('Question 1 of 1')).toBeVisible();
  await expect(page.getByText('Match each item with one of the answers', { exact: true })).toBeVisible();
}

async function matchAll(page: Page, pairs: readonly (readonly [string, string])[]) {
  for (const [left, right] of pairs) await matchFor(page, left).selectOption({ label: right });
}

test('a Moderator writes a Matching question, with its preview, and approves it', async ({ page }) => {
  const watched = await watchPage(page);
  await signIn(page);
  await page.goto('/?page=questions');
  await page.getByRole('button', { name: 'New question' }).click();
  await page.getByLabel('Category').selectOption({ label: 'Matched pairs' });
  await page.getByRole('radio', { name: 'Matching' }).check();
  await expect(page.getByLabel('Answer A', { exact: true })).toHaveCount(0);
  await page.getByLabel('Question', { exact: true }).fill(prompt);
  const preview = page.getByRole('region', { name: 'Preview' });
  await expect(preview).toContainText('Add the pairs to see them here.');

  // Three pairs to start with; a left-hand item twice is refused before sending; a fourth pair is added.
  await expect(page.getByRole('button', { name: 'Remove pair 1' })).toHaveCount(0);
  for (const [index, [left, right]] of rightPairs.slice(0, 3).entries()) {
    await page.getByLabel(`Item ${index + 1}`, { exact: true }).fill(index === 2 ? 'gek' : left);
    await page.getByLabel(`Match ${index + 1}`, { exact: true }).fill(right);
  }
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByLabel('Item 3', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Item 3', { exact: true }).fill(rightPairs[2][0]);
  await page.getByRole('button', { name: 'Add a pair' }).click();
  await page.getByLabel('Item 4', { exact: true }).fill(rightPairs[3][0]);
  await page.getByLabel('Match 4', { exact: true }).fill(rightPairs[3][1]);
  await expect(preview.locator('.answer-text')).toHaveText(rightPairs.map(([left, right]) => `${left} → ${right}`));
  await expectAccessible(page, 'Matching form');
  for (const width of [300, 375, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `Matching form at ${width}px`);
  }
  await page.getByRole('button', { name: 'Save and submit' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question submitted for review.' })).toBeVisible();

  // The review queue shows the type and the right pairs.
  await page.goto('/?page=review');
  await expect(card(page, prompt)).toContainText('Matching');
  await expect(card(page, prompt).getByRole('list', { name: 'The right pairs' }).getByRole('listitem'))
    .toHaveText(rightPairs.map(([left, right], index) => `${String.fromCharCode(65 + index)}${left} → ${right}`));
  await card(page, prompt).getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question approved.' })).toBeVisible();
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('a visitor matches every item, a match used twice moving with an announcement', async ({ page }) => {
  const watched = await watchPage(page);
  await startQuiz(page);
  const lock = page.getByRole('button', { name: 'Lock answer' });
  await expect(lock).toBeDisabled();
  for (const width of [300, 375, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `Matching question at ${width}px`);
  }
  await expectAccessible(page, 'Matching question');

  // Every match is offered to every item, in the same shuffled order.
  const offered = await matchFor(page, 'Gek').locator('option').allTextContents();
  expect(offered[0]).toBe('Choose a match');
  expect(offered.slice(1).sort()).toEqual(rightPairs.map(([, right]) => right).sort());

  // Traders goes to Korvax after Gek: Gek loses it, which is announced.
  await matchFor(page, 'Gek').selectOption({ label: 'Traders' });
  await matchFor(page, 'Korvax').selectOption({ label: 'Traders' });
  await expect(page.locator('.match-answer [role="status"]')).toHaveText('“Gek” no longer has a match.');
  await expect(matchFor(page, 'Gek')).toHaveValue('');
  await matchAll(page, rightPairs);
  const shown = await pairsShown(page);
  await expect(lock).toBeEnabled();
  await lock.press('Enter');
  await expect(page.locator('.feedback-correct')).toContainText('Correct!');
  await expect(page.locator('.match-item.answer-correct')).toHaveCount(4);
  await expect(matchFor(page, 'Gek')).toBeDisabled();
  await page.getByRole('button', { name: 'View results' }).click();
  await expect(page.getByRole('img', { name: /1 of 1 correct/ })).toBeVisible();
  await page.getByText('Review your answers').click();
  await expect(page.locator('.review-list')).toContainText(shown);
  expect(watched.consoleErrors).toEqual([]);
});

test('a wrong answer shows which pairs were right and the correct pairs', async ({ page }) => {
  const watched = await watchPage(page);
  await startQuiz(page);
  // Gek and Korvax swap their matches; the other two are right.
  await matchAll(page, [['Gek', 'Scholars'], ['Korvax', 'Traders'], ...rightPairs.slice(2)]);
  await page.getByRole('button', { name: 'Lock answer' }).click();
  await expect(page.locator('.feedback-wrong')).toContainText(`The correct pairs: ${await pairsShown(page)}`);
  const item = (left: string) => page.locator('.match-item').filter({ has: matchFor(page, left) });
  await expect(item('Gek')).toContainText('Matches “Traders”');
  await expect(item('Korvax')).toContainText('Matches “Scholars”');
  await expect(item('Vykeen')).toContainText('Right match');
  await expectAccessible(page, 'Matching feedback');
  for (const width of [300, 375, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `Matching feedback at ${width}px`);
  }
  expect(watched.consoleErrors).toEqual([]);
});

test('a Matching question fits 300 px at 2× text, with the feedback (UI-12, A11Y-6)', async ({ page }) => {
  await preferences(page, { fontScale: '2' });
  await page.setViewportSize({ width: 300, height: 800 });
  await startQuiz(page);
  await expectNoHorizontalScroll(page, 'Matching question at 300px, 2×');
  await matchAll(page, rightPairs);
  await page.getByRole('button', { name: 'Lock answer' }).click();
  await expect(page.locator('.feedback')).toBeVisible();
  await expectNoHorizontalScroll(page, 'Matching feedback at 300px, 2×');
});

test('a ranked run takes Matching answers', async ({ page }) => {
  const watched = await watchPage(page);
  const listed = await (await admin.get('/api/admin/ranked/categories')).json() as { id: string; ranked: boolean }[];
  rankedBefore = listed.map(({ id, ranked }) => ({ id, ranked }));
  // A run has at least 3 questions: two more Matching questions join the category for it.
  for (const words of [['One', 'Two', 'Three'], ['Red', 'Green', 'Blue']]) {
    const extra = await moderatorApi.post('/api/member/questions', {
      headers: write, data: { categoryId, prompt: `Match: ${words.join(' ')}?`, type: 'matching', pairs: words.map((word) => ({ left: word, right: `${word}!` })) },
    });
    expect(extra.status(), await extra.text()).toBe(201);
    const { id } = (await extra.json()).question as { id: string };
    expect((await moderatorApi.post(`/api/member/questions/${id}/submit`, { headers: write, data: { version: 1 } })).status()).toBe(200);
    expect((await moderatorApi.post(`/api/member/questions/${id}/approve`, { headers: write, data: { version: 2 } })).status()).toBe(200);
  }
  await settings({ 'ranked.enabled': true, 'ranked.questionsPerRun': 3, 'ranked.secondsPerQuestion': 60, 'ranked.cooldownDays': 0 });
  await rankedCategories(rankedBefore.map(({ id: entry }) => ({ id: entry, ranked: entry === categoryId })));
  try {
    await signIn(page);
    await page.goto('/?page=ranked');
    await page.getByRole('button', { name: 'Start ranked run' }).click();
    for (let number = 1; number <= 3; number += 1) {
      await expect(page.getByText(`Question ${number} of 3`)).toBeVisible();
      await expect(page.getByText('Match each item with one of the answers', { exact: true })).toBeVisible();
      const submit = page.getByRole('button', { name: 'Submit answer' });
      await expect(submit).toBeDisabled();
      if (number === 1) await expectAccessible(page, 'ranked Matching question');
      // Each item takes a different match; whether they are right is not shown.
      const selects = page.locator('.match-item select');
      const count = await selects.count();
      for (let index = 0; index < count; index += 1) await selects.nth(index).selectOption({ index: index + 1 });
      await submit.click();
    }
    await expect(page.getByRole('heading', { level: 1, name: 'Your totals' })).toBeFocused();
    await expect(page.locator('.ranked-totals')).toContainText(/of 3/);
  } finally {
    await rankedCategories(rankedBefore);
    await settings({ 'ranked.enabled': null, 'ranked.questionsPerRun': null, 'ranked.secondsPerQuestion': null, 'ranked.cooldownDays': null });
  }
  expect(watched.consoleErrors).toEqual([]);
});
