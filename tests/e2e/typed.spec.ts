import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * Short answer and Fill in the blank questions (#102): a Moderator writes one
 * of each in a category of their own, tries answers in the form and approves
 * them; a visitor plays them, a typo still counting; a member reports a wrong
 * answer as one that should have counted, and the Moderator sees it; and a
 * ranked run takes both (with a third question, as a run needs three). The
 * test deletes its questions and category, dismisses its report, and puts
 * Ranked mode and the other categories back as they were.
 */

const password = 'Member-Password-1!';
const shortPrompt = 'Where does every Traveller meet the Nexus?';
const blankPrompt = 'Travellers journey toward the galactic ___.';
// The question's heading in a list, its blank shown as a gap.
const blankShown = /^Travellers journey toward the galactic/;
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
    data: { username: 'e2e.wordsmith', displayName: 'Traveller Wordsmith', role: 'Moderator', password },
  });
  if (created.status() === 400) expect((await created.json()).fields[0].code).toBe('duplicate');
  else expect(created.status(), await created.text()).toBe(201);
  moderatorApi = await playwright.request.newContext({ baseURL });
  expect((await moderatorApi.post('/api/member/login', { headers: write, data: { username: 'e2e.wordsmith', password } })).status()).toBe(200);
  const category = await moderatorApi.post('/api/member/categories', {
    headers: write,
    data: { shortName: 'typed', name: 'Typed answers', description: 'Short answers and blanks.', priority: 94 },
  });
  if (category.status() === 400) {
    // A retry: the category is still there.
    const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; shortName: string }[];
    categoryId = list.find((entry) => entry.shortName === 'typed')!.id;
  } else {
    expect(category.status(), await category.text()).toBe(201);
    categoryId = (await category.json()).category.id;
  }
});

test.afterAll(async () => {
  // Any report this test left open goes, so the review count other specs see stays theirs.
  const reports = await (await moderatorApi.get('/api/member/reports?limit=200')).json() as { items: { id: string; version: number; categoryId: string }[] };
  for (const report of reports.items.filter((item) => item.categoryId === categoryId)) {
    await moderatorApi.post(`/api/member/reports/${report.id}/dismiss`, { headers: write, data: { version: report.version, resolutionNote: '' } });
  }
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
  await page.getByLabel('Username').fill('e2e.wordsmith');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
}

const card = (page: Page, prompt: string | RegExp) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: prompt, exact: true }) });
const blankBox = (page: Page) => page.getByRole('textbox', { name: 'The missing word' });
const textBox = (page: Page) => page.getByRole('textbox', { name: 'Your answer', exact: true });

test('a Moderator writes a Short answer and a Fill in the blank question, tries answers, and approves them', async ({ page }) => {
  const watched = await watchPage(page);
  await signIn(page);
  await page.goto('/?page=questions');

  // Short answer: two accepted answers, the same one twice refused, and Try an answer.
  await page.getByRole('button', { name: 'New question' }).click();
  await page.getByLabel('Category').selectOption({ label: 'Typed answers' });
  await page.getByRole('radio', { name: 'Short answer' }).check();
  await expect(page.getByLabel('Answer A', { exact: true })).toHaveCount(0);
  await page.getByLabel('Question', { exact: true }).fill(shortPrompt);
  await page.getByLabel('Accepted answer 1', { exact: true }).fill('The Space Anomaly');
  await page.getByRole('button', { name: 'Add an accepted answer' }).click();
  const second = page.getByLabel('Accepted answer 2', { exact: true });
  await second.fill('space anomaly!');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(second).toHaveAttribute('aria-invalid', 'true');
  await second.fill('Anomaly');
  const tryField = page.getByLabel('Try an answer');
  await tryField.fill('the space anomoly');
  await expect(page.locator('.answer-try-result')).toHaveText('Counts, as “The Space Anomaly”.');
  await tryField.fill('Gek');
  await expect(page.locator('.answer-try-result')).toHaveText('Does not count.');
  const preview = page.getByRole('region', { name: 'Preview' });
  await expect(preview).toContainText('Accepted answers: The Space Anomaly, Anomaly');
  await expectAccessible(page, 'Short answer form');
  for (const width of [300, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `Short answer form at ${width}px`);
  }
  await page.getByRole('button', { name: 'Save and submit' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question submitted for review.' })).toBeVisible();

  // Fill in the blank: a prompt without its blank is refused before sending; the preview shows the gap.
  await page.getByRole('button', { name: 'New question' }).click();
  await page.getByLabel('Category').selectOption({ label: 'Typed answers' });
  await page.getByRole('radio', { name: 'Fill in the blank' }).check();
  const promptField = page.getByLabel('Question', { exact: true });
  await expect(page.getByText('Mark the missing words with ___')).toBeVisible();
  await promptField.fill('Travellers journey toward the galactic centre.');
  await page.getByLabel('Accepted answer 1', { exact: true }).fill('Centre');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(promptField).toHaveAttribute('aria-invalid', 'true');
  await promptField.fill(blankPrompt);
  await expect(preview.locator('.blank-gap')).toBeVisible();
  await expect(preview).toContainText('The correct answer: Centre');
  await expectAccessible(page, 'Fill in the blank form');
  await page.getByRole('button', { name: 'Save and submit' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question submitted for review.' })).toBeVisible();

  // The review queue shows each type's accepted answers; the Moderator approves both.
  await page.goto('/?page=review');
  await expect(card(page, shortPrompt)).toContainText('Short answer');
  await expect(card(page, shortPrompt)).toContainText('Accepted answers: The Space Anomaly, Anomaly');
  await expect(card(page, blankShown)).toContainText('Fill in the blank');
  await expect(card(page, blankShown)).toContainText('The correct answer: Centre');
  for (const prompt of [shortPrompt, blankShown]) {
    await card(page, prompt).getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Question approved.' })).toBeVisible();
  }
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

/** Waits for question `number` of `total`, then answers it: the blank with `blank`, the text field with `text`. */
async function answerShown(page: Page, number: number, total: number, text: string, blank: string) {
  await expect(page.getByText(`Question ${number} of ${total}`)).toBeVisible();
  if (await blankBox(page).count()) {
    await expect(page.getByText('Fill in the blank', { exact: true })).toBeVisible();
    await blankBox(page).fill(blank);
    await blankBox(page).press('Enter');
    return 'blank';
  }
  await expect(page.getByText('Type your answer', { exact: true })).toBeVisible();
  await textBox(page).fill(text);
  await textBox(page).press('Enter');
  return 'text';
}

test('a visitor plays both, a typo still counting, at every width', async ({ page }) => {
  const watched = await watchPage(page);
  await page.goto('/?category=typed');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 2; number += 1) {
    await expect(page.getByText(`Question ${number} of 2`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Lock answer' })).toBeDisabled();
    for (const width of [300, 520, 760, 1180]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoHorizontalScroll(page, `question ${number} at ${width}px`);
    }
    await expectAccessible(page, `typed question ${number}`);
    const kind = await answerShown(page, number, 2, 'the space anomoly', 'center');
    await expect(page.locator('.feedback-correct')).toContainText('Correct!');
    await expect(page.locator('.feedback-correct')).toContainText(kind === 'blank' ? 'Counted as “Centre”.' : 'Counted as “The Space Anomaly”.');
    await expect(kind === 'blank' ? blankBox(page) : textBox(page)).toBeDisabled();
    await page.getByRole('button', { name: number === 2 ? 'View results' : 'Next question' }).click();
  }
  await expect(page.getByRole('img', { name: /2 of 2 correct/ })).toBeVisible();
  await page.getByText('Review your answers').click();
  const review = page.locator('.review-list');
  await expect(review).toContainText('the space anomoly');
  await expect(review).toContainText('center');
  await expect(review.locator('.blank-gap')).toHaveCount(1);
  expect(watched.consoleErrors).toEqual([]);
});

test('a wrong answer shows the accepted answers, and a member reports it as one that should have counted', async ({ page }) => {
  const watched = await watchPage(page);
  await signIn(page);
  await page.goto('/?category=typed');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 2; number += 1) {
    const kind = await answerShown(page, number, 2, 'The Atlas', 'edge');
    if (kind === 'blank') {
      await expect(page.locator('.feedback-wrong')).toContainText('The correct answer: Centre');
    } else {
      await expect(page.locator('.feedback-wrong')).toContainText('Accepted answers: The Space Anomaly, Anomaly');
      await page.getByRole('button', { name: /^Report a problem with/ }).click();
      const dialog = page.getByRole('dialog', { name: 'Report a problem' });
      await dialog.getByLabel('Reason').selectOption({ label: 'My answer should have counted' });
      await expect(dialog.locator('.question-note')).toContainText('The Atlas');
      await expectAccessible(page, 'report of a typed answer');
      await dialog.getByRole('button', { name: 'Send report' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('status').filter({ hasText: 'Thanks! A Moderator will look at your report.' })).toBeVisible();
    }
    await page.getByRole('button', { name: number === 2 ? 'View results' : 'Next question' }).click();
  }
  await expect(page.getByRole('img', { name: /0 of 2 correct/ })).toBeVisible();

  // The Moderator sees the answer with the report, and dismisses it.
  await page.goto('/?page=review');
  const report = page.locator('.reports-panel').getByRole('article').filter({ hasText: shortPrompt });
  await expect(report).toContainText('My answer should have counted');
  await expect(report).toContainText('The player’s answer');
  await expect(report).toContainText('The Atlas');
  await report.getByRole('button', { name: 'Dismiss' }).click();
  await page.getByRole('dialog', { name: 'Dismiss this report?' }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('.reports-panel').getByRole('status').filter({ hasText: 'Report dismissed.' })).toBeVisible();
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('both types fit 300 px at 2× text, with the feedback (UI-12, A11Y-6)', async ({ page }) => {
  await preferences(page, { fontScale: '2' });
  await page.setViewportSize({ width: 300, height: 800 });
  await page.goto('/?category=typed');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 2; number += 1) {
    await expect(page.getByText(`Question ${number} of 2`)).toBeVisible();
    await expectNoHorizontalScroll(page, `question ${number} at 300px, 2×`);
    await answerShown(page, number, 2, 'Atlas', 'edge');
    await expect(page.locator('.feedback')).toBeVisible();
    await expectNoHorizontalScroll(page, `feedback ${number} at 300px, 2×`);
    await page.getByRole('button', { name: number === 2 ? 'View results' : 'Next question' }).click();
  }
});

test('a ranked run takes a Short answer and a Fill in the blank answer', async ({ page }) => {
  const watched = await watchPage(page);
  const listed = await (await admin.get('/api/admin/ranked/categories')).json() as { id: string; ranked: boolean }[];
  rankedBefore = listed.map(({ id, ranked }) => ({ id, ranked }));
  // A run has at least 3 questions: a second Short answer question joins the category for it.
  const extra = await moderatorApi.post('/api/member/questions', {
    headers: write, data: { categoryId, prompt: 'Which race builds the Atlas Interfaces?', type: 'short_answer', acceptedAnswers: ['The Space Anomaly'] },
  });
  expect(extra.status(), await extra.text()).toBe(201);
  const { id } = (await extra.json()).question as { id: string };
  expect((await moderatorApi.post(`/api/member/questions/${id}/submit`, { headers: write, data: { version: 1 } })).status()).toBe(200);
  expect((await moderatorApi.post(`/api/member/questions/${id}/approve`, { headers: write, data: { version: 2 } })).status()).toBe(200);
  await settings({ 'ranked.enabled': true, 'ranked.questionsPerRun': 3, 'ranked.secondsPerQuestion': 60, 'ranked.cooldownDays': 0 });
  await rankedCategories(rankedBefore.map(({ id: entry }) => ({ id: entry, ranked: entry === categoryId })));
  try {
    await signIn(page);
    await page.goto('/?page=ranked');
    await page.getByRole('button', { name: 'Start ranked run' }).click();
    for (let number = 1; number <= 3; number += 1) {
      await expect(page.getByText(`Question ${number} of 3`)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Submit answer' })).toBeDisabled();
      if (number === 1) await expectAccessible(page, 'ranked typed question');
      await answerShown(page, number, 3, 'Space Anomaly', 'centre');
    }
    await expect(page.getByRole('heading', { level: 1, name: 'Your totals' })).toBeFocused();
    await expect(page.locator('.ranked-totals')).toContainText(/Correct\s*3 of 3/);
  } finally {
    await rankedCategories(rankedBefore);
    await settings({ 'ranked.enabled': null, 'ranked.questionsPerRun': null, 'ranked.secondsPerQuestion': null, 'ranked.cooldownDays': null });
  }
  expect(watched.consoleErrors).toEqual([]);
});
