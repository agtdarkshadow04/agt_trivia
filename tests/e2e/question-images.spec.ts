import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * Images in questions (#108): an Editor gives their draft an image with its
 * alt text (an SVG named .png refused by the server), sees it on the card and
 * in the form's preview, while visitors cannot load it (SEC-9); a Moderator
 * approves it, and a visitor sees it under the question and in the answer
 * review. The test deletes its question and category.
 */

const password = 'Member-Password-1!';
const prompt = 'Which ship class is shown here?';
const alt = 'A boxy ship with large cargo pods, seen from the side';
// A 1×1 PNG and a 1×1 GIF.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const write = { 'x-agt-request': '1' };
let moderatorApi: APIRequestContext;
let categoryId = '';

test.beforeAll(async ({ playwright }) => {
  const baseURL = test.info().project.use.baseURL;
  const admin = await playwright.request.newContext({ baseURL, storageState: adminState });
  for (const [username, displayName, role] of [['e2e.pictured', 'Traveller Pictured', 'Editor'], ['e2e.picturemod', 'Traveller Picture Moderator', 'Moderator']]) {
    const created = await admin.post('/api/admin/members', { headers: write, data: { username, displayName, role, password } });
    if (created.status() === 400) expect((await created.json()).fields[0].code).toBe('duplicate');
    else expect(created.status(), await created.text()).toBe(201);
  }
  await admin.dispose();
  moderatorApi = await playwright.request.newContext({ baseURL });
  expect((await moderatorApi.post('/api/member/login', { headers: write, data: { username: 'e2e.picturemod', password } })).status()).toBe(200);
  const category = await moderatorApi.post('/api/member/categories', {
    headers: write,
    data: { shortName: 'pictured', name: 'Pictured ships', description: 'Questions with an image.', priority: 93 },
  });
  if (category.status() === 400) {
    const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; shortName: string }[];
    categoryId = list.find((entry) => entry.shortName === 'pictured')!.id;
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
});

async function signIn(page: Page, username: string) {
  await page.goto('/?page=login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
}

const card = (page: Page) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: prompt, exact: true }) });

/** An image the browser loaded: complete, with its 1 px width. */
async function expectLoaded(image: ReturnType<Page['locator']>) {
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth)).toBe(1);
}

test('an Editor adds an image only they and Moderators see until a Moderator approves it', async ({ page, browser }) => {
  const watched = await watchPage(page);
  await signIn(page, 'e2e.pictured');
  await page.goto('/?page=questions');
  await page.getByRole('button', { name: 'New question' }).click();
  // The form says how to add an image: once the question is saved.
  await expect(page.getByText('To add an image, save the question, then choose Image on its card.')).toBeVisible();
  await page.getByLabel('Category').selectOption({ label: 'Pictured ships' });
  await page.getByLabel('Question', { exact: true }).fill(prompt);
  await page.getByLabel('Answer A', { exact: true }).fill('Hauler');
  await page.getByLabel('Answer B', { exact: true }).fill('Fighter');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question saved as a draft.' })).toBeVisible();

  await card(page).getByRole('button', { name: 'Image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Image of this question' });
  await expect(dialog.getByText('No image yet.')).toBeVisible();
  await expect(dialog.getByText('without giving the answer away', { exact: false })).toBeVisible();
  // FE-6: the browser's checks first.
  await dialog.getByRole('button', { name: 'Save image' }).click();
  await expect(dialog.getByLabel('Image')).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByLabel('Alt text')).toHaveAttribute('aria-invalid', 'true');
  // An SVG named .png passes the browser's type check; the server reads its contents and refuses it.
  await dialog.getByLabel('Image').setInputFiles({ name: 'ship.png', mimeType: 'image/png', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
  await dialog.getByLabel('Alt text').fill(alt);
  await dialog.getByRole('button', { name: 'Save image' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Only PNG, JPEG, WebP and GIF images can be uploaded. SVG and other files are refused.');
  await dialog.getByLabel('Image').setInputFiles({ name: 'ship.png', mimeType: 'image/png', buffer: png });
  await expectAccessible(page, 'question image dialog');
  await dialog.getByRole('button', { name: 'Save image' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Image saved.' })).toBeVisible();

  // The author sees it on the card and in the form's preview, through the member route.
  const onCard = card(page).getByRole('img', { name: alt });
  await expectLoaded(onCard);
  const src = await onCard.getAttribute('src');
  expect(src).toMatch(/^\/api\/member\/images\//);

  // A file chosen before a cancelled removal is forgotten with the form: saving afterwards changes the alt text only.
  await card(page).getByRole('button', { name: 'Image' }).click();
  await dialog.getByLabel('Image').setInputFiles({ name: 'other.gif', mimeType: 'image/gif', buffer: gif });
  await dialog.getByRole('button', { name: 'Remove image' }).click();
  await page.getByRole('alertdialog', { name: 'Remove the image of this question?' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog.getByLabel('Image')).toHaveValue('');
  await dialog.getByLabel('Alt text').fill(`${alt} `);
  await dialog.getByRole('button', { name: 'Save image' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Image saved.' })).toBeVisible();
  expect(await card(page).getByRole('img', { name: alt }).getAttribute('src')).toBe(src);
  await card(page).getByRole('button', { name: 'Edit' }).click();
  await expectLoaded(page.getByRole('region', { name: 'Preview' }).getByRole('img', { name: alt }));
  await page.getByRole('button', { name: 'Back to the list' }).click();
  await card(page).getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Question submitted for review.' })).toBeVisible();

  // SEC-9: not public while it is not approved.
  const imageId = src!.split('/').pop()!;
  const visitor = await browser.newPage();
  expect((await visitor.request.get(`/api/images/${imageId}`)).status()).toBe(404);
  expect((await visitor.request.get(`/api/member/images/${imageId}`)).status()).toBe(401);

  // A Moderator sees it in the review queue and approves it.
  const moderator = await browser.newPage();
  await signIn(moderator, 'e2e.picturemod');
  await moderator.goto('/?page=review');
  await expectLoaded(card(moderator).getByRole('img', { name: alt }));
  await card(moderator).getByRole('button', { name: 'Approve' }).click();
  await expect(moderator.getByRole('status').filter({ hasText: 'Question approved.' })).toBeVisible();
  await moderator.close();
  expect((await visitor.request.get(`/api/images/${imageId}`)).status()).toBe(200);
  await visitor.close();

  expect(watched.consoleErrors.filter((message) => !/status of 415/.test(message))).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('a visitor sees the image under the question and in the answer review, and answers only once it has loaded', async ({ page }) => {
  const watched = await watchPage(page);
  // The image arrives only when the test lets it: until then the question takes no answer.
  let release = () => {};
  const arrived = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/images/**', async (route) => { await arrived; await route.continue(); });
  await page.goto('/?category=pictured');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  await expect(page.getByRole('heading', { name: prompt })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Loading the image…' })).toBeVisible();
  await expect(page.getByRole('radio').first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Lock answer' })).toBeDisabled();
  await page.keyboard.press('a');
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  release();
  const image = page.locator('.quiz-panel .question-image img');
  await expectLoaded(image);
  await expect(page.getByText('Loading the image…')).toHaveCount(0);
  await expect(page.getByRole('radio').first()).toBeEnabled();
  await expect(image).toHaveAttribute('alt', alt);
  // Played now, so not lazy; the review's images are.
  await expect(image).toHaveAttribute('loading', 'eager');
  expect(await image.getAttribute('src')).toMatch(/^\/api\/images\//);
  await expectAccessible(page, 'question with an image');
  for (const width of [300, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `question with an image at ${width}px`);
  }
  await page.keyboard.press('a');
  await page.keyboard.press('Enter');
  await expect(page.locator('.feedback')).toBeVisible();
  await page.getByRole('button', { name: 'View results' }).click();
  await page.getByText('Review your answers').click();
  const reviewed = page.locator('.review-item').getByRole('img', { name: alt });
  await expectLoaded(reviewed);
  await expect(reviewed).toHaveAttribute('loading', 'lazy');
  expect(watched.consoleErrors).toEqual([]);
});

test('each question gets its own image element, so the previous picture never shows under the next question', async ({ page }) => {
  // A second approved question with its own image, written through the API.
  const created = await moderatorApi.post('/api/member/questions', {
    headers: write,
    data: { categoryId, prompt: 'Which ship class is shown in this second picture?', choices: [{ text: 'Explorer', isCorrect: true }, { text: 'Hauler', isCorrect: false }] },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id } = (await created.json()).question as { id: string };
  const withImage = await moderatorApi.put(`/api/member/questions/${id}/image`, {
    headers: write,
    multipart: { version: '1', alt: 'A slender ship with long scanner arrays', image: { name: 'second.gif', mimeType: 'image/gif', buffer: gif } },
  });
  expect(withImage.status(), await withImage.text()).toBe(200);
  for (const verb of ['submit', 'approve']) {
    const version = (await (await moderatorApi.get(`/api/member/questions/${id}`)).json()).version as number;
    expect((await moderatorApi.post(`/api/member/questions/${id}/${verb}`, { headers: write, data: { version } })).status()).toBe(200);
  }

  await page.goto('/?category=pictured');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  await expect(page.getByText('Question 1 of 2')).toBeVisible();
  await expectLoaded(page.locator('.quiz-panel .question-image img'));
  await expect(page.getByRole('radio').first()).toBeEnabled();
  const first = await page.locator('.quiz-panel .question-image img').elementHandle();
  const firstSrc = await first!.getAttribute('src');
  await page.keyboard.press('a');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Next question' }).click();
  await expect(page.getByText('Question 2 of 2')).toBeVisible();
  const second = page.locator('.quiz-panel .question-image img');
  await expectLoaded(second);
  expect(await second.getAttribute('src')).not.toBe(firstSrc);
  // A new element, not the old one with a changed src.
  expect(await first!.evaluate((element) => element.isConnected)).toBe(false);
});

test('the image and its dialog fit 300 px at 2× text (UI-12, A11Y-6)', async ({ page }) => {
  await preferences(page, { fontScale: '2' });
  await page.setViewportSize({ width: 300, height: 800 });
  await page.goto('/?category=pictured');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  await expect(page.locator('.question-image img')).toBeVisible();
  await expectNoHorizontalScroll(page, 'question with an image at 300px, 2×');
  await signIn(page, 'e2e.picturemod');
  await page.goto('/?page=questions');
  await page.getByLabel('Show', { exact: true }).selectOption({ label: "Every member's questions" });
  await expect(card(page)).toBeVisible();
  await card(page).getByRole('button', { name: 'Image' }).click();
  await expect(page.getByRole('dialog', { name: 'Image of this question' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'question image dialog at 300px, 2×');
});
