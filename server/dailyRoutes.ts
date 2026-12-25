import type { PlayerAnswer } from '../src/lib/questionTypes.js';
import { isUuidV4 } from '../src/lib/api.js';
import { checkDaily, DailyService, dailyCategories, publicDaily, setDailyCategories } from './daily.js';
import type { RouteDefinition } from './routes.js';
import * as S from './schemas.js';

/**
 * The Daily Challenge (#110): today's questions for anyone, the visitors'
 * check (nothing stored), the member's attempt and streak, and the Admin's
 * choice of categories. Audit entries name the day and the question's
 * position, never the answers (LOG-9, LOG-14).
 */

type DailyAnswerBody = { day: string; questionId: string; answer: PlayerAnswer };

export const dailyRoutes: readonly RouteDefinition[] = [
  {
    method: 'GET',
    url: '/api/daily',
    auth: 'none',
    writesData: false,
    operationId: 'getDaily',
    tag: 'daily',
    summary: "Return today's Daily Challenge: the same questions for everyone this UTC day, without their answers.",
    description: 'While `daily.enabled` is on (`403 daily_closed` otherwise). `daily.questionCount` approved questions of the included categories, spread across them, worked out from the day and a key the server keeps: drawing writes nothing.',
    schema: { response: { 200: S.PublicDaily } },
    handler: (context) => publicDaily(context),
  },
  {
    method: 'POST',
    url: '/api/daily/check',
    auth: 'csrf',
    writesData: false,
    rateLimit: 'quizChecks',
    operationId: 'checkDailyAnswer',
    tag: 'daily',
    summary: "Check a visitor's answer to one of today's questions and return the correct answers.",
    description: 'Nothing is stored. `409 daily_day_over` when `day` is not today (UTC), with `day` the current one; `404 not_found` for a question that is not one of today\'s. Members use `answerDaily`, which keeps their attempt. Rate limited by `rateLimits.quizChecks` (SEC-7).',
    schema: { body: S.DailyAnswerBody, response: { 200: S.AnswerCheck } },
    handler: (context, request) => {
      const body = request.body as DailyAnswerBody;
      request.audit = isUuidV4(body.questionId) ? { targetType: 'question', targetId: body.questionId.toLowerCase(), details: { day: body.day } } : null;
      return checkDaily(context, body);
    },
  },
  {
    method: 'GET',
    url: '/api/member/daily',
    auth: 'member',
    writesData: false,
    operationId: 'getMemberDaily',
    tag: 'daily',
    summary: "Return today's Daily Challenge for the member, with their attempt so far and their streak.",
    description: 'While `daily.enabled` is on (`403 daily_closed`). Once the member has answered, the questions are those of their attempt as it started, less any unapproved or deleted since. Reading writes nothing.',
    schema: { response: { 200: S.MemberDaily } },
    handler: (context, request) => new DailyService(context, request.member!).view(),
  },
  {
    method: 'POST',
    url: '/api/member/daily/answers',
    auth: 'member',
    writesData: true,
    rateLimit: 'quizChecks',
    operationId: 'answerDaily',
    tag: 'daily',
    summary: "Record the member's answer to one of today's questions and check it.",
    description: 'The first answer of the day starts the member\'s one attempt, with that day\'s questions; each question takes one answer, which is final (`409 daily_answered` after that). `409 daily_day_over` when `day` is not today (UTC); `404 not_found` for a question that is not in the attempt, or that was unapproved or deleted since (it is then left out). The attempt is finished once every question is answered or left out, and a finished day counts towards the streak.',
    schema: { body: S.DailyAnswerBody, response: { 200: S.DailyAnswerResult } },
    handler: (context, request) => {
      const result = new DailyService(context, request.member!).answer(request.body as DailyAnswerBody);
      request.audit = { targetType: 'daily_attempt', targetId: result.attemptId, details: { day: (request.body as DailyAnswerBody).day, position: result.position, finished: result.attempt.finished } };
      return { check: result.check, attempt: result.attempt, streak: result.streak };
    },
  },
  {
    method: 'GET',
    url: '/api/admin/daily/categories',
    auth: 'admin',
    writesData: false,
    operationId: 'listDailyCategories',
    tag: 'daily',
    summary: 'List every category with whether the Daily Challenge draws from it.',
    schema: { response: { 200: S.DailyCategoryList } },
    handler: (context) => dailyCategories(context),
  },
  {
    method: 'PUT',
    url: '/api/admin/daily/categories',
    auth: 'admin',
    writesData: true,
    operationId: 'replaceDailyCategories',
    tag: 'daily',
    summary: 'Include categories in the Daily Challenge or leave them out.',
    description: 'Only the categories listed change. A category is included until the Admin leaves it out; new categories are included. A change applies to the day\'s questions at once, except to attempts members have started.',
    schema: { body: S.DailyCategoriesBody, response: { 200: S.DailyCategoriesResult } },
    handler: (context, request) => {
      const result = setDailyCategories(context, (request.body as { categories: { id: string; daily: boolean }[] }).categories);
      request.audit = { targetType: 'daily_categories', details: { included: result.changed.filter((change) => change.daily).map((change) => change.id), excluded: result.changed.filter((change) => !change.daily).map((change) => change.id) } };
      return { categories: result.categories, notices: [] };
    },
  },
];
