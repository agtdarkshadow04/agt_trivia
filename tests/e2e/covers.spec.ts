import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * Category cover images (#107): a Moderator sets a cover with its alt text,
 * sees an SVG named .png refused by the server, changes the alt text alone,
 * and removes the cover; players see the cover on the category's card. The
 * test deletes its category.
 */

const password = 'Member-Password-1!';
// A 1×1 PNG and a 1×1 GIF.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const write = { 'x-agt-request': '1' };
let moderatorApi: APIRequestContext;
let categoryId = '';

test.beforeAll(async ({ playwright }) => {
  const baseURL = test.info().project.use.baseURL;
  const admin = await playwright.request.newContext({ baseURL, storageState: adminState });
  const created = await admin.post('/api/admin/members', {
    headers: write,
    data: { username: 'e2e.illustrator', displayName: 'Traveller Illustrator', role: 'Moderator', password },
  });
  if (created.status() === 400) expect((await created.json()).fields[0].code).toBe('duplicate');
  else expect(created.status(), await created.text()).toBe(201);
  await admin.dispose();
  moderatorApi = await playwright.request.newContext({ baseURL });
  expect((await moderatorApi.post('/api/member/login', { headers: write, data: { username: 'e2e.illustrator', password } })).status()).toBe(200);
  const category = await moderatorApi.post('/api/member/categories', {
    headers: write,
    data: { shortName: 'nebulae', name: 'Nebulae', description: 'Clouds of gas and dust.', priority: 95 },
  });
  if (category.status() === 400) {
    const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; shortName: string }[];
    categoryId = list.find((entry) => entry.shortName === 'nebulae')!.id;
  } else {
    expect(category.status(), await category.text()).toBe(201);
    categoryId = (await category.json()).category.id;
  }
});

test.afterAll(async () => {
  const list = await (await moderatorApi.get('/api/member/categories')).json() as { id: string; version: number }[];
  const category = list.find((entry) => entry.id === categoryId);
  if (category) expect((await moderatorApi.delete(`/api/member/categories/${categoryId}?version=${category.version}`, { headers: write })).status()).toBe(204);
  await moderatorApi.dispose();
});

async function signIn(page: Page) {
  await page.goto('/?page=login');
  await page.getByLabel('Username').fill('e2e.illustrator');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
}

const card = (page: Page) => page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Nebulae', exact: true }) });

test('a Moderator sets, checks, changes and removes a cover that players see', async ({ page, browser }) => {
  const watched = await watchPage(page);
  await signIn(page);
  await page.goto('/?page=categories');
  await card(page).getByRole('button', { name: 'Cover image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cover image of Nebulae' });
  await expect(dialog.getByText('No cover image yet.')).toBeVisible();

  // FE-6: the browser's checks first: an image and its alt text are required.
  await dialog.getByRole('button', { name: 'Save cover' }).click();
  await expect(dialog.getByLabel('Image')).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByLabel('Alt text')).toHaveAttribute('aria-invalid', 'true');

  // An SVG named .png passes the browser's type check; the server reads its contents and refuses it.
  await dialog.getByLabel('Image').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
  await dialog.getByLabel('Alt text').fill('A glowing cloud of gas');
  await dialog.getByRole('button', { name: 'Save cover' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Only PNG, JPEG, WebP and GIF images can be uploaded. SVG and other files are refused.');

  await dialog.getByLabel('Image').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: png });
  await expectAccessible(page, 'cover dialog');
  await dialog.getByRole('button', { name: 'Save cover' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Cover image saved.' })).toBeVisible();
  await expect(card(page).getByRole('img', { name: 'A glowing cloud of gas' })).toBeVisible();

  // Players see it on the category's card, with its alt text.
  const visitor = await browser.newPage();
  await visitor.goto('/?page=play');
  // Inside the card's button: its alt text is part of the button's name.
  const cover = visitor.locator('.choice-card-cover[alt="A glowing cloud of gas"]');
  await expect(cover).toBeVisible();
  expect(await cover.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(1);
  for (const width of [300, 1180]) {
    await visitor.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(visitor, `categories with a cover at ${width}px`);
  }
  await visitor.close();

  // The alt text alone, then a new image.
  await card(page).getByRole('button', { name: 'Cover image' }).click();
  // The current cover, served by the app (the CSP allows no blob: previews).
  await expect(dialog.getByRole('img', { name: 'A glowing cloud of gas' })).toBeVisible();
  await expect(dialog.getByLabel('Image')).not.toHaveAttribute('required');
  await dialog.getByLabel('Alt text').fill('The Crab Nebula');
  await dialog.getByRole('button', { name: 'Save cover' }).click();
  await expect(card(page).getByRole('img', { name: 'The Crab Nebula' })).toBeVisible();
  await card(page).getByRole('button', { name: 'Cover image' }).click();
  await dialog.getByLabel('Image').setInputFiles({ name: 'cover.gif', mimeType: 'image/gif', buffer: gif });
  await dialog.getByRole('button', { name: 'Save cover' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Cover image saved.' })).toBeVisible();

  // Removing it asks first.
  await card(page).getByRole('button', { name: 'Cover image' }).click();
  await dialog.getByRole('button', { name: 'Remove cover' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Remove the cover image of Nebulae?' });
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await confirm.getByRole('button', { name: 'Remove cover' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Cover image removed.' })).toBeVisible();
  await expect(card(page).getByRole('img')).toHaveCount(0);

  // The refused SVG's 415 was the point; nothing else may fail.
  expect(watched.consoleErrors.filter((message) => !/status of 415/.test(message))).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('the cover dialog fits 300 px at 2× text (UI-12, A11Y-6)', async ({ page }) => {
  await signIn(page);
  await preferences(page, { fontScale: '2' });
  await page.setViewportSize({ width: 300, height: 800 });
  await page.goto('/?page=categories');
  await card(page).getByRole('button', { name: 'Cover image' }).click();
  await expect(page.getByRole('dialog', { name: 'Cover image of Nebulae' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'cover dialog at 300px, 2×');
});
