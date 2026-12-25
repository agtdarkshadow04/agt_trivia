import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * The Daily Challenge (#110): a visitor plays today's questions with nothing
 * stored; a member's first answer starts their one attempt, they continue it
 * after leaving, and the finished day shows its grid and streak on the
 * challenge, the home page and My scores. The Admin leaves every category but
 * Space out of the challenge through the dashboard, so its questions are the
 * seeded multiple-choice ones, and includes them all again at the end.
 */

const password = 'Member-Password-1!';
let admin: APIRequestContext;

async function includeOnly(shortName: string | null) {
  const categories = await (await admin.get('/api/admin/daily/categories')).json() as { id: string; shortName: string }[];
  const response = await admin.put('/api/admin/daily/categories', {
    headers: { 'x-agt-request': '1' },
    data: { categories: categories.map((category) => ({ id: category.id, daily: shortName === null || category.shortName === shortName })) },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function settings(values: Record<string, unknown>) {
  const response = await admin.put('/api/admin/settings', { headers: { 'x-agt-request': '1' }, data: { values } });
  expect(response.status(), await response.text()).toBe(200);
}

test.beforeAll(async ({ playwright }) => {
  admin = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL, storageState: adminState });
  const response = await admin.post('/api/admin/members', {
    headers: { 'x-agt-request': '1' },
    data: { username: 'e2e.daily', displayName: 'Traveller Daily', role: 'Player', password },
  });
  if (response.status() === 400) expect((await response.json()).fields[0].code).toBe('duplicate');
  else expect(response.status(), await response.text()).toBe(201);
  await settings({ 'daily.questionCount': 3 });
  await includeOnly('space');
});

test.afterAll(async () => {
  await includeOnly(null);
  await settings({ 'daily.questionCount': null });
  await admin.dispose();
});

/**
 * Answers the question shown: its right answer when `right`, else a wrong one
 * (the seeded Space questions label them), then moves on.
 */
async function answer(page: Page, right: boolean, last: boolean) {
  await page.getByRole('radio', { name: right ? /^Right/ : /^Wrong/ }).first().check();
  await page.getByRole('button', { name: 'Lock answer' }).click();
  await expect(page.getByText(right ? 'Your answer: correct' : 'Your answer: incorrect').first()).toBeVisible();
  await page.getByRole('button', { name: last ? 'View results' : 'Next question' }).click();
}

test('the Admin chooses the Daily Challenge categories in the Settings tab', async ({ browser }) => {
  await includeOnly(null);
  const context = await browser.newContext({ storageState: adminState });
  const page = await context.newPage();
  await page.goto('/admin');
  await expect(page.getByLabel('Offer the Daily Challenge')).toBeChecked();
  await expect(page.getByLabel('Questions in the Daily Challenge')).toHaveValue('3');
  const group = page.getByRole('group', { name: 'Daily Challenge categories' });
  for (const box of await group.getByRole('checkbox').all()) {
    const name = await box.evaluate((element) => element.closest('label')!.textContent ?? '');
    if (name.startsWith('Space ')) await box.check();
    else await box.uncheck();
  }
  await expect(group.getByRole('checkbox', { name: /^Space/ })).toBeChecked();
  await page.getByRole('button', { name: 'Save Daily Challenge categories' }).click();
  await expect(page.getByText('The Daily Challenge categories were saved.')).toBeVisible();
  await expectAccessible(page, 'settings tab with the Daily Challenge');
  await context.close();
  const listed = await (await admin.get('/api/admin/daily/categories')).json() as { shortName: string; daily: boolean }[];
  expect(listed.filter((category) => category.daily).map((category) => category.shortName)).toEqual(['space']);
});

test('a visitor plays today\'s challenge from the home page, and nothing is kept', async ({ page }) => {
  const watched = await watchPage(page);
  await page.goto('/');
  const panel = page.getByRole('region', { name: 'Daily Challenge' });
  await expect(panel.getByText('3 questions, the same for everyone today.')).toBeVisible();
  await panel.getByRole('button', { name: 'Play the Daily Challenge' }).click();
  await expect(page).toHaveURL(/\?page=daily$/);
  await expect(page.getByRole('heading', { level: 1, name: "Today's challenge" })).toBeFocused();
  await expect(page.getByText('Sign in to keep your result and build a streak.')).toBeVisible();
  await expectAccessible(page, 'daily intro for a visitor');

  await page.getByRole('button', { name: "Start today's challenge" }).click();
  await expect(page.getByText('space', { exact: true })).toBeVisible();
  await answer(page, true, false);
  await answer(page, false, false);
  await answer(page, true, true);

  await expect(page.getByRole('heading', { level: 1, name: "Today's challenge is done" })).toBeFocused();
  await expect(page.getByText('You got 2 of 3 right.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Your answers in order: 2 of 3 right' })).toHaveText('🟩🟥🟩');
  await expect(page.getByText(/^The next challenge starts /)).toBeVisible();
  await page.getByText('Review your answers').click();
  await expect(page.locator('.review-item')).toHaveCount(3);
  await expectAccessible(page, 'daily results for a visitor');

  // Share: the clipboard gets the score and the grid, never a question.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); });
  await page.getByRole('button', { name: 'Share result' }).click();
  await expect(page.getByText('Copied to the clipboard', { exact: false })).toBeVisible();
  const shared = await page.evaluate(() => navigator.clipboard.readText());
  expect(shared).toMatch(/^AGT Galactic Trivia Daily Challenge \d{4}-\d{2}-\d{2}: 2\/3 🟩🟥🟩 https?:\/\/[^ ]+\/\?page=daily$/);
  expect(shared).not.toContain('Space question');

  // Nothing was kept: the visitor starts over.
  await page.reload();
  await expect(page.getByRole('button', { name: "Start today's challenge" })).toBeVisible();
  expect(watched.consoleErrors).toEqual([]);
});

test('a member\'s first answer starts their attempt, which they continue and finish once, with a streak', async ({ page }) => {
  const watched = await watchPage(page);
  await page.goto('/?page=login');
  await page.getByLabel('Username').fill('e2e.daily');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();

  const panel = page.getByRole('region', { name: 'Daily Challenge' });
  await expect(panel.getByText('Current streak')).toBeVisible();
  await panel.getByRole('button', { name: 'Play the Daily Challenge' }).click();
  await expect(page.getByText('You get one attempt a day: your first answer starts it, and every answer is final.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: "Start today's challenge" }).click();
  await answer(page, true, false);

  // Leaving keeps the answer: the challenge continues at the next question.
  await page.locator('a.brand').click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
  await page.getByRole('region', { name: 'Daily Challenge' }).getByRole('button', { name: 'Play the Daily Challenge' }).click();
  await expect(page.getByRole('img', { name: 'Your answers in order: 1 of 1 right' })).toHaveText('🟩');
  await page.getByRole('button', { name: "Continue today's challenge" }).click();
  await expect(page.getByText('Question 1 of 2')).toBeVisible();
  await answer(page, false, false);
  await answer(page, true, true);

  await expect(page.getByRole('heading', { level: 1, name: "Today's challenge is done" })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Your answers in order: 2 of 3 right' })).toHaveText('🟩🟥🟩');
  const streak = page.locator('.daily-streak');
  await expect(streak).toContainText('Current streak1');
  await expect(streak).toContainText('Best streak1');
  await expectAccessible(page, 'daily results for a member');

  // The day is done: it shows its result, on the challenge, the home page and My scores.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: "Today's challenge is done" })).toBeVisible();
  await expect(page.getByRole('button', { name: "Start today's challenge" })).toHaveCount(0);
  await page.locator('a.brand').click();
  const home = page.getByRole('region', { name: 'Daily Challenge' });
  await expect(home.getByText('Done for today: 2 of 3 right.')).toBeVisible();
  await expect(home.getByRole('button', { name: "See today's result" })).toBeVisible();
  await page.getByRole('link', { name: 'My scores' }).click();
  await expect(page.getByRole('region', { name: 'Daily Challenge' }).locator('.daily-streak')).toContainText('Current streak1');
  expect(watched.consoleErrors).toEqual([]);
});

/** A new Player signed in on `page`, for a day of their own. */
async function newPlayer(page: Page) {
  const username = `e2e.d${Date.now() % 1_000_000}`;
  const response = await admin.post('/api/admin/members', {
    headers: { 'x-agt-request': '1' },
    data: { username, displayName: `Traveller ${username}`, role: 'Player', password },
  });
  expect(response.status(), await response.text()).toBe(201);
  await page.goto('/?page=login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
}

test('a member whose day changed before their first answer continues with the question their page never had', async ({ page }) => {
  await newPlayer(page);
  await page.goto('/?page=daily');
  await page.getByRole('button', { name: "Start today's challenge" }).click();
  // The page has three questions; the Admin makes it four before the first answer, so the attempt holds four.
  await settings({ 'daily.questionCount': 4 });
  try {
    await answer(page, true, false);
    await answer(page, true, false);
    await answer(page, true, true);
    // The server still waits for the fourth: not done, but Continue today's challenge with it.
    await expect(page.getByRole('button', { name: "Continue today's challenge" })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: "Today's challenge is done" })).toHaveCount(0);
    await page.getByRole('button', { name: "Continue today's challenge" }).click();
    await expect(page.getByText('Question 1 of 1')).toBeVisible();
    await answer(page, true, true);
    await expect(page.getByRole('heading', { level: 1, name: "Today's challenge is done" })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Your answers in order: 4 of 4 right' })).toHaveText('🟩🟩🟩🟩');
    await expect(page.locator('.daily-streak')).toContainText('Current streak1');
  } finally {
    await settings({ 'daily.questionCount': 3 });
  }
});

test('a member\'s last question withdrawn as they answer it finishes the day with its streak', async ({ page, playwright }) => {
  const moderatorName = `e2e.m${Date.now() % 1_000_000}`;
  expect((await admin.post('/api/admin/members', {
    headers: { 'x-agt-request': '1' },
    data: { username: moderatorName, displayName: `Moderator ${moderatorName}`, role: 'Moderator', password },
  })).status()).toBe(201);
  const moderator = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL, extraHTTPHeaders: { 'x-agt-request': '1' } });
  expect((await moderator.post('/api/member/login', { data: { username: moderatorName, password } })).status()).toBe(200);
  const status = async (id: string, verb: 'unpublish' | 'submit' | 'approve') => {
    const { version } = await (await moderator.get(`/api/member/questions/${id}`)).json() as { version: number };
    const response = await moderator.post(`/api/member/questions/${id}/${verb}`, { data: { version } });
    expect(response.status(), await response.text()).toBe(200);
  };

  await newPlayer(page);
  await page.goto('/?page=daily');
  const { questions } = await (await admin.get('/api/daily')).json() as { questions: { id: string }[] };
  const last = questions[questions.length - 1].id;
  await page.getByRole('button', { name: "Start today's challenge" }).click();
  await answer(page, true, false);
  await answer(page, true, false);
  await status(last, 'unpublish');
  // A slow connection: the attempt is read again slowly after the answer is refused.
  await page.route('**/api/member/daily', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  try {
    await page.getByRole('radio', { name: /^Right/ }).first().check();
    await page.getByRole('button', { name: 'Lock answer' }).click();
    await page.getByRole('button', { name: 'View results' }).click();
    await expect(page.getByRole('heading', { level: 1, name: "Today's challenge is done" })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Your answers in order: 2 of 2 right' })).toHaveText('🟩🟩⬛');
    // The server's streak, not the one loaded with the page.
    await expect(page.locator('.daily-streak')).toContainText('Current streak1');
    await expect(page.locator('.daily-streak')).toContainText('Best streak1');
    // The review stays.
    await expect(page.getByText('Review your answers')).toBeVisible();
  } finally {
    await status(last, 'submit');
    await status(last, 'approve');
    await moderator.dispose();
  }
});

test('the Daily Challenge fits every width, and 300 px at 2× text (UI-12, A11Y-6)', async ({ page }) => {
  await page.goto('/?page=daily');
  await expect(page.getByRole('button', { name: "Start today's challenge" })).toBeVisible();
  for (const width of [300, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `daily intro at ${width}px`);
  }
  await preferences(page, { fontScale: 2 });
  await page.setViewportSize({ width: 300, height: 800 });
  await page.goto('/?page=daily');
  await page.getByRole('button', { name: "Start today's challenge" }).click();
  await expectNoHorizontalScroll(page, 'daily question at 300px and 2× text');
  for (let index = 0; index < 3; index += 1) await answer(page, true, index === 2);
  await expect(page.getByRole('img', { name: 'Your answers in order: 3 of 3 right' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'daily results at 300px and 2× text');
  await expectAccessible(page, 'daily results at 2× text');
});

test('the Daily Challenge is gone while the Admin has it off', async ({ page }) => {
  await settings({ 'daily.enabled': false });
  try {
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'The archive' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Daily Challenge' })).toHaveCount(0);
    await page.goto('/?page=daily');
    await expect(page).toHaveURL(/\/$/);
  } finally {
    await settings({ 'daily.enabled': null });
  }
});
