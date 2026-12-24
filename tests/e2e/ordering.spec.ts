import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * Ordering questions (#103): a Moderator writes one in a category of their
 * own, reorders its items in the form and approves it; a visitor puts the
 * shuffled items in order with the keyboard alone, each move announced, and
 * sees which positions were right after a wrong order; the screen fits every
 * width, and 300 px at twice the text size; and a ranked run takes Ordering
 * answers. The test deletes its questions and category, and puts Ranked mode
 * and the other categories back as they were.
 */

const password = 'Member-Password-1!';
const prompt = 'Put these in the order they formed, oldest first.';
const rightOrder = ['Big Bang', 'First stars', 'Sun', 'Earth'];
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
    data: { username: 'e2e.sequencer', displayName: 'Traveller Sequencer', role: 'Moderator', password },
  });
  if (created.status() === 400) expect((await created.json()).fields[0].code).toBe('duplicate');
  else expect(created.status(), await created.text()).toBe(201);
  moderatorApi = await playwright.request.newContext({ baseURL });
  expect((await moderatorApi.post('/api/member/login', { headers: write, data: { username: 'e2e.sequencer', password } })).status()).toBe(200);
  const category = await moderatorApi.post('/api/member/categories', {
    headers: write,
    data: { shortName: 'ordered', name: 'Ordered items', description: 'Put things in order.', priority: 93 },
  });
  if (category.status() === 400) {
    // A retry: the category is still there.
    const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; shortName: string }[];
    categoryId = list.find((entry) => entry.shortName === 'ordered')!.id;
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
  await page.getByLabel('Username').fill('e2e.sequencer');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
}

const card = (page: Page, text: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: text, exact: true }) });
const shownOrder = (page: Page) => page.locator('.order-list .order-item-text').allTextContents();

async function startQuiz(page: Page) {
  await page.goto('/?category=ordered');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  await expect(page.getByText('Question 1 of 1')).toBeVisible();
  await expect(page.getByText('Put the items in the right order', { exact: true })).toBeVisible();
}

test('a Moderator writes an Ordering question, reorders its items, and approves it', async ({ page }) => {
  const watched = await watchPage(page);
  await signIn(page);
  await page.goto('/?page=questions');
  await page.getByRole('button', { name: 'New question' }).click();
  await page.getByLabel('Category').selectOption({ label: 'Ordered items' });
  await page.getByRole('radio', { name: 'Ordering' }).check();
  await expect(page.getByLabel('Answer A', { exact: true })).toHaveCount(0);
  await page.getByLabel('Question', { exact: true }).fill(prompt);
  const preview = page.getByRole('region', { name: 'Preview' });
  await expect(preview).toContainText('Add the items to see them here.');

  // Three items to start with; a duplicate is refused before sending; a fourth is added and moved into place.
  await page.getByLabel('Item 1', { exact: true }).fill('Big Bang');
  await page.getByLabel('Item 2', { exact: true }).fill('Sun');
  const third = page.getByLabel('Item 3', { exact: true });
  await third.fill('big bang');
  await expect(page.getByRole('button', { name: 'Remove item 1' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(third).toHaveAttribute('aria-invalid', 'true');
  await third.fill('First stars');
  await page.getByRole('button', { name: 'Move item 3 up' }).click();
  await page.getByRole('button', { name: 'Add an item' }).click();
  await page.getByLabel('Item 4', { exact: true }).fill('Earth');
  for (const [index, text] of rightOrder.entries()) await expect(page.getByLabel(`Item ${index + 1}`, { exact: true })).toHaveValue(text);
  await expect(preview.locator('.answer-text')).toHaveText(rightOrder);
  await expectAccessible(page, 'Ordering form');
  for (const width of [300, 375, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `Ordering form at ${width}px`);
  }
  await page.getByRole('button', { name: 'Save and submit' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question submitted for review.' })).toBeVisible();

  // The review queue shows the type and the right order.
  await page.goto('/?page=review');
  await expect(card(page, prompt)).toContainText('Ordering');
  await expect(card(page, prompt).getByRole('list', { name: 'The right order' }).getByRole('listitem')).toHaveText(rightOrder.map((text, index) => `${index + 1}${text}`));
  await card(page, prompt).getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question approved.' })).toBeVisible();
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('a visitor puts the items in order with the keyboard alone, each move announced', async ({ page }) => {
  const watched = await watchPage(page);
  await startQuiz(page);
  const drawn = await shownOrder(page);
  expect([...drawn].sort()).toEqual([...rightOrder].sort());
  expect(drawn).not.toEqual(rightOrder);
  await expect(page.getByRole('button', { name: 'Lock answer' })).toBeEnabled();
  // Number keys pick answers in choice questions only: here they leave the order alone.
  await page.locator('body').press('1');
  expect(await shownOrder(page)).toEqual(drawn);
  for (const width of [300, 375, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `Ordering question at ${width}px`);
  }
  await expectAccessible(page, 'Ordering question');

  // Each item in turn moves up into its place: Enter on its focused Move up button, which keeps the focus.
  const announcement = page.locator('.order-answer [role="status"]');
  for (const [target, text] of rightOrder.entries()) {
    const from = (await shownOrder(page)).indexOf(text);
    if (from === target) continue;
    await page.getByRole('button', { name: `Move “${text}” up` }).focus();
    for (let position = from; position > target; position -= 1) {
      await page.keyboard.press('Enter');
      await expect(announcement).toHaveText(`“${text}” moved to position ${position} of 4.`);
    }
    await expect(page.getByRole('button', { name: target === 0 ? `Move “${text}” down` : `Move “${text}” up` })).toBeFocused();
  }
  expect(await shownOrder(page)).toEqual(rightOrder);
  await page.getByRole('button', { name: 'Lock answer' }).press('Enter');
  await expect(page.locator('.feedback-correct')).toContainText('Correct!');
  await expect(page.locator('.order-item.answer-correct')).toHaveCount(4);
  await expect(page.getByRole('button', { name: /^Move/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'View results' }).click();
  await expect(page.getByRole('img', { name: /1 of 1 correct/ })).toBeVisible();
  await page.getByText('Review your answers').click();
  await expect(page.locator('.review-list')).toContainText(rightOrder.join(', '));
  expect(watched.consoleErrors).toEqual([]);
});

test('a wrong order shows which positions were right and the correct order', async ({ page }) => {
  const watched = await watchPage(page);
  await startQuiz(page);
  // Dragging works too: the last item dropped on the first.
  const before = await shownOrder(page);
  const items = page.locator('.order-list .order-item');
  await items.nth(3).dragTo(items.nth(0));
  await expect(page.locator('.order-list .order-item-text').first()).toHaveText(before[3]);
  // Whatever the order now, make sure it is wrong: swap the first two if it happens to be right.
  if ((await shownOrder(page)).join() === rightOrder.join()) {
    await page.getByRole('button', { name: `Move “${rightOrder[0]}” down` }).click();
  }
  const given = await shownOrder(page);
  await page.getByRole('button', { name: 'Lock answer' }).click();
  await expect(page.locator('.feedback-wrong')).toContainText(`The correct order: ${rightOrder.join(', ')}`);
  for (const [index, text] of given.entries()) {
    const item = items.nth(index);
    const belongs = rightOrder.indexOf(text);
    await expect(item).toContainText(belongs === index ? 'Right place' : `Belongs at position ${belongs + 1}`);
  }
  await expectAccessible(page, 'Ordering feedback');
  for (const width of [300, 375, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `Ordering feedback at ${width}px`);
  }
  expect(watched.consoleErrors).toEqual([]);
});

test('an Ordering question fits 300 px at 2× text, with the feedback (UI-12, A11Y-6)', async ({ page }) => {
  await preferences(page, { fontScale: '2' });
  await page.setViewportSize({ width: 300, height: 800 });
  await startQuiz(page);
  await expectNoHorizontalScroll(page, 'Ordering question at 300px, 2×');
  await page.getByRole('button', { name: 'Lock answer' }).click();
  await expect(page.locator('.feedback')).toBeVisible();
  await expectNoHorizontalScroll(page, 'Ordering feedback at 300px, 2×');
});

test('a ranked run takes Ordering answers', async ({ page }) => {
  const watched = await watchPage(page);
  const listed = await (await admin.get('/api/admin/ranked/categories')).json() as { id: string; ranked: boolean }[];
  rankedBefore = listed.map(({ id, ranked }) => ({ id, ranked }));
  // A run has at least 3 questions: two more Ordering questions join the category for it.
  for (const items of [['Mercury', 'Venus', 'Earth'], ['One', 'Two', 'Three', 'Four']]) {
    const extra = await moderatorApi.post('/api/member/questions', {
      headers: write, data: { categoryId, prompt: `Order: ${items.join(' ')}?`, type: 'ordering', items },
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
      await expect(page.getByText('Put the items in the right order', { exact: true })).toBeVisible();
      if (number === 1) {
        await expectAccessible(page, 'ranked Ordering question');
        const first = (await shownOrder(page))[0];
        await page.getByRole('button', { name: `Move “${first}” down` }).click();
        await expect(page.locator('.order-list .order-item-text').nth(1)).toHaveText(first);
      }
      await page.getByRole('button', { name: 'Submit answer' }).click();
    }
    await expect(page.getByRole('heading', { level: 1, name: 'Your totals' })).toBeFocused();
    await expect(page.locator('.ranked-totals')).toContainText(/of 3/);
  } finally {
    await rankedCategories(rankedBefore);
    await settings({ 'ranked.enabled': null, 'ranked.questionsPerRun': null, 'ranked.secondsPerQuestion': null, 'ranked.cooldownDays': null });
  }
  expect(watched.consoleErrors).toEqual([]);
});
