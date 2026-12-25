import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, test } from '@playwright/test';
import { databaseFile } from './environment';
import { adminState, expectAccessible, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * Ranked seasons and the Hall of Fame (#111): the Admin plans, renames and
 * deletes seasons in the Settings tab, and is told about an overlap; the
 * board names the season running now, and below it the Hall of Fame keeps a
 * finished season's top places, an empty place where a member no longer
 * appears publicly. The running and the finished season are written straight
 * into the database: a season cannot be planned in the past, and the server
 * keeps a Hall of Fame up to a minute after the season ends.
 */

const password = 'Member-Password-1!';
const DAY = 86_400_000;
let admin: APIRequestContext;
const seeded: string[] = [];

async function settings(values: Record<string, unknown>) {
  const response = await admin.put('/api/admin/settings', { headers: { 'x-agt-request': '1' }, data: { values } });
  expect(response.status(), await response.text()).toBe(200);
}

async function member(username: string, displayName: string) {
  const response = await admin.post('/api/admin/members', { headers: { 'x-agt-request': '1' }, data: { username, displayName, role: 'Player', password } });
  if (response.status() === 400) {
    const listed = await (await admin.get(`/api/admin/members?q=${encodeURIComponent(username)}`)).json() as { items: { id: string; username: string }[] };
    return listed.items.find((entry) => entry.username === username)!.id;
  }
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).member.id as string;
}

async function database<T>(work: (sqlite: import('better-sqlite3').Database) => T) {
  const { default: Database } = await import('better-sqlite3');
  const sqlite = new Database(databaseFile());
  sqlite.pragma('busy_timeout = 5000');
  try {
    return sqlite.transaction(() => work(sqlite))();
  } finally {
    sqlite.close();
  }
}

test.beforeAll(async ({ playwright }) => {
  admin = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL, storageState: adminState });
  await settings({ 'ranked.enabled': true });
  const ace = await member('e2e.hall1', 'Hall Ace');
  const hidden = await member('e2e.hall2', 'Hall Hidden');
  const third = await member('e2e.hall3', 'Hall Third');
  const now = Date.now();
  await database((sqlite) => {
    const at = new Date(now).toISOString();
    const season = (name: string, startsAt: number, endsAt: number, finalized: boolean) => {
      const id = randomUUID();
      sqlite.prepare(`INSERT INTO ranked_seasons (id, name, starts_at, ends_at, finalized_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(id, name, new Date(startsAt).toISOString(), new Date(endsAt).toISOString(), finalized ? at : null, at, at);
      seeded.push(id);
      return id;
    };
    const winter = season('Winter Cup', now - 40 * DAY, now - 10 * DAY, true);
    season('Spring Cup', now - DAY, now + 7 * DAY, false);
    [ace, hidden, third].forEach((id, index) => sqlite.prepare(`INSERT INTO ranked_hall_of_fame (season_id, place, member_id, rating, runs, accuracy, created_at, updated_at)
      VALUES (?, ?, ?, ?, 5, 80, ?, ?)`).run(winter, index + 1, id, 900 - index * 100, at, at));
    sqlite.prepare('UPDATE members SET leaderboard_opt_in = ? WHERE id = ?').run(1, ace);
    sqlite.prepare('UPDATE members SET leaderboard_opt_in = ? WHERE id = ?').run(0, hidden);
    sqlite.prepare('UPDATE members SET leaderboard_opt_in = ? WHERE id = ?').run(1, third);
  });
});

test.afterAll(async () => {
  await database((sqlite) => {
    for (const id of seeded) sqlite.prepare('DELETE FROM ranked_seasons WHERE id = ?').run(id);
  });
  await settings({ 'ranked.enabled': null });
  await admin.dispose();
});

test('the Admin plans, renames and deletes a season, and is told about an overlap', async ({ browser }) => {
  const context = await browser.newContext({ storageState: adminState });
  const page = await context.newPage();
  const watched = await watchPage(page);
  await page.goto('/admin');
  const section = page.getByRole('region', { name: 'Ranked seasons' }).first();
  await expect(section.getByRole('row', { name: /Spring Cup/ })).toContainText('Running');
  await expect(section.getByRole('row', { name: /Winter Cup/ })).toContainText('Finished');

  await section.getByRole('button', { name: 'Add season' }).click();
  let dialog = page.getByRole('dialog', { name: 'Add a ranked season' });
  await dialog.getByLabel('Name').fill('Autumn Cup');
  await dialog.getByLabel('Starts').fill('2099-09-01T00:00');
  await dialog.getByLabel('Ends').fill('2099-12-01T00:00');
  await expect(dialog.getByText(/Times are in your browser's time zone/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Save season' }).click();
  await expect(page.getByText('The season Autumn Cup was saved.')).toBeVisible();
  await expect(section.getByRole('row', { name: /Autumn Cup/ })).toContainText('Upcoming');

  // Another season that shares time with it is refused, with the reason on the field.
  await section.getByRole('button', { name: 'Add season' }).click();
  dialog = page.getByRole('dialog', { name: 'Add a ranked season' });
  await dialog.getByLabel('Name').fill('Clash');
  await dialog.getByLabel('Starts').fill('2099-11-01T00:00');
  await dialog.getByLabel('Ends').fill('2100-01-01T00:00');
  await dialog.getByRole('button', { name: 'Save season' }).click();
  await expect(dialog.getByText('Start overlaps the season Autumn Cup.')).toBeVisible();
  await expectAccessible(page, 'season dialog with an overlap');
  await dialog.getByRole('button', { name: 'Close' }).click();

  // A running season keeps its start: the field is read-only.
  await section.getByRole('button', { name: 'Edit Spring Cup' }).click();
  dialog = page.getByRole('dialog', { name: 'Edit Spring Cup' });
  await expect(dialog.getByText('This season is running')).toBeVisible();
  await expect(dialog.getByLabel('Starts')).toHaveAttribute('readonly', '');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(section.getByRole('button', { name: 'Delete Spring Cup' })).toHaveCount(0);

  await section.getByRole('button', { name: 'Edit Autumn Cup' }).click();
  dialog = page.getByRole('dialog', { name: 'Edit Autumn Cup' });
  await dialog.getByLabel('Name').fill('Harvest Cup');
  await dialog.getByRole('button', { name: 'Save season' }).click();
  await expect(page.getByText('The season Harvest Cup was saved.')).toBeVisible();
  await section.getByRole('button', { name: 'Delete Harvest Cup' }).click();
  await page.getByRole('alertdialog', { name: 'Delete Harvest Cup' }).getByRole('button', { name: 'Delete season' }).click();
  await expect(page.getByText('The season Harvest Cup was deleted.')).toBeVisible();
  await expect(section.getByRole('row', { name: /Harvest Cup/ })).toHaveCount(0);
  await expectAccessible(page, 'settings tab with seasons');
  // Only the refused overlap's 400, which the browser logs.
  expect(watched.consoleErrors).toEqual([expect.stringContaining('status of 400')]);
  await context.close();
});

test('the board names the running season, with the Hall of Fame below it', async ({ page }) => {
  await page.goto('/?page=board');
  await expect(page.getByText(/^Season Spring Cup, until /)).toBeVisible();
  const hall = page.getByRole('region', { name: 'Hall of Fame' });
  const winter = hall.getByRole('article', { name: 'Winter Cup' });
  const places = winter.getByRole('listitem');
  // A member who no longer appears publicly leaves their place empty: 1, then 3.
  await expect(places).toHaveCount(2);
  await expect(places.nth(0)).toContainText('Hall Ace');
  await expect(places.nth(0)).toHaveAttribute('value', '1');
  await expect(places.nth(1)).toContainText('Hall Third');
  await expect(places.nth(1)).toHaveAttribute('value', '3');
  await expect(hall).not.toContainText('Hall Hidden');
  await expectAccessible(page, 'ranked board with a season and the Hall of Fame');
});

test('the board and the Hall of Fame fit 300 px at 2× text (UI-12, A11Y-6)', async ({ page }) => {
  await preferences(page, { fontScale: 2 });
  await page.setViewportSize({ width: 300, height: 800 });
  await page.goto('/?page=board');
  await expect(page.getByRole('heading', { name: 'Hall of Fame' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'ranked board at 300px and 2× text');
});
