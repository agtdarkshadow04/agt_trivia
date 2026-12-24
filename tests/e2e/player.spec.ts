import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, expectDialogBehaviour, expectNoHorizontalScroll, preferences, watchPage } from './fixtures';

/**
 * The player UI (#16) on the quiz `setup.spec.ts` seeds: Space (12
 * questions), Biology (3, the last one multi-answer) and Empty (none
 * approved). Correct answers start with "Right" or "Also right".
 */

const widths = [300, 520, 640, 760, 1180];

/** Answers the current question right (or wrong) by choosing answers by their text, then locks it. */
async function answer(page: Page, right: boolean) {
  await expect(page.getByRole('button', { name: 'Lock answer' })).toBeVisible();
  const multi = await page.getByText('Select every correct answer').isVisible();
  const role = multi ? 'checkbox' : 'radio';
  const pattern = right ? /^[A-D]?\s*(Also right|Right)/ : /^[A-D]?\s*Wrong/;
  const options = page.getByRole(role, { name: pattern });
  if (right) for (const option of await options.all()) await option.check();
  else await options.first().check();
  await page.getByRole('button', { name: 'Lock answer' }).click();
}

test('lists the categories in order, with the empty one disabled', async ({ page }) => {
  const watched = await watchPage(page);
  await page.goto('/?page=play');
  await expect(page).toHaveTitle('AGT Galactic Trivia');
  await expect(page.getByRole('heading', { level: 1, name: 'Choose a category' })).toBeVisible();
  const cards = page.getByRole('listitem').getByRole('button');
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText('space · Questions: 12');
  await expect(cards.nth(0)).toContainText('Planets, stars and the void between them.');
  await expect(cards.nth(1)).toContainText('Biology');
  await expect(cards.nth(2)).toContainText('No questions yet');
  await expect(cards.nth(2)).toBeDisabled();
  await expect(page.getByText('Questions in all: 15')).toBeVisible();
  // UI-7: the support link and the settings button.
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Support' })).toHaveAttribute('href', 'https://support.example.org/trivia');
  await expectAccessible(page, 'category list');
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('filters the category list as the player types (#74)', async ({ page }) => {
  const watched = await watchPage(page);
  await page.goto('/?page=play');
  const filter = page.getByRole('searchbox', { name: 'Find a category' });
  const cards = page.getByRole('listitem').getByRole('button');
  await expect(cards).toHaveCount(3);
  await expect(page.getByText(/^Showing /)).toHaveCount(0);

  // The short name, ignoring case; the card keeps its number in the full list.
  await filter.fill('BIO');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Biology');
  await expect(cards.first().locator('.choice-card-index')).toHaveText('02');
  await expect(page.getByRole('status').filter({ hasText: 'Showing 1 of 3 categories' })).toBeVisible();
  // The description; from the field, Tab reaches the first card.
  await filter.fill('the void');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Space');
  await filter.focus();
  await page.keyboard.press('Tab');
  await expect(cards.first()).toBeFocused();
  await expectAccessible(page, 'filtered categories');

  // No match: a message and Clear, which empties the field and gives it the focus.
  await filter.fill('unicorn');
  await expect(cards).toHaveCount(0);
  await expect(page.getByText('No category matches “unicorn”.')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Showing 0 of 3 categories' })).toBeVisible();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `no matching category at ${width}px`);
  }
  await page.setViewportSize({ width: 1180, height: 800 });
  await expectAccessible(page, 'no matching category');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(filter).toHaveValue('');
  await expect(filter).toBeFocused();
  await expect(cards).toHaveCount(3);

  // The filter is not in the address, and returning from a category starts again without it.
  await filter.fill('bio');
  await cards.first().click();
  await expect(page).toHaveURL(/\?category=bio$/);
  await page.getByRole('button', { name: 'Categories' }).click();
  await expect(filter).toHaveValue('');
  await expect(cards).toHaveCount(3);
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('plays a quiz with single- and multi-answer questions, then replays and chooses another', async ({ page }) => {
  const watched = await watchPage(page);
  await page.goto('/?page=play');
  await page.getByRole('button', { name: /Biology/ }).click();
  await expect(page).toHaveURL(/\?category=bio$/);
  await expect(page.getByRole('heading', { name: 'Choose quiz length' })).toBeFocused();
  await expect(page.getByText('Questions available: 3')).toBeVisible();
  // #43: with 3 questions a short or long quiz would be the full one, so only the full quiz is offered.
  await expect(page.getByRole('button', { name: /(Short|Long) quiz/ })).toHaveCount(0);
  await expectAccessible(page, 'length choice');
  await page.getByRole('button', { name: /Full quiz/ }).click();

  // The quiz order is random: the multi-answer question is answered right, and of the two single-answer
  // ones the first right and the second wrong, whatever their positions, so the score is always 2 of 3.
  let singleAnsweredRight = false;
  for (let number = 1; number <= 3; number += 1) {
    await expect(page.getByText(`Question ${number} of 3`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Lock answer' })).toBeDisabled();
    const multi = await page.getByText('Select every correct answer').isVisible();
    const right = multi || !singleAnsweredRight;
    if (!multi && right) singleAnsweredRight = true;
    if (number === 1) await expectAccessible(page, 'question');
    await answer(page, right);
    const feedback = page.getByRole('status').filter({ hasText: right ? 'Correct!' : 'Not quite' });
    await expect(feedback).toBeVisible();
    if (!right) await expect(feedback).toContainText(/The correct answer: Right/);
    // A11Y-1: a locked answer's state is words, not only colour.
    await expect(page.getByText(right ? 'Your answer: correct' : 'Your answer: incorrect').first()).toBeVisible();
    if (multi) await expect(page.getByText('Submitted by Traveller Ada')).toBeVisible();
    await expectAccessible(page, `feedback ${number}`);
    await page.getByRole('button', { name: number === 3 ? 'View results' : 'Next question' }).click();
  }

  const results = page.getByRole('heading', { level: 1 });
  await expect(results).toBeFocused();
  const ring = page.getByRole('img', { name: /of 3 correct/ });
  await expect(ring).toBeVisible();
  const score = Number((await ring.getAttribute('aria-label'))!.match(/^(\d)/)![1]);
  expect(score).toBe(2);
  await expect(results).toHaveText('Seasoned Traveller');
  await expect(page.getByText('You completed Biology with a score of 67%.')).toBeVisible();
  await expectAccessible(page, 'results');

  // #44: the review lists every question with the player's answer; it is closed until opened.
  const review = page.locator('details.answer-review');
  const items = review.getByRole('listitem');
  await expect(items.first()).toBeHidden();
  await review.getByText('Review your answers').click();
  await expect(items).toHaveCount(3);
  const right = items.filter({ hasText: 'Your answer: correct' });
  await expect(right).toHaveCount(2);
  await expect(right.filter({ hasText: /The correct answers?:/ })).toHaveCount(0);
  const wrong = items.filter({ hasText: 'Your answer: incorrect' });
  await expect(wrong).toHaveCount(1);
  await expect(wrong).toContainText(/You chose: Wrong/);
  await expect(wrong).toContainText(/The correct answer: Right/);
  await expectAccessible(page, 'answer review');

  await page.getByRole('button', { name: 'Replay category' }).click();
  await expect(page.getByText('Question 1 of 3')).toBeVisible();
  await expect(page.getByText('Score: 0')).toBeVisible();
  await page.getByRole('button', { name: 'Categories' }).click();
  await expect(page).toHaveURL(/\?page=play$/);
  await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeFocused();
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('plays with the keyboard alone (A11Y-5)', async ({ page }) => {
  await page.goto('/?category=bio');
  await page.getByRole('heading', { name: 'Choose quiz length' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /Full quiz/ })).toBeFocused();
  await page.keyboard.press('Enter');
  for (let number = 1; number <= 3; number += 1) {
    await expect(page.getByText(`Question ${number} of 3`)).toBeVisible();
    await expect(page.locator('h1')).toBeFocused();
    // Tab reaches the first answer; Space chooses it (a radio button or a checkbox).
    await page.keyboard.press('Tab');
    await expect(page.locator('.answer input').first()).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.locator('.answer input').first()).toBeChecked();
    // Enter submits the form and locks the answer; focus moves on to the next step, and Enter takes it.
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: number === 3 ? 'View results' : 'Next question' })).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await expect(page.getByRole('img', { name: /of 3 correct/ })).toBeVisible();
});

test('chooses answers with the letter and number keys (#68)', async ({ page }) => {
  await page.goto('/?category=bio');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 3; number += 1) {
    await expect(page.getByText(`Question ${number} of 3`)).toBeVisible();
    const inputs = page.locator('.answer input');
    const count = await inputs.count();
    await expect(page.getByText(`Press A–${String.fromCharCode(64 + count)} or 1–${count} to choose`)).toBeVisible();
    await expect(inputs.first()).toHaveAttribute('aria-keyshortcuts', 'A 1');
    const texts = await page.locator('.answer .answer-text').allTextContents();
    const right = texts.flatMap((text, index) => (/^(Also right|Right)/.test(text) ? [index] : []));
    const multi = right.length > 1;
    if (multi) {
      // Toggling: a wrong answer on and off again, then every right one, by letter and by number.
      const wrong = texts.findIndex((text) => text.startsWith('Wrong'));
      await page.keyboard.press(String.fromCharCode(97 + wrong));
      await expect(inputs.nth(wrong)).toBeChecked();
      await expect(inputs.nth(wrong)).toBeFocused();
      await page.keyboard.press(String(wrong + 1));
      await expect(inputs.nth(wrong)).not.toBeChecked();
      await page.keyboard.press(String.fromCharCode(65 + right[0]));
      await page.keyboard.press(String(right[1] + 1));
    } else {
      // A key past the last answer, or with Ctrl, picks nothing.
      await page.keyboard.press('F');
      await page.keyboard.press(`Control+${String.fromCharCode(97 + right[0])}`);
      await expect(page.locator('.answer input:checked')).toHaveCount(0);
      await page.keyboard.press(number === 1 ? String.fromCharCode(97 + right[0]) : String(right[0] + 1));
    }
    for (const index of right) await expect(inputs.nth(index)).toBeChecked();
    await expect(inputs.nth(right.at(-1)!)).toBeFocused();
    // Enter still locks the answer, then moves on; the keys do nothing once it is locked.
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Correct!' })).toBeVisible();
    await expect(page.locator('.shortcut-hint')).toHaveCount(0);
    await page.keyboard.press('A');
    await expect(page.locator('.answer input:checked')).toHaveCount(right.length);
    await page.keyboard.press('Enter');
  }
  await expect(page.getByRole('img', { name: /^3 of 3 correct/ })).toBeVisible();
});

test('asks before leaving a quiz in progress, and only then (#67)', async ({ page }) => {
  const watched = await watchPage(page);
  const leave = page.getByRole('alertdialog', { name: 'Leave this quiz?' });
  const startBiology = async () => {
    await page.getByRole('button', { name: /Full quiz/ }).click();
    await expect(page.getByText('Question 1 of 3')).toBeVisible();
  };
  await page.goto('/?page=play');
  await page.getByRole('button', { name: /Biology/ }).click();
  await startBiology();

  // No prompt before the first answer is locked in.
  await page.getByRole('button', { name: 'Categories' }).click();
  await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeVisible();
  await expect(leave).toHaveCount(0);

  await page.getByRole('button', { name: /Biology/ }).click();
  await startBiology();
  await answer(page, true);
  await page.getByRole('button', { name: 'Next question' }).click();
  await expect(page.getByText('Question 2 of 3')).toBeVisible();

  // Back to categories: Keep playing has the focus, keeps the question and score, and focus returns to the opener.
  const back = page.getByRole('button', { name: 'Categories' });
  await back.click();
  await expect(leave).toBeVisible();
  await expect(leave).toContainText('Your answers so far will be lost.');
  await expect(leave.getByRole('button', { name: 'Keep playing' })).toBeFocused();
  await expectAccessible(page, 'leave quiz dialog');
  await leave.getByRole('button', { name: 'Keep playing' }).click();
  await expect(leave).toBeHidden();
  await expect(back).toBeFocused();
  await expect(page.getByText('Question 2 of 3')).toBeVisible();
  await expect(page.getByText('Score: 1')).toBeVisible();

  // The brand link: Escape keeps playing.
  await page.locator('a.brand').click();
  await expect(leave).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(leave).toBeHidden();
  await expect(page).toHaveURL(/\?category=bio$/);

  // A header link.
  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(leave).toBeVisible();
  await leave.getByRole('button', { name: 'Keep playing' }).click();
  await expect(page.getByText('Question 2 of 3')).toBeVisible();

  // The browser's Back: the quiz stays until the player leaves, and leaving goes back for real.
  await page.goBack();
  await expect(leave).toBeVisible();
  await expect(page).toHaveURL(/\?category=bio$/);
  await leave.getByRole('button', { name: 'Keep playing' }).click();
  await expect(page.getByText('Question 2 of 3')).toBeVisible();
  await expect(page.getByText('Score: 1')).toBeVisible();
  await page.goBack();
  await leave.getByRole('button', { name: 'Leave quiz' }).click();
  await expect(page).toHaveURL(/\?page=play$/);
  await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeVisible();

  // Leaving through a header link goes where asked.
  await page.getByRole('button', { name: /Biology/ }).click();
  await startBiology();
  await answer(page, false);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await leave.getByRole('button', { name: 'Leave quiz' }).click();
  await expect(page).toHaveURL(/\?page=login$/);

  // No prompt on the results screen.
  await page.goto('/?category=bio');
  await startBiology();
  for (let number = 1; number <= 3; number += 1) {
    await answer(page, true);
    await page.getByRole('button', { name: number === 3 ? 'View results' : 'Next question' }).click();
  }
  await expect(page.getByRole('img', { name: /of 3 correct/ })).toBeVisible();
  await page.getByRole('button', { name: 'Choose another' }).click();
  await expect(leave).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeVisible();
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

/** Plays Biology's full quiz with every answer right, up to the results. */
async function playBiologyRight(page: Page) {
  await page.goto('/?category=bio');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  for (let number = 1; number <= 3; number += 1) {
    await answer(page, true);
    await page.getByRole('button', { name: number === 3 ? 'View results' : 'Next question' }).click();
  }
  await expect(page.getByRole('img', { name: /^3 of 3 correct/ })).toBeVisible();
}

test('shares a result through the share sheet where there is one (#71)', async ({ page, baseURL }) => {
  const watched = await watchPage(page);

  // Where the browser has a share sheet, it gets the text and the link.
  await page.addInitScript(() => {
    (window as unknown as { shared: unknown[] }).shared = [];
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: unknown) => { (window as unknown as { shared: unknown[] }).shared.push(data); } });
  });
  await playBiologyRight(page);
  await page.getByRole('button', { name: 'Share result' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)).toEqual([
    { text: 'AGT Galactic Trivia – Biology: 3/3 (100%) – Atlas Archivist', url: `${baseURL}/?category=bio` },
  ]);
  await expectAccessible(page, 'results with sharing');
  expect(watched.consoleErrors).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('copies a result to the clipboard, or shows it to copy by hand (#71)', async ({ page, context, baseURL }) => {
  const expected = `AGT Galactic Trivia – Biology: 3/3 (100%) – Atlas Archivist ${baseURL}/?category=bio`;
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => { Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }); });
  await playBiologyRight(page);
  await page.getByRole('button', { name: 'Share result' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Copied to the clipboard.' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);

  // Without a clipboard (an insecure context, a refused permission): a read-only field, selected, to copy by hand.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) } });
  });
  await playBiologyRight(page);
  await page.getByRole('button', { name: 'Share result' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sharing is not available here; copy the text below.' })).toBeVisible();
  const field = page.getByLabel('Copy this text to share your result');
  await expect(field).toHaveValue(expected);
  await expect(field).toBeFocused();
  await expect(field).toHaveJSProperty('readOnly', true);
  await expectAccessible(page, 'results with the text to copy');
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page, `text to copy at ${width}px`);
  }
});

test('follows deep links, ignoring case, and falls back to the list (FE-4)', async ({ page }) => {
  await page.goto('/?category=BIO');
  await expect(page.getByRole('heading', { name: 'Choose quiz length' })).toBeVisible();
  await expect(page).toHaveURL(/\?category=bio$/);

  await page.goto('/?category=nope');
  await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'There is no category “nope”. Choose one below.' })).toBeVisible();
  await expect(page).toHaveURL(/\?page=play$/);

  // A per-category leaderboard link from 2.x opens the category itself (#96).
  await page.goto('/?category=space&view=leaderboard');
  await expect(page.getByRole('heading', { name: 'Choose quiz length' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Leaderboard' })).toHaveCount(0);

  await page.goto('/?category=empty');
  await expect(page.getByText('The category “empty” has no questions yet. Choose another one below.')).toBeVisible();

  // Back and Forward move between the list and a category.
  await page.goto('/?page=play');
  await page.getByRole('button', { name: /Space/ }).click();
  await expect(page).toHaveURL(/\?category=space$/);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Choose a category' })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Choose quiz length' })).toBeVisible();
  // #43: Space's 12 questions give a short quiz of 10 (quiz.shortLength) and the full 12; a long quiz of
  // quiz.longLength (30) would be the full one, so it is not offered.
  const lengths = page.getByRole('listitem').getByRole('button');
  await expect(lengths).toHaveCount(2);
  await expect(lengths.nth(0)).toContainText('Short quiz');
  await expect(lengths.nth(0)).toContainText('Questions: up to 10');
  await expect(lengths.nth(1)).toContainText('Full quiz');
  await page.getByRole('button', { name: /Short quiz/ }).click();
  await expect(page.getByText('Question 1 of 10')).toBeVisible();
});

test('shows a load error with a retry (FE-5)', async ({ page }) => {
  let failed = false;
  // The server cannot fail on demand; this simulates one failure.
  await page.route('**/api/categories', async (route) => {
    if (failed) return route.continue();
    failed = true;
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'internal', message: 'Boom.' }) });
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Something went wrong on the server. Try again later.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Test your knowledge of the galaxy' })).toBeVisible();
});

test('checks each answer on the server, with a wait, a retry and withdrawn questions (#98)', async ({ page }) => {
  const watched = await watchPage(page);
  // The quiz carries no answer key.
  const quiz = page.waitForResponse((response) => response.url().includes('/quiz?length='));
  await page.goto('/?category=bio');
  await page.getByRole('button', { name: /Full quiz/ }).click();
  expect(await (await quiz).text()).not.toMatch(/correctChoiceIds|isCorrect/);

  // A slow check: the answers and the button wait, and say so.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let checks = 0;
  await page.route('**/api/quiz/check', async (route) => {
    checks += 1;
    if (checks === 1) {
      await held;
      return route.continue();
    }
    if (checks === 2) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'internal', message: 'Boom.' }) });
    if (checks === 3) return route.continue();
    // The next question was withdrawn meanwhile.
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found', message: 'Gone.' }) });
  });
  await answer(page, true);
  const status = page.getByRole('status').filter({ hasText: 'Checking your answer…' });
  await expect(status).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lock answer' })).toBeDisabled();
  for (const input of await page.locator('.answer input').all()) await expect(input).toBeDisabled();
  await page.keyboard.press('b');
  release();
  await expect(page.getByRole('status').filter({ hasText: 'Correct!' })).toBeVisible();
  await expectAccessible(page, 'checked answer');
  await page.getByRole('button', { name: 'Next question' }).click();

  // A failed check: the error, then Lock answer tries again.
  await answer(page, false);
  await expect(page.getByRole('status')).toContainText('The answer could not be checked: Something went wrong on the server. Try again later. Choose Lock answer to try again.');
  await expect(page.getByRole('button', { name: 'Lock answer' })).toBeEnabled();
  await expectAccessible(page, 'failed check');
  await page.getByRole('button', { name: 'Lock answer' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Not quite' })).toBeVisible();
  await page.getByRole('button', { name: 'Next question' }).click();

  // A withdrawn question counts neither right nor wrong.
  await answer(page, true);
  await expect(page.getByRole('status').filter({ hasText: 'Not counted' })).toContainText('This question was withdrawn while you played');
  await expect(page.getByText('Your answer: correct')).toHaveCount(0);
  await page.getByRole('button', { name: 'View results' }).click();
  await expect(page.getByRole('img', { name: /^1 of 2 correct/ })).toBeVisible();
  await page.getByText('Review your answers').click();
  await expect(page.getByText('Withdrawn: not counted')).toBeVisible();
  expect(checks).toBe(4);
  expect(watched.consoleErrors.filter((message) => !/status of (404|500)/.test(message))).toEqual([]);
  expect(await watched.violations()).toEqual([]);
});

test('the settings dialog changes the language, time zone and text size (I18N-4, A11Y-2, A11Y-6)', async ({ page }) => {
  await page.goto('/?page=play');
  const opener = page.getByRole('button', { name: 'Settings', exact: true });
  await expectDialogBehaviour(page, opener, 'Settings');
  await opener.click();
  // The dialog is found by its role: its title follows the language.
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName('Settings');
  // The time zone formats the score history's dates (#21).
  await expect(dialog.getByLabel('Time zone')).toHaveValue('auto');
  await expectAccessible(page, 'settings dialog');
  await dialog.getByLabel('Language').selectOption('fr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.getByRole('heading', { name: 'Choisissez une catégorie' })).toBeVisible();
  await expect(dialog).toHaveAccessibleName('Paramètres');
  await dialog.getByLabel('Taille du texte').selectOption('1.5');
  await expect(page.locator('html')).toHaveAttribute('data-font-scale', '1.5');
  await page.keyboard.press('Escape');
  // Question and category text stays English.
  await expect(page.getByText('Biology', { exact: true })).toBeVisible();
});

test('every locale renders the player with no missing text', async ({ page }) => {
  for (const language of ['de', 'th', 'zh', 'hi', 'ja', 'pt']) {
    await preferences(page, { language });
    await page.goto('/?category=bio');
    await expect(page.locator('html')).toHaveAttribute('lang', language === 'pt' ? 'pt-BR' : language);
    await expect(page.locator('h1')).not.toHaveText('');
    await expect(page.locator('h1')).not.toHaveText('Choose quiz length');
  }
});

test('every view fits every width, and 300 px at 2× text (UI-12, A11Y-6)', async ({ page }) => {
  const views: [string, (page: Page) => Promise<void>][] = [
    ['home page', async () => { await page.goto('/'); await expect(page.getByRole('heading', { name: 'Recently approved questions' })).toBeVisible(); }],
    ['category list', async () => { await page.goto('/?page=play'); }],
    ['length choice', async () => { await page.goto('/?category=bio'); }],
    ['question', async () => { await page.goto('/?category=bio'); await page.getByRole('button', { name: /Full quiz/ }).click(); await answer(page, false); }],
    ['results', async () => {
      await page.goto('/?category=bio');
      await page.getByRole('button', { name: /Full quiz/ }).click();
      for (let number = 1; number <= 3; number += 1) {
        await answer(page, true);
        await page.getByRole('button', { name: number === 3 ? 'View results' : 'Next question' }).click();
      }
      await expect(page.getByRole('heading', { name: 'Atlas Archivist' })).toBeVisible();
      await page.getByText('Review your answers').click();
      await expect(page.locator('.review-item').first()).toBeVisible();
    }],
  ];
  for (const [scale, sizes] of [['1', widths], ['2', [300]]] as const) {
    await preferences(page, { fontScale: scale });
    for (const width of sizes) {
      await page.setViewportSize({ width, height: 800 });
      for (const [name, show] of views) {
        await show(page);
        await expectNoHorizontalScroll(page, `${name} at ${width}px, ${scale}×`);
      }
    }
  }
});
