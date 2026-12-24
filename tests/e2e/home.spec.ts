import { expect, type Page, test } from '@playwright/test';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * The home page (#109): the featured category, the archive's numbers and the
 * latest approved questions at `/`, the category list at `?page=play`, and a
 * Moderator featuring a category. The test stops featuring it at the end, so
 * the home page goes back to the daily rotation for the other specs.
 */

const password = 'Member-Password-1!';
const homeHeading = 'Test your knowledge of the galaxy';

test.beforeAll(async ({ playwright }) => {
  const admin = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL, storageState: adminState });
  const response = await admin.post('/api/admin/members', {
    headers: { 'x-agt-request': '1' },
    data: { username: 'e2e.herald', displayName: 'Traveller e2e.herald', role: 'Moderator', password },
  });
  if (response.status() === 400) expect((await response.json()).fields[0].code).toBe('duplicate');
  else expect(response.status(), await response.text()).toBe(201);
  await admin.dispose();
});

/** The layout shifts since the page started loading (CLS without the session windows: their plain sum). */
async function layoutShift(page: Page) {
  return page.evaluate(() => new Promise<number>((resolve) => {
    let total = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
        if (!entry.hadRecentInput) total += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
    setTimeout(() => resolve(total), 500);
  }));
}

test('a visitor gets the home page at /, plays its featured category, and finds every category at ?page=play', async ({ page }) => {
  const watched = await watchPage(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: homeHeading })).toBeVisible();
  const featured = page.getByRole('region', { name: "Today's category" });
  await expect(featured).toBeVisible();
  const archive = page.getByRole('region', { name: 'The archive' });
  await expect(archive.getByRole('definition').first()).toHaveText(/^\d+$/);
  const recent = page.getByRole('region', { name: 'Recently approved questions' });
  await expect(recent.getByRole('listitem').first()).toBeVisible();
  // No answers on the home page.
  await expect(page.getByText('(right)')).toHaveCount(0);
  expect(await layoutShift(page)).toBeLessThan(0.1);
  await expectAccessible(page, 'home page');

  // The featured category opens its length choice.
  const play = featured.getByRole('button', { name: /^Play / });
  const name = (await play.textContent())!.replace(/^Play /, '').trim();
  await play.click();
  await expect(page.getByRole('heading', { name: 'Choose quiz length' })).toBeVisible();
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\?category=[a-z0-9-]+$/);

  // "Back to categories" goes to the list, the brand back home.
  await page.getByRole('button', { name: 'Categories' }).click();
  await expect(page).toHaveURL(/\?page=play$/);
  await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeFocused();
  await page.locator('a.brand').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: homeHeading })).toBeFocused();
  await page.getByRole('button', { name: 'Browse every category' }).click();
  await expect(page).toHaveURL(/\?page=play$/);
  await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: homeHeading })).toBeVisible();

  // A recent question's category opens that category.
  const link = recent.getByRole('listitem').first().getByRole('button');
  await link.click();
  await expect(page.getByRole('heading', { name: 'Choose quiz length' })).toBeVisible();
  expect(watched.consoleErrors).toEqual([]);
});

test('a Moderator features a category on the home page, and stops featuring it', async ({ page, browser }) => {
  await page.goto('/?page=login');
  await page.getByLabel('Username').fill('e2e.herald');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: homeHeading })).toBeVisible();
  await page.goto('/?page=categories');
  const space = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Space', exact: true }) });
  await space.getByRole('button', { name: 'Feature on the home page' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Space is featured on the home page.' })).toBeVisible();
  await expect(space.getByText('Featured on the home page')).toBeVisible();
  await expectAccessible(page, 'categories with a featured one');

  const visitor = await browser.newPage();
  await visitor.goto('/');
  const featured = visitor.getByRole('region', { name: 'Featured category' });
  await expect(featured.getByRole('button', { name: 'Play Space' })).toBeVisible();
  await visitor.close();

  // An empty category can be chosen: the Moderator is told it appears once it has questions.
  const empty = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Empty', exact: true }) });
  await empty.getByRole('button', { name: 'Feature on the home page' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'It appears there once it has approved questions.' })).toBeVisible();
  await expect(space.getByText('Featured on the home page')).toHaveCount(0);
  await page.goto('/');
  await expect(page.getByRole('region', { name: "Today's category" })).toBeVisible();

  await page.goto('/?page=categories');
  await empty.getByRole('button', { name: 'Stop featuring' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The home page features a different category each day again.' })).toBeVisible();
  await expect(page.getByText('Featured on the home page')).toHaveCount(0);
});

test('a home page shown again in an open tab follows what changed since the tab loaded', async ({ page, playwright }) => {
  const admin = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL, storageState: adminState });
  const ranked = (enabled: boolean | null) => admin.put('/api/admin/settings', { headers: { 'x-agt-request': '1' }, data: { values: { 'ranked.enabled': enabled } } });
  try {
    await page.goto('/?page=play');
    await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeVisible();
    // Ranked mode is turned on after the tab loaded: the home page shows the board, and its button gets there.
    expect((await ranked(true)).status()).toBe(200);
    await page.locator('a.brand').click();
    const board = page.getByRole('region', { name: 'Top of the ranked board' });
    await board.getByRole('button', { name: 'Ranked board' }).click();
    await expect(page).toHaveURL(/\?page=board$/);
  } finally {
    expect((await ranked(null)).status()).toBe(200);
    await admin.dispose();
  }
});

test('the home page fits every width, and 300 px at 2× text (UI-12, A11Y-6)', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Recently approved questions' })).toBeVisible();
  for (const width of [300, 520, 760, 1180]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `home page at ${width}px`);
  }
  await preferences(page, { fontScale: 2 });
  await page.setViewportSize({ width: 300, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Recently approved questions' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'home page at 300px and 2× text');
  await expectAccessible(page, 'home page at 2× text');
});
