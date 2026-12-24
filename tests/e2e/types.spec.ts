import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * True/False and Numeric questions (#101): a Moderator writes one of each in a
 * category of their own and approves them; a visitor plays them in French,
 * with a comma for decimals; a wrong number shows the range that counts; and
 * a ranked run takes both (with a third question, as a run needs three). The test deletes its questions and category, and
 * puts Ranked mode and the other categories back as they were.
 */

const password = 'Member-Password-1!';
const trueFalsePrompt = 'The Atlas is a planet.';
const numericPrompt = 'What is the surface gravity of Earth?';
let admin: APIRequestContext;
let moderatorApi: APIRequestContext;
let categoryId = '';
/** The categories ranked runs drew from before the test. */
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
    data: { username: 'e2e.typist', displayName: 'Traveller Typist', role: 'Moderator', password },
  });
  if (created.status() === 400) expect((await created.json()).fields[0].code).toBe('duplicate');
  else expect(created.status(), await created.text()).toBe(201);
  moderatorApi = await playwright.request.newContext({ baseURL });
  expect((await moderatorApi.post('/api/member/login', { headers: write, data: { username: 'e2e.typist', password } })).status()).toBe(200);
  const category = await moderatorApi.post('/api/member/categories', {
    headers: write,
    data: { shortName: 'types', name: 'Question types', description: 'True or false, and numbers.', priority: 95 },
  });
  if (category.status() === 400) {
    // A retry: the category is still there.
    const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; shortName: string }[];
    categoryId = list.find((entry) => entry.shortName === 'types')!.id;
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
  await page.getByLabel('Username').fill('e2e.typist');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
}

const card = (page: Page, prompt: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: prompt, exact: true }) });

test('a Moderator writes a True/False and a Numeric question, with their previews, and approves them', async ({ page }) => {
  const watched = await watchPage(page);
  await signIn(page);
  await page.goto('/?page=questions');

  // True/False: the two fixed answers, the correct one chosen by the author.
  await page.getByRole('button', { name: 'New question' }).click();
  await page.getByLabel('Category').selectOption({ label: 'Question types' });
  await page.getByRole('radio', { name: 'True or false' }).check();
  await expect(page.getByLabel('Answer A', { exact: true })).toHaveCount(0);
  await page.getByLabel('Question', { exact: true }).fill(trueFalsePrompt);
  await page.getByRole('group', { name: 'The statement is' }).getByRole('radio', { name: 'False' }).check();
  const preview = page.getByRole('region', { name: 'Preview' });
  await expect(preview.locator('.answer-correct')).toContainText('False');
  await expect(preview.locator('.answer-muted')).toContainText('True');
  await expectAccessible(page, 'True/False form');
  await page.getByRole('button', { name: 'Save and submit' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question submitted for review.' })).toBeVisible();

  // Numeric: a number that cannot be read is refused before sending; the preview shows the range that counts.
  await page.getByRole('button', { name: 'New question' }).click();
  await page.getByLabel('Category').selectOption({ label: 'Question types' });
  await page.getByRole('radio', { name: 'Number' }).check();
  await page.getByLabel('Question', { exact: true }).fill(numericPrompt);
  const answer = page.getByLabel('Answer', { exact: true });
  await answer.fill('nine');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(answer).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Answer is not in the right format.')).toBeVisible();
  await answer.fill('9.8');
  await page.getByLabel('Tolerance (±)').fill('0.1');
  await page.getByLabel('Unit').fill('m/s²');
  await expect(preview).toContainText('The correct answer: 9.8 m/s² (anything from 9.7 m/s² to 9.9 m/s² counts)');
  await expectAccessible(page, 'Numeric form');
  for (const width of [300, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `Numeric form at ${width}px`);
  }
  await page.getByRole('button', { name: 'Save and submit' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question submitted for review.' })).toBeVisible();

  // The review queue shows each type's answer; the Moderator approves both.
  await page.goto('/?page=review');
  await expect(card(page, trueFalsePrompt)).toContainText('True or false');
  await expect(card(page, trueFalsePrompt).locator('li').filter({ hasText: 'False' })).toContainText('Correct answer');
  await expect(card(page, numericPrompt)).toContainText('anything from 9.7 m/s² to 9.9 m/s² counts');
  for (const prompt of [trueFalsePrompt, numericPrompt]) {
    await card(page, prompt).getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Question approved.' })).toBeVisible();
  }
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

/** Answers the question shown: True/False with False (key B), Numeric with `number` typed. */
async function answerShown(page: Page, number: string, lock: string, numberLabel: RegExp) {
  const field = page.getByRole('textbox', { name: numberLabel });
  if (await field.count()) await field.fill(number);
  else {
    await page.keyboard.press('b');
    await expect(page.locator('.answer input').nth(1)).toBeChecked();
  }
  await page.getByRole('button', { name: lock }).click();
}

test('a visitor plays both in French, with a comma for decimals and True and False translated', async ({ page }) => {
  const watched = await watchPage(page);
  await preferences(page, { language: 'fr' });
  await page.goto('/?category=types');
  await page.getByRole('button', { name: /Quiz complet/ }).click();
  for (let number = 1; number <= 2; number += 1) {
    await expect(page.getByText(`Question ${number} sur 2`)).toBeVisible();
    const field = page.getByRole('textbox', { name: 'Votre réponse en m/s²' });
    if (await field.count()) {
      await expect(field).toHaveAttribute('inputmode', 'decimal');
      await field.fill('9.8.1');
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByRole('button', { name: 'Valider la réponse' })).toBeDisabled();
      await field.fill('9,85');
      await expect(field).not.toHaveAttribute('aria-invalid', 'true');
      await expectAccessible(page, 'Numeric question');
    } else {
      await expect(page.getByRole('radio', { name: 'Vrai' })).toBeVisible();
      await expect(page.getByRole('radio', { name: 'Faux' })).toBeVisible();
    }
    await answerShown(page, '9,85', 'Valider la réponse', /^Votre réponse/);
    await expect(page.locator('.feedback-correct')).toContainText('Correct !');
    await page.getByRole('button', { name: number === 2 ? 'Voir les résultats' : 'Question suivante' }).click();
  }
  await page.getByText('Revoir vos réponses').click();
  const review = page.locator('.review-list');
  await expect(review).toContainText('Faux');
  await expect(review).toContainText('9,85 m/s²');
  expect(watched.consoleErrors).toEqual([]);
});

test('a wrong number shows the correct answer and the range that counts, at every width', async ({ page }) => {
  await page.goto('/?category=types');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 2; number += 1) {
    // The question is shown before checking which type it is.
    await expect(page.getByText(`Question ${number} of 2`)).toBeVisible();
    const field = page.getByRole('textbox', { name: 'Your answer in m/s²' });
    if (await field.count()) {
      for (const width of [300, 520, 760, 1180]) {
        await page.setViewportSize({ width, height: 800 });
        await expectNoHorizontalScroll(page, `Numeric question at ${width}px`);
      }
      await field.fill('10');
      await page.keyboard.press('Enter');
      await expect(page.locator('.feedback-wrong')).toContainText('The correct answer: 9.8 m/s² (anything from 9.7 m/s² to 9.9 m/s² counts)');
      await expect(field).toBeDisabled();
    } else {
      await page.keyboard.press('a');
      await page.keyboard.press('Enter');
      await expect(page.locator('.feedback-wrong')).toContainText('The correct answer: False');
    }
    await page.getByRole('button', { name: number === 2 ? 'View results' : 'Next question' }).click();
  }
  await expect(page.getByRole('img', { name: /0 of 2 correct/ })).toBeVisible();
});

test('both types fit 300 px at 2× text, with the feedback (UI-12, A11Y-6)', async ({ page }) => {
  await preferences(page, { fontScale: '2' });
  await page.setViewportSize({ width: 300, height: 800 });
  await page.goto('/?category=types');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 2; number += 1) {
    await expect(page.getByText(`Question ${number} of 2`)).toBeVisible();
    await expectNoHorizontalScroll(page, `question ${number} at 300px, 2×`);
    await answerShown(page, '10', 'Lock answer', /^Your answer/);
    await expect(page.locator('.feedback')).toBeVisible();
    await expectNoHorizontalScroll(page, `feedback ${number} at 300px, 2×`);
    await page.getByRole('button', { name: number === 2 ? 'View results' : 'Next question' }).click();
  }
});

test('a ranked run takes a True/False and a Numeric answer', async ({ page }) => {
  const watched = await watchPage(page);
  const listed = await (await admin.get('/api/admin/ranked/categories')).json() as { id: string; ranked: boolean }[];
  rankedBefore = listed.map(({ id, ranked }) => ({ id, ranked }));
  // A run has at least 3 questions: a second True/False one, false as well, joins the category for it.
  const extra = await moderatorApi.post('/api/member/questions', { headers: write, data: { categoryId, prompt: 'The Korvax are plants.', type: 'true_false', isTrue: false } });
  expect(extra.status(), await extra.text()).toBe(201);
  const { id } = (await extra.json()).question as { id: string };
  expect((await moderatorApi.post(`/api/member/questions/${id}/submit`, { headers: write, data: { version: 1 } })).status()).toBe(200);
  expect((await moderatorApi.post(`/api/member/questions/${id}/approve`, { headers: write, data: { version: 2 } })).status()).toBe(200);
  await settings({ 'ranked.enabled': true, 'ranked.questionsPerRun': 3, 'ranked.secondsPerQuestion': 60, 'ranked.cooldownDays': 0 });
  await rankedCategories(rankedBefore.map(({ id }) => ({ id, ranked: id === categoryId })));
  try {
    await signIn(page);
    await page.goto('/?page=ranked');
    await expect(page.getByText('Number questions get 90 seconds, and typed, ordering and matching questions 120 seconds.')).toBeVisible();
    await page.getByRole('button', { name: 'Start ranked run' }).click();
    for (let number = 1; number <= 3; number += 1) {
      await expect(page.getByText(`Question ${number} of 3`)).toBeVisible();
      const field = page.getByRole('textbox', { name: 'Your answer in m/s²' });
      if (await field.count()) {
        await expect(page.getByText('Type a number', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Submit answer' })).toBeDisabled();
        await expectAccessible(page, 'ranked Numeric question');
        // #105: a Numeric question gets 1.5 × the 60-second base.
        await expect(page.locator('.ranked-timer progress')).toHaveAttribute('max', '90');
      } else {
        await expect(page.getByRole('radio', { name: 'False' })).toBeVisible();
        await expect(page.locator('.ranked-timer progress')).toHaveAttribute('max', '60');
      }
      await answerShown(page, '9.8', 'Submit answer', /^Your answer/);
    }
    await expect(page.getByRole('heading', { level: 1, name: 'Your totals' })).toBeFocused();
    await expect(page.locator('.ranked-totals')).toContainText(/Correct\s*3 of 3/);
  } finally {
    await rankedCategories(rankedBefore);
    await settings({ 'ranked.enabled': null, 'ranked.questionsPerRun': null, 'ranked.secondsPerQuestion': null, 'ranked.cooldownDays': null });
  }
  expect(watched.consoleErrors).toEqual([]);
});
