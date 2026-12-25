import type { AnswerCheck, PublicCategory, PublicQuiz, QuizLength } from '../src/lib/api.js';
import { Type } from '@sinclair/typebox';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { isUuidV4 } from '../src/lib/api.js';
import { correctAnswer, gradeAnswer, isMultiAnswer } from '../src/lib/grading.js';
import type { PlayerAnswer } from '../src/lib/questionTypes.js';
import { questionsForQuiz, shuffle } from '../src/lib/quiz.js';
import { playerAnswerError } from '../src/lib/validation.js';
import { issueAttempt, verifyAttempt } from './attempts.js';
import { settingValues, type AppContext } from './context.js';
import { HttpError } from './http.js';
import { getCategory, listCategories, type Category } from './repository/categories.js';
import { approvedQuestions, getQuestion, type Question } from './repository/questions.js';
import { createReadStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { uploadsDir } from './images.js';
import { publicImage, type ImageRow } from './repository/images.js';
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
  const { id, shortName, name, description, priority, questionCount, cover } = category;
  return { id, shortName, name, description, priority, questionCount, cover };
}

/**
 * What a player sees of a question, whatever its type (#100), shuffled anew
 * each time (#41): never its answer key. Answer choices and a Matching
 * question's two sides are shuffled; True and False keep their order; items
 * to order are shuffled until they are not already in the right order; typed
 * answers show no choices at all. Shared by the quiz and ranked runs (#66).
 */
export function playableQuestion(question: Question, random: () => number) {
  const refs = (choices: readonly { id: string; text: string }[]) => choices.map((choice) => ({ id: choice.id, text: choice.text }));
  let choices: { id: string; text: string }[] = [];
  let matches: { id: string; text: string }[] = [];
  switch (question.type) {
    case 'choice':
      choices = refs(shuffle(question.choices, random));
      break;
    case 'true_false':
      choices = refs(question.choices);
      break;
    case 'ordering': {
      choices = refs(shuffle(question.choices, random));
      // Never drawn already in the right order; with 3 or more items a few tries are enough.
      for (let tries = 0; tries < 10 && choices.every((item, index) => item.id === question.choices[index].id); tries += 1) choices = refs(shuffle(question.choices, random));
      if (choices.every((item, index) => item.id === question.choices[index].id)) choices = [...choices.slice(1), choices[0]];
      break;
    }
    case 'matching':
      choices = refs(shuffle(question.choices, random));
      matches = refs(shuffle(question.matches, random));
      break;
    default:
      break;
  }
  return { type: question.type, prompt: question.prompt, choices, matches, unit: question.numeric?.unit ?? '', multiAnswer: isMultiAnswer(question), image: question.image };
}

/** A question as visitors see it in a quiz (API-3). The answer is checked by `checkAnswer()` once the player locks it (#98). Shared with the Daily Challenge (#110). */
export function publicQuestion(question: Question, random: () => number) {
  const { type, prompt, choices, matches, unit, multiAnswer, image } = playableQuestion(question, random);
  return { id: question.id, type, prompt, choices, matches, unit, multiAnswer, image, authorCredit: question.authorCredit };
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
export function checkAnswer(context: AppContext, body: { attemptToken: string; questionId: string; answer: PlayerAnswer }, now = new Date()): AnswerCheck {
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
  assertValidAnswer(question, body.answer);
  return answerCheck(question, body.answer);
}

/** #100: an answer in another type's field, or with a choice the question does not have or twice, is a wrong request. */
export function assertValidAnswer(question: Question, answer: PlayerAnswer) {
  const problem = playerAnswerError(question, answer, false);
  if (problem) throw new HttpError(400, 'validation_failed', 'The answer is not valid.', { fields: [{ ...problem, field: `answer.${problem.field}` }] });
}

/**
 * A checked answer with the correct one (#98), shared with the Daily
 * Challenge (#110). #106: the explanation only comes with the check, so it
 * cannot give the answer away early.
 */
export function answerCheck(question: Question, answer: PlayerAnswer): AnswerCheck {
  return { questionId: question.id, correct: gradeAnswer(question, answer), ...correctAnswer(question), explanation: question.explanation, sourceUrl: question.sourceUrl };
}

/**
 * Sends a stored image (SEC-9): its detected type, `inline`, `nosniff`, and
 * its SHA-256 as the ETag; `404 not_found` when there is none to send.
 */
export function sendImage(context: AppContext, request: FastifyRequest, reply: FastifyReply, image: ImageRow | null) {
  const file = image ? join(uploadsDir(context), image.fileName) : '';
  if (!image || !existsSync(file)) throw new HttpError(404, 'not_found', 'No such image.');
  const etag = `"${image.sha256}"`;
  reply.header('etag', etag).header('cache-control', 'no-cache');
  if (request.headers['if-none-match'] === etag) return reply.code(304).send();
  return reply
    .header('content-type', image.mimeType)
    .header('content-length', image.sizeBytes)
    .header('content-disposition', 'inline')
    .header('x-content-type-options', 'nosniff')
    .send(createReadStream(file));
}

export const quizRoutes: readonly RouteDefinition[] = [
  {
    method: 'GET',
    url: '/api/images/:id',
    auth: 'none',
    writesData: false,
    operationId: 'getImage',
    tag: 'public',
    summary: 'Return an uploaded image anyone may see: a category cover or the image of an approved question.',
    description: 'Served with its detected type, `Content-Disposition: inline` and `nosniff` (SEC-9). An image nothing public uses answers 404: the image of a question that is not approved is only served by `getMemberImage` (#108). The `ETag` is its SHA-256; a matching `If-None-Match` answers 304.',
    schema: { params: S.ImageIdParams, response: { 200: S.ImageFile, 304: Type.Null({ description: 'Not modified.' }) } },
    handler: (context, request, reply) => {
      const { id } = request.params as { id: string };
      return sendImage(context, request, reply, isUuidV4(id) ? publicImage(context.db, id.toLowerCase()) : null);
    },
  },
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
      const body = request.body as { attemptToken: string; questionId: string; answer: PlayerAnswer };
      request.audit = isUuidV4(body.questionId) ? { targetType: 'question', targetId: body.questionId.toLowerCase() } : null;
      return checkAnswer(context, body);
    },
  },
];
