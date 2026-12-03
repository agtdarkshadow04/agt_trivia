import type { AnswerCheck, PublicCategory, PublicQuiz, QuizLength } from '../src/lib/api.js';
import { isUuidV4 } from '../src/lib/api.js';
import { isCorrectSelection, questionsForQuiz, shuffle } from '../src/lib/quiz.js';
import { issueAttempt, verifyAttempt } from './attempts.js';
import { settingValues, type AppContext } from './context.js';
import { HttpError } from './http.js';
import { getCategory, listCategories, type Category } from './repository/categories.js';
import { approvedQuestions, getQuestion, type Question } from './repository/questions.js';
import { readSettings } from './repository/settings.js';
import type { RouteDefinition } from './routes.js';
import * as S from './schemas.js';

/**
 * The public quiz (#15): the categories, a random quiz of approved questions
 * without their answers, and the check of one answer (#98). No session; only
 * the fields of the public schemas leave the server (API-3). Playing writes
 * nothing, so it needs no ALTCHA (ALT-1).
 */

function publicCategory(category: Category): PublicCategory {
  const { id, shortName, name, description, priority, questionCount } = category;
  return { id, shortName, name, description, priority, questionCount };
}

/**
 * A question as visitors see it, its choices shuffled anew for every quiz
 * (#41): the 1.x sheet often lists the correct answer first. A choice keeps
 * its ID. The answer key never leaves the server with the quiz: each answer
 * is checked by `checkAnswer()` once the player locks it (#98).
 */
function publicQuestion(question: Question, random: () => number) {
  const choices = shuffle(question.choices, random);
  return {
    id: question.id,
    prompt: question.prompt,
    choices: choices.map((choice) => ({ id: choice.id, text: choice.text })),
    multiAnswer: choices.filter((choice) => choice.isCorrect).length > 1,
    authorCredit: question.authorCredit,
  };
}

/** A random quiz from a category's approved questions, each with its choices shuffled; `random` is for tests. */
export function publicQuiz(context: AppContext, categoryId: string, length: QuizLength, random: () => number = Math.random): PublicQuiz {
  // API-5: a malformed ID is just another unknown category.
  const category = isUuidV4(categoryId) ? getCategory(context.db, categoryId.toLowerCase()) : null;
  if (!category) throw new HttpError(404, 'not_found', 'The category does not exist.');
  const values = settingValues(context.config, readSettings(context.db));
  const count = length === 'short' ? values['quiz.shortLength'] : length === 'long' ? values['quiz.longLength'] : undefined;
  const questions = questionsForQuiz(approvedQuestions(context.db, category.id), count, random);
  // #45: signed, not stored; drawing a quiz writes nothing (BAK-8).
  const attempt = issueAttempt(context.db, { categoryId: category.id, length, questionIds: questions.map((question) => question.id) });
  return { category: publicCategory(category), length, questions: questions.map((question) => publicQuestion(question, random)), attempt };
}

/**
 * Checks one practice answer (#98) and returns the correct answers. The
 * attempt must be one this server signed and still valid, and the question an
 * approved question of its category: the quiz route signs an attempt for any
 * draw, so binding the check to the exact draw would prove nothing more. A
 * question unapproved, moved or deleted since the draw is `404 not_found`,
 * as a member's result leaves it out (#21). Nothing is stored.
 */
export function checkAnswer(context: AppContext, body: { attemptToken: string; questionId: string; answer: { choiceIds: string[] } }, now = new Date()): AnswerCheck {
  const verified = verifyAttempt(context.db, body.attemptToken, now);
  if ('problem' in verified) {
    throw new HttpError(400, 'attempt_invalid', verified.problem === 'expired'
      ? 'The quiz was drawn more than a day ago; start it again.'
      : 'The attempt token was not issued by this server.', { params: { reason: verified.problem } });
  }
  const questionId = body.questionId.toLowerCase();
  const question = isUuidV4(questionId) ? getQuestion(context.db, questionId) : null;
  if (!question || question.status !== 'approved' || question.categoryId !== verified.claims.categoryId) {
    throw new HttpError(404, 'not_found', 'The question is not part of this quiz any more.');
  }
  const correctChoiceIds = question.choices.filter((choice) => choice.isCorrect).map((choice) => choice.id);
  const chosen = body.answer.choiceIds.map((id) => id.toLowerCase());
  return { questionId: question.id, correct: isCorrectSelection(chosen, correctChoiceIds), correctChoiceIds };
}

export const quizRoutes: readonly RouteDefinition[] = [
  {
    method: 'GET',
    url: '/api/categories',
    auth: 'none',
    writesData: false,
    operationId: 'listCategories',
    tag: 'public',
    summary: 'List the quiz categories with their number of approved questions.',
    schema: { response: { 200: S.PublicCategoryList } },
    handler: (context) => listCategories(context.db).map(publicCategory),
  },
  {
    method: 'GET',
    url: '/api/categories/:id/quiz',
    auth: 'none',
    writesData: false,
    operationId: 'getQuiz',
    tag: 'public',
    summary: "Draw a random quiz from a category's approved questions.",
    description: 'Each call draws anew, with a new signed `attempt` that `checkQuizAnswer` and a member\'s result take (#45). Since 3.0.0 the correct answers are not included: each answer is checked on the server (#98).',
    schema: { params: S.CategoryIdParams, querystring: S.QuizQuery, response: { 200: S.PublicQuiz } },
    handler: (context, request) => {
      const { id } = request.params as { id: string };
      const { length } = request.query as { length: QuizLength };
      return publicQuiz(context, id, length);
    },
  },
  {
    method: 'POST',
    url: '/api/quiz/check',
    auth: 'csrf',
    writesData: false,
    rateLimit: 'quizChecks',
    operationId: 'checkQuizAnswer',
    tag: 'public',
    summary: 'Check one answer of a drawn quiz and return the correct answers.',
    description: 'For visitors and members alike (#98). Writes nothing, so it needs no ALTCHA (ALT-1). Rate limited by `rateLimits.quizChecks` (SEC-7).',
    schema: { body: S.AnswerCheckBody, response: { 200: S.AnswerCheck } },
    handler: (context, request) => {
      const body = request.body as { attemptToken: string; questionId: string; answer: { choiceIds: string[] } };
      request.audit = isUuidV4(body.questionId) ? { targetType: 'question', targetId: body.questionId.toLowerCase() } : null;
      return checkAnswer(context, body);
    },
  },
];
