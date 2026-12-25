import type { PublicCategory } from '../src/lib/api.js';
import { dayOf } from '../src/lib/daily.js';
import { settingValues, type AppContext } from './context.js';
import { drawDaily } from './daily.js';
import { publicRankedBoard } from './ranked.js';
import { communityNumbers, listCategories, recentlyApproved, type Category } from './repository/categories.js';
import { readSettings } from './repository/settings.js';
import type { RouteDefinition } from './routes.js';
import * as S from './schemas.js';

/**
 * The home page (#109): the featured category, the community's numbers, the
 * latest approved questions and, while Ranked mode is on, the top of the
 * ranked board, and while the Daily Challenge is on, how many questions
 * today's has (#110). One public read that writes nothing, so the page
 * appears at once without its sections moving each other. Later sections
 * (seasons, events) join this response in their own PRs.
 */

/** How many of the latest approved questions and ranked board entries the home page shows. */
export const HOME_RECENT_QUESTIONS = 5;
export const HOME_BOARD_ENTRIES = 3;

const DAY_MS = 86_400_000;

function publicCategory({ id, shortName, name, description, priority, questionCount, cover }: Category): PublicCategory {
  return { id, shortName, name, description, priority, questionCount, cover };
}

/**
 * The category a Moderator features, while it has approved questions;
 * otherwise one of the playable categories, a different one each UTC day
 * (ordered by ID, so the rotation does not move when a category is renamed).
 */
export function featuredCategory(categories: readonly Category[], now: Date): { category: Category; chosen: boolean } | null {
  const chosen = categories.find((category) => category.featured && category.questionCount > 0);
  if (chosen) return { category: chosen, chosen: true };
  const playable = categories.filter((category) => category.questionCount > 0).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!playable.length) return null;
  return { category: playable[Math.floor(now.getTime() / DAY_MS) % playable.length], chosen: false };
}

export function homePage(context: AppContext, now = new Date()) {
  const featured = featuredCategory(listCategories(context.db), now);
  const community = communityNumbers(context.db);
  const values = settingValues(context.config, readSettings(context.db));
  const ranked = values['ranked.enabled'];
  return {
    featured: featured ? { category: publicCategory(featured.category), chosen: featured.chosen } : null,
    community,
    recentQuestions: recentlyApproved(context.db, HOME_RECENT_QUESTIONS).map((question) => ({
      id: question.id,
      type: question.type,
      prompt: question.prompt,
      authorCredit: question.authorCredit,
      approvedAt: question.approvedAt,
      category: { shortName: question.shortName, name: question.categoryName },
    })),
    rankedBoard: ranked ? publicRankedBoard(context, now).entries.slice(0, HOME_BOARD_ENTRIES) : null,
    daily: values['daily.enabled'] ? { day: dayOf(now), questionCount: drawDaily(context, dayOf(now), values['daily.questionCount']).length } : null,
  };
}

export const homeRoutes: readonly RouteDefinition[] = [
  {
    method: 'GET',
    url: '/api/home',
    auth: 'none',
    writesData: false,
    operationId: 'getHome',
    tag: 'public',
    summary: 'Read what the home page shows.',
    description: 'The featured category, the community\'s numbers, the latest approved questions (prompts only) and, while Ranked mode is on, the top of the ranked board (display names only, API-3).',
    schema: { response: { 200: S.HomePage } },
    handler: (context) => homePage(context),
  },
];
