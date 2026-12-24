import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * Question explanations (#106): a Moderator writes a question with a
 * "Did you know?" in Markdown and a source link, sees it in the preview, and
 * writes a second one without, which gets the hint; both are approved. A
 * visitor gets the explanation once the answer is checked and again in the
 * answer review, with raw HTML shown as text and only http(s) links kept
 * (SEC-12, SEC-13). The test deletes its questions and category.
 */

const password = 'Member-Password-1!';
const explainedPrompt = 'Which planet is the largest?';
const plainPrompt = 'Which planet is closest to the Sun?';
const explanation = [
  '**Jupiter** is more than twice as massive as every other planet together.',
  '',
  '- It has <img src=x onerror=alert(1)> dozens of moons',
  '- [A bad link](javascript:alert(1)) and [a good one](https://example.org/jupiter)',
].join('\n');
let admin: APIRequestContext;
let moderatorApi: APIRequestContext;
let categoryId = '';

const write = { 'x-agt-request': '1' };

test.beforeAll(async ({ playwright }) => {
  const baseURL = test.info().project.use.baseURL;
  admin = await playwright.request.newContext({ baseURL, storageState: adminState });
  const created = await admin.post('/api/admin/members', {
    headers: write,
    data: { username: 'e2e.explainer', displayName: 'Traveller Explainer', role: 'Moderator', password },
  });
  if (created.status() === 400) expect((await created.json()).fields[0].code).toBe('duplicate');
  else expect(created.status(), await created.text()).toBe(201);
  moderatorApi = await playwright.request.newContext({ baseURL });
  expect((await moderatorApi.post('/api/member/login', { headers: write, data: { username: 'e2e.explainer', password } })).status()).toBe(200);
  const category = await moderatorApi.post('/api/member/categories', {
    headers: write,
    data: { shortName: 'explain', name: 'Explained planets', description: 'Questions with a Did you know?', priority: 94 },
  });
  if (category.status() === 400) {
    // A retry: the category is still there.
    const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; shortName: string }[];
    categoryId = list.find((entry) => entry.shortName === 'explain')!.id;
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
  await page.getByLabel('Username').fill('e2e.explainer');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
}

const card = (page: Page, prompt: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: prompt, exact: true }) });

async function writeChoiceQuestion(page: Page, prompt: string, right: string, wrong: string) {
  await page.getByRole('button', { name: 'New question' }).click();
  await page.getByLabel('Category').selectOption({ label: 'Explained planets' });
  await page.getByLabel('Question', { exact: true }).fill(prompt);
  await page.getByLabel('Answer A', { exact: true }).fill(right);
  await page.getByLabel('Answer B', { exact: true }).fill(wrong);
}

/** What SEC-12 and SEC-13 ask of a rendered explanation: Markdown, raw HTML as text, and only http(s) links, opening in a new tab. */
async function expectSafeExplanation(box: ReturnType<Page['locator']>) {
  await expect(box).toContainText('Did you know?');
  await expect(box.locator('strong')).toHaveText('Jupiter');
  await expect(box.locator('li')).toHaveCount(2);
  await expect(box).toContainText('<img src=x onerror=alert(1)>');
  await expect(box.locator('img')).toHaveCount(0);
  await expect(box.locator('a[href^="javascript"]')).toHaveCount(0);
  await expect(box).toContainText('A bad link');
  const good = box.getByRole('link', { name: 'a good one' });
  await expect(good).toHaveAttribute('href', 'https://example.org/jupiter');
  await expect(good).toHaveAttribute('target', '_blank');
  await expect(good).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(good.locator('.sr-only')).toHaveText('(opens in a new tab)');
  const source = box.getByRole('link', { name: /Source: en\.wikipedia\.org/ });
  await expect(source).toHaveAttribute('href', 'https://en.wikipedia.org/wiki/Jupiter');
  await expect(source).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(source).toHaveAttribute('target', '_blank');
}

test('a Moderator writes an explanation with its preview, gets the hint without one, and approves both', async ({ page }) => {
  const watched = await watchPage(page);
  await signIn(page);
  await page.goto('/?page=questions');

  await writeChoiceQuestion(page, explainedPrompt, 'Jupiter', 'Mars');
  const explanationField = page.getByLabel('Explanation (optional)');
  await expect(page.getByText('It is optional, but players learn more from one.')).toBeVisible();
  await explanationField.fill(`${explanation}\n\n`);
  // The counter counts as the server does: the blank lines at the end are left out.
  await expect(page.getByText(`${[...explanation].length} of 1,000 characters.`)).toBeVisible();
  await expect(page.getByText('It is optional, but players learn more from one.')).toHaveCount(0);
  const source = page.getByLabel('Source link (optional)');
  await source.fill('javascript:alert(1)');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(source).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Source link (optional) must be a valid web address.')).toBeVisible();
  await source.fill('https://en.wikipedia.org/wiki/Jupiter');
  const preview = page.getByRole('region', { name: 'Preview' });
  await expectSafeExplanation(preview.locator('.explanation'));
  await expectAccessible(page, 'question form with an explanation');
  for (const width of [300, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `question form at ${width}px`);
  }
  await page.getByRole('button', { name: 'Save and submit' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question submitted for review.' })).toBeVisible();

  // Without an explanation: saved all the same, with the notice that one helps.
  await writeChoiceQuestion(page, plainPrompt, 'Mercury', 'Venus');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question saved as a draft.' })).toBeVisible();
  await expect(page.locator('.admin-notice').filter({ hasText: 'Worth a second look:' })).toContainText('It is optional, but players learn more from one.');
  await card(page, plainPrompt).getByRole('button', { name: 'Submit for review' }).click();

  // The review queue shows the explanation, and the hint where there is none.
  await page.goto('/?page=review');
  await expectSafeExplanation(card(page, explainedPrompt).locator('.explanation'));
  await expect(card(page, plainPrompt)).toContainText('No explanation yet: players learn more from one.');
  for (const prompt of [explainedPrompt, plainPrompt]) {
    await card(page, prompt).getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Question approved.' })).toBeVisible();
  }
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('a visitor gets the explanation once the answer is checked and again in the review, never before', async ({ page }) => {
  const watched = await watchPage(page);
  await page.goto('/?category=explain');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 2; number += 1) {
    await expect(page.getByText(`Question ${number} of 2`)).toBeVisible();
    await expect(page.locator('.explanation')).toHaveCount(0);
    const explained = await page.getByRole('heading', { name: explainedPrompt }).count() > 0;
    await page.keyboard.press('a');
    await page.keyboard.press('Enter');
    await expect(page.locator('.feedback')).toBeVisible();
    if (explained) {
      await expectSafeExplanation(page.locator('.explanation'));
      await expectAccessible(page, 'feedback with an explanation');
      for (const width of [300, 1180]) {
        await page.setViewportSize({ width, height: 800 });
        await expectNoHorizontalScroll(page, `feedback with an explanation at ${width}px`);
      }
    } else {
      await expect(page.locator('.explanation')).toHaveCount(0);
    }
    await page.getByRole('button', { name: number === 2 ? 'View results' : 'Next question' }).click();
  }
  await page.getByText('Review your answers').click();
  const review = page.locator('.review-list');
  await expect(review.locator('.explanation')).toHaveCount(1);
  await expectSafeExplanation(review.locator('.review-item').filter({ hasText: explainedPrompt }).locator('.explanation'));
  expect(watched.consoleErrors).toEqual([]);
});

test('the explanation fits 300 px at 2× text (UI-12, A11Y-6)', async ({ page }) => {
  await preferences(page, { fontScale: '2' });
  await page.setViewportSize({ width: 300, height: 800 });
  await page.goto('/?category=explain');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 2; number += 1) {
    await expect(page.getByText(`Question ${number} of 2`)).toBeVisible();
    await page.keyboard.press('a');
    await page.keyboard.press('Enter');
    await expect(page.locator('.feedback')).toBeVisible();
    await expectNoHorizontalScroll(page, `question ${number} with its feedback at 300px, 2×`);
    await page.getByRole('button', { name: number === 2 ? 'View results' : 'Next question' }).click();
  }
});
