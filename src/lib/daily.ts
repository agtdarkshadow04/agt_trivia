/**
 * The Daily Challenge's calendar (#110), shared by the server and the browser:
 * days are UTC dates written YYYY-MM-DD, and a streak counts the days in a row
 * a member finished the challenge.
 */

const DAY_MS = 86_400_000;

/** The UTC day of `date`, as YYYY-MM-DD. */
export function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The UTC day `offset` days after `day` (before it for a negative offset). */
export function addDays(day: string, offset: number): string {
  return dayOf(new Date(Date.parse(`${day}T00:00:00.000Z`) + offset * DAY_MS));
}

/** When the next UTC day starts, after `date`. */
export function nextDayStart(date: Date): Date {
  return new Date(Date.parse(`${addDays(dayOf(date), 1)}T00:00:00.000Z`));
}

/**
 * A member's streak from the days they finished the challenge: `current`
 * counts the days in a row up to today, or up to yesterday while today's
 * challenge is still open to them; `best` is the longest run ever.
 */
export function dailyStreak(finishedDays: readonly string[], today: string): { current: number; best: number } {
  const days = [...new Set(finishedDays)].sort();
  let best = 0;
  let run = 0;
  let previous: string | null = null;
  for (const day of days) {
    run = previous !== null && addDays(previous, 1) === day ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  const last = days[days.length - 1];
  const current = last === today || last === addDays(today, -1) ? run : 0;
  return { current, best };
}

/** How a question of the day turned out, as the share grid shows it. */
export type DailyOutcome = 'correct' | 'wrong' | 'left_out';

const GRID: Record<DailyOutcome, string> = { correct: '🟩', wrong: '🟥', left_out: '⬛' };

/** One square per question, in order: whether each was right, never which question or answer (#110). */
export function dailyGrid(outcomes: readonly DailyOutcome[]): string {
  return outcomes.map((outcome) => GRID[outcome]).join('');
}

export interface DailyShareInput {
  /** `t.daily.shareText`, with `{{product}}`, `{{day}}`, `{{score}}`, `{{total}}` and `{{grid}}`. */
  template: string;
  /** `t.daily.shareStreak` with `{{count}}`, added for a member with a streak. */
  streakTemplate: string;
  product: string;
  day: string;
  outcomes: readonly DailyOutcome[];
  /** The member's current streak; null for a visitor. */
  streak: number | null;
  /** The reader's digits for the score (I18N-5). */
  number(value: number): string;
  /** The page's origin, e.g. `https://trivia.example.org`. */
  origin: string;
}

/**
 * The day's result as a spoiler-free text to share (#110): the score and the
 * grid, and the streak for a member, with the Daily Challenge's link. Nothing
 * is sent anywhere: the browser's share sheet or clipboard takes it (SEC-14).
 */
export function dailyShare(input: DailyShareInput) {
  const fill = (template: string, values: Record<string, string>) => template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
  const score = input.outcomes.filter((outcome) => outcome === 'correct').length;
  const total = input.outcomes.filter((outcome) => outcome !== 'left_out').length;
  let text = fill(input.template, { product: input.product, day: input.day, score: input.number(score), total: input.number(total), grid: dailyGrid(input.outcomes) });
  if (input.streak) text += ` ${fill(input.streakTemplate, { count: input.number(input.streak) })}`;
  const url = `${input.origin}/?page=daily`;
  return { text, url, combined: `${text} ${url}` };
}
