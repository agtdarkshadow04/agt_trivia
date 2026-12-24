import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { withDataWrite } from '../dataWrite.js';
import { checkAnswer, publicQuiz } from '../quizRoutes.js';
import { ATTEMPT_TTL_MS } from '../attempts.js';
import { categoryConflicts, getCategory, insertCategory, listCategories } from '../repository/categories.js';
import { approvedQuestions, contentOf, getQuestion, insertQuestion, replaceQuestion } from '../repository/questions.js';
import type { QuestionContentFields } from '../../src/lib/questionTypes.js';
import { adminCookie, sampleQuestion, seedQuiz, testContext, totalChanges } from './helpers.js';

/** Categories and questions (#15): the tables, the repository and the public quiz reads. */

const at = '2026-01-01T00:00:00.000Z';

describe('the categories and questions tables', () => {
  const context = testContext();
  after(() => context.close());
  const sqlite = () => context.db.connection;
  const insert = (id: string, shortName: string, name: string) => sqlite().prepare(`INSERT INTO categories
    (id, short_name, name, description, priority, version, created_at, updated_at) VALUES (?, ?, ?, 'd', 0, 1, ?, ?)`).run(id, shortName, name, at, at);

  it('keeps short names and names unique ignoring case, and short names to letters, digits and -', () => {
    insert(randomUUID(), 'Space', 'Space travel');
    assert.throws(() => insert(randomUUID(), 'SPACE', 'Other'), /UNIQUE/);
    assert.throws(() => insert(randomUUID(), 'other', 'space TRAVEL'), /UNIQUE/);
    assert.throws(() => insert(randomUUID(), 'with space', 'Third'), /CHECK/);
    assert.throws(() => insert(randomUUID(), 'x'.repeat(17), 'Fourth'), /CHECK/);
  });

  it('keeps choices unique per question and side ignoring case, at positions 0 to 9, and deletes them with their question', async () => {
    const { category, questions } = await seedQuiz(context, 1, { shortName: 'tables', name: 'Tables' });
    const question = questions[0];
    const choice = (position: number, text: string, side = 'main') => sqlite().prepare(`INSERT INTO question_choices
      (id, question_id, side, position, text, is_correct, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)`).run(randomUUID(), question.id, side, position, text, at, at);
    assert.throws(() => choice(2, 'APPROVED 1 (RIGHT)'), /UNIQUE/);
    assert.throws(() => choice(1, 'Another'), /UNIQUE/);
    assert.throws(() => choice(10, 'Another'), /CHECK/);
    assert.throws(() => choice(2, 'Another', 'left'), /CHECK/);
    // #100: a Matching question's right-hand side has positions and texts of its own.
    choice(0, 'Approved 1 (right)', 'match');
    assert.throws(() => choice(0, 'Other', 'match'), /UNIQUE/);
    assert.throws(() => sqlite().prepare("UPDATE questions SET type = 'essay' WHERE id = ?").run(question.id), /CHECK/);
    // A category with questions cannot be deleted; a question's choices go with it.
    assert.throws(() => sqlite().prepare('DELETE FROM categories WHERE id = ?').run(category.id), /FOREIGN KEY/);
    sqlite().prepare('DELETE FROM questions WHERE id = ?').run(question.id);
    assert.equal((sqlite().prepare('SELECT count(*) AS n FROM question_choices WHERE question_id = ?').get(question.id) as { n: number }).n, 0);
  });

  it('refuses an unknown status and a question in an unknown category', () => {
    const question = (categoryId: string, status: string) => sqlite().prepare(`INSERT INTO questions (id, category_id, prompt, status,
      review_note, version, created_at, updated_at) VALUES (?, ?, 'Why?', ?, '', 1, ?, ?)`).run(randomUUID(), categoryId, status, at, at);
    const categoryId = (sqlite().prepare('SELECT id FROM categories LIMIT 1').get() as { id: string }).id;
    assert.throws(() => question(categoryId, 'published'), /CHECK/);
    assert.throws(() => question(randomUUID(), 'draft'), /FOREIGN KEY/);
  });
});

describe('the categories and questions repository', () => {
  const context = testContext();
  after(() => context.close());

  it('writes only inside a data write (BAK-8)', () => {
    assert.throws(() => insertCategory(context.db, { shortName: 'x', name: 'X', description: 'x', priority: 0 }), { name: 'DataWriteError' });
  });

  it('lists categories by priority, then name ignoring case and accents, counting approved questions only', async () => {
    await seedQuiz(context, 2, { shortName: 'space', name: 'Space', priority: 5 });
    await withDataWrite(context.operations, () => {
      insertCategory(context.db, { shortName: 'eco', name: 'écologie', description: 'd', priority: 5 });
      insertCategory(context.db, { shortName: 'first', name: 'Zeta', description: 'd', priority: 0 });
      insertCategory(context.db, { shortName: 'bio', name: 'Biology', description: 'd', priority: 5 });
    });
    const listed = listCategories(context.db);
    assert.deepEqual(listed.map((category) => category.name), ['Zeta', 'Biology', 'écologie', 'Space']);
    assert.deepEqual(listed.map((category) => category.questionCount), [0, 0, 0, 2]);
  });

  it('finds name conflicts ignoring case in any script, except the category itself', () => {
    const eco = listCategories(context.db).find((category) => category.shortName === 'eco')!;
    assert.deepEqual(categoryConflicts(context.db, { shortName: 'ECO', name: 'ÉCOLOGIE' }), ['shortName', 'name']);
    assert.deepEqual(categoryConflicts(context.db, { shortName: 'ECO', name: 'ÉCOLOGIE' }, eco.id), []);
    assert.deepEqual(categoryConflicts(context.db, { shortName: 'new', name: 'New' }), []);
  });

  it('stores a question with its choices in order, and the approval only for approved ones', async () => {
    const category = listCategories(context.db).find((entry) => entry.shortName === 'bio')!;
    const now = new Date('2026-03-04T05:06:07.000Z');
    const [approved, draft] = await withDataWrite(context.operations, () => [
      insertQuestion(context.db, { ...sampleQuestion(category.id, 'Cells?'), choices: [
        { text: 'B', isCorrect: false }, { text: 'A', isCorrect: true }, { text: 'C', isCorrect: true },
      ], approvedBy: 'moderator-id' }, now),
      insertQuestion(context.db, sampleQuestion(category.id, 'Draft?', { status: 'draft', approvedBy: 'ignored' }), now),
    ]);
    assert.deepEqual(approved.choices.map((choice) => [choice.position, choice.text, choice.isCorrect]), [[0, 'B', false], [1, 'A', true], [2, 'C', true]]);
    assert.equal(approved.approvedAt, now.toISOString());
    assert.equal(approved.approvedBy, 'moderator-id');
    assert.equal(approved.version, 1);
    assert.equal(draft.approvedAt, null);
    assert.equal(draft.approvedBy, null);
    assert.deepEqual(getQuestion(context.db, draft.id), draft);
    assert.deepEqual(approvedQuestions(context.db, category.id).map((question) => question.id), [approved.id]);
    assert.equal(getCategory(context.db, category.id)!.questionCount, 1);
  });
});

describe('the public quiz reads (API-3)', () => {
  // Short quizzes of 2 and long ones of 3 questions, from config.yaml.
  const context = testContext('quiz:\n  shortLength: 2\n  longLength: 3\n');
  let app: FastifyInstance;
  let seeded: Awaited<ReturnType<typeof seedQuiz>>;
  before(async () => {
    app = buildApp(context);
    await app.ready();
    seeded = await seedQuiz(context, 4);
  });
  after(async () => { await app.close(); context.close(); });

  it('lists the categories without a session, with exactly the public fields', async () => {
    const response = await app.inject('/api/categories');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), [{
      id: seeded.category.id, shortName: 'space', name: 'Space', description: 'Questions about space.', priority: 10, questionCount: 4, cover: null,
    }]);
  });

  it('draws short, long and full quizzes of approved questions only', async () => {
    const approvedIds = new Set(seeded.questions.map((question) => question.id));
    for (const [length, count] of [['short', 2], ['long', 3], ['all', 4]] as const) {
      const response = await app.inject(`/api/categories/${seeded.category.id}/quiz?length=${length}`);
      assert.equal(response.statusCode, 200, response.body);
      const quiz = response.json();
      assert.equal(quiz.length, length);
      assert.equal(quiz.category.id, seeded.category.id);
      assert.equal(quiz.questions.length, count);
      assert.equal(new Set(quiz.questions.map((question: { id: string }) => question.id)).size, count);
      for (const question of quiz.questions) assert.ok(approvedIds.has(question.id), 'only approved questions');
    }
  });

  it('sends only the public fields: never review notes, statuses or member IDs', async () => {
    const response = await app.inject(`/api/categories/${seeded.category.id}/quiz?length=all`);
    const [question] = response.json().questions;
    const stored = seeded.questions.find((entry) => entry.id === question.id)!;
    const byId = (first: { id: string }, second: { id: string }) => first.id.localeCompare(second.id);
    assert.deepEqual({ ...question, choices: [...question.choices].sort(byId) }, {
      id: stored.id,
      type: 'choice',
      prompt: stored.prompt,
      choices: stored.choices.map((choice) => ({ id: choice.id, text: choice.text })).sort(byId),
      matches: [],
      unit: '',
      multiAnswer: false,
      image: null,
      authorCredit: null,
    });
    // #98: no answer key until an answer is checked.
    for (const secret of ['correctChoiceIds', 'isCorrect', 'secret note', '11111111-1111-4111-8111-111111111111', 'Hidden', 'reviewNote', 'status', 'createdBy']) {
      assert.doesNotMatch(response.body, new RegExp(secret));
    }
  });

  it('marks a multi-answer question as one, without saying which choices are correct', async () => {
    const question = await withDataWrite(context.operations, () => insertQuestion(context.db, {
      ...sampleQuestion(seeded.category.id, 'Gas giants?'),
      authorCredit: 'A traveller',
      choices: [{ text: 'Jupiter', isCorrect: true }, { text: 'Mars', isCorrect: false }, { text: 'Saturn', isCorrect: true }],
    }));
    const quiz = (await app.inject(`/api/categories/${seeded.category.id}/quiz?length=all`)).json();
    const served = quiz.questions.find((entry: { id: string }) => entry.id === question.id);
    assert.deepEqual(served.choices.map((choice: { text: string }) => choice.text).sort(), ['Jupiter', 'Mars', 'Saturn']);
    assert.equal(served.multiAnswer, true);
    assert.equal('correctChoiceIds' in served, false);
    assert.equal(served.authorCredit, 'A traveller');
  });

  it('draws at random, and gives everything there is when the category has fewer questions', () => {
    const first = publicQuiz(context, seeded.category.id, 'short', () => 0).questions.map((question) => question.id);
    const last = publicQuiz(context, seeded.category.id, 'short', () => 0.999).questions.map((question) => question.id);
    assert.notDeepEqual(first, last);
    assert.equal(publicQuiz(context, seeded.category.id, 'all').questions.length, 5);
  });

  it('shuffles the choices anew for every quiz, keeping their IDs (#41)', async () => {
    const question = await withDataWrite(context.operations, () => insertQuestion(context.db, {
      ...sampleQuestion(seeded.category.id, 'Which comes first?'),
      choices: [{ text: 'One', isCorrect: true }, { text: 'Two', isCorrect: false }, { text: 'Three', isCorrect: false }, { text: 'Four', isCorrect: false }],
    }));
    const served = (random: () => number) => publicQuiz(context, seeded.category.id, 'all', random).questions.find((entry) => entry.id === question.id)!;
    const stored = question.choices.map((choice) => ({ id: choice.id, text: choice.text }));
    // With a random() of 0 Fisher–Yates moves every choice: none stays where the author put it.
    const shuffled = served(() => 0);
    assert.notDeepEqual(shuffled.choices, stored);
    shuffled.choices.forEach((choice, index) => assert.notEqual(choice.id, stored[index].id));
    assert.deepEqual([...shuffled.choices].sort((a, b) => a.id.localeCompare(b.id)), [...stored].sort((a, b) => a.id.localeCompare(b.id)));
    // Different draws give different orders.
    assert.notDeepEqual(served(() => 0).choices, served(() => 0.999).choices);
  });

  it('answers 404 for an unknown or malformed category, and accepts an uppercase ID', async () => {
    for (const id of [randomUUID(), 'not-a-uuid', '1']) {
      const response = await app.inject(`/api/categories/${id}/quiz?length=short`);
      assert.equal(response.statusCode, 404, id);
      assert.equal(response.json().error, 'not_found');
    }
    assert.equal((await app.inject(`/api/categories/${seeded.category.id.toUpperCase()}/quiz?length=short`)).statusCode, 200);
  });

  it('needs a valid length and nothing else in the query string (API-10)', async () => {
    for (const query of ['', '?length=medium', '?length=short&extra=1']) {
      const response = await app.inject(`/api/categories/${seeded.category.id}/quiz${query}`);
      assert.equal(response.statusCode, 400, query);
    }
  });

  it('is public in the OpenAPI document (API-11)', async () => {
    const paths = (await app.inject('/api/openapi.json')).json().paths;
    assert.deepEqual(paths['/api/categories'].get.security, []);
    assert.deepEqual(paths['/api/categories/{id}/quiz'].get.security, []);
  });
});

describe('checking a practice answer on the server (#98)', () => {
  const context = testContext('rateLimits:\n  quizChecks: { max: 30, windowMinutes: 15 }\n');
  let app: FastifyInstance;
  let seeded: Awaited<ReturnType<typeof seedQuiz>>;
  let other: Awaited<ReturnType<typeof seedQuiz>>;
  before(async () => {
    app = buildApp(context);
    await app.ready();
    seeded = await seedQuiz(context, 3);
    other = await seedQuiz(context, 1, { shortName: 'other', name: 'Other' });
  });
  after(async () => { await app.close(); context.close(); });

  const csrf = { 'x-agt-request': '1' };
  const draw = (categoryId = seeded.category.id) => publicQuiz(context, categoryId, 'all');
  const check = (payload: object, headers: Record<string, string> = csrf) => app.inject({ method: 'POST', url: '/api/quiz/check', headers, payload });
  const right = (questionId: string) => getQuestion(context.db, questionId)!.choices.filter((choice) => choice.isCorrect).map((choice) => choice.id);
  /** The other types' answer-key fields, empty for a multiple-choice question (#100). */
  const noKey = { correctOrder: [], correctPairs: [], correctNumber: null, tolerance: null, acceptedAnswers: [], explanation: '', sourceUrl: '' };
  const wrong = (questionId: string) => getQuestion(context.db, questionId)!.choices.filter((choice) => !choice.isCorrect).map((choice) => choice.id);

  it('says whether the answer was right and gives the correct answers, to visitors, writing nothing', async () => {
    const quiz = draw();
    const [first] = quiz.questions;
    const before = totalChanges(context);
    const correct = await check({ attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: right(first.id) } });
    assert.equal(correct.statusCode, 200, correct.body);
    assert.deepEqual(correct.json(), { questionId: first.id, correct: true, correctChoiceIds: right(first.id), ...noKey });
    const incorrect = await check({ attemptToken: quiz.attempt.token, questionId: first.id.toUpperCase(), answer: { choiceIds: wrong(first.id).map((id) => id.toUpperCase()) } });
    assert.deepEqual(incorrect.json(), { questionId: first.id, correct: false, correctChoiceIds: right(first.id), ...noKey });
    // An answer the question does not have, or given twice, is a wrong request (#100).
    for (const choiceIds of [[randomUUID()], [right(first.id)[0], right(first.id)[0]]]) {
      const refused = await check({ attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds } });
      assert.equal(refused.statusCode, 400);
      assert.equal(refused.json().fields[0].field, 'answer.choiceIds');
    }
    const empty = await check({ attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: [] } });
    assert.equal(empty.json().correct, false);
    assert.equal(totalChanges(context), before, 'a check writes nothing (BAK-8)');
  });

  it('needs every correct answer of a multi-answer question and nothing else', async () => {
    const question = await withDataWrite(context.operations, () => insertQuestion(context.db, {
      ...sampleQuestion(seeded.category.id, 'Gas giants?'),
      choices: [{ text: 'Jupiter', isCorrect: true }, { text: 'Mars', isCorrect: false }, { text: 'Saturn', isCorrect: true }],
    }));
    const quiz = draw();
    const [jupiter, mars, saturn] = question.choices.map((choice) => choice.id);
    const result = async (choiceIds: string[]) => (await check({ attemptToken: quiz.attempt.token, questionId: question.id, answer: { choiceIds } })).json();
    assert.equal((await result([jupiter])).correct, false);
    assert.equal((await result([jupiter, saturn, mars])).correct, false);
    const full = await result([saturn, jupiter]);
    assert.equal(full.correct, true);
    assert.deepEqual([...full.correctChoiceIds].sort(), [jupiter, saturn].sort());
  });

  it('needs the CSRF header and a token this server signed that has not expired', async () => {
    const quiz = draw();
    const [first] = quiz.questions;
    const body = { attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: right(first.id) } };
    const withoutHeader = await check(body, {});
    assert.equal(withoutHeader.statusCode, 403);
    assert.equal(withoutHeader.json().error, 'csrf');
    const [version, payload, signature] = quiz.attempt.token.split('.');
    for (const attemptToken of ['', 'nonsense', `${version}.${payload}.${signature.slice(0, -2)}AA`, `v0.${payload}.${signature}`]) {
      const response = await check({ ...body, attemptToken });
      assert.equal(response.statusCode, 400, attemptToken);
      assert.deepEqual([response.json().error, response.json().params?.reason], ['attempt_invalid', 'invalid']);
    }
    assert.throws(
      () => checkAnswer(context, body, new Date(Date.now() + ATTEMPT_TTL_MS + 60_000)),
      (error: { statusCode: number; error: string; params: { reason: string } }) => error.statusCode === 400 && error.error === 'attempt_invalid' && error.params.reason === 'expired',
    );
  });

  it('refuses questions of another category, unknown questions and questions no longer approved', async () => {
    const quiz = draw();
    const foreign = other.questions[0];
    for (const questionId of [foreign.id, seeded.hidden[1].id, randomUUID(), 'not-a-uuid']) {
      const response = await check({ attemptToken: quiz.attempt.token, questionId, answer: { choiceIds: [] } });
      assert.equal(response.statusCode, 404, questionId);
      assert.equal(response.json().error, 'not_found');
    }
    const [first] = quiz.questions;
    await withDataWrite(context.operations, () => context.db.connection.prepare("UPDATE questions SET status = 'pending' WHERE id = ?").run(first.id));
    try {
      const unapproved = await check({ attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: right(first.id) } });
      assert.equal(unapproved.statusCode, 404, 'unapproved since the draw');
    } finally {
      await withDataWrite(context.operations, () => context.db.connection.prepare("UPDATE questions SET status = 'approved' WHERE id = ?").run(first.id));
    }
  });

  it('accepts only the declared body (API-10)', async () => {
    const quiz = draw();
    const [first] = quiz.questions;
    for (const payload of [
      { attemptToken: quiz.attempt.token, questionId: first.id },
      { attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: [] }, extra: 1 },
      { attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: [], color: 'red' } },
      { attemptToken: quiz.attempt.token, questionId: first.id, answer: { text: 'Jupiter' } },
      { attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: Array.from({ length: 5 }, () => randomUUID()) } },
    ]) assert.equal((await check(payload)).statusCode, 400, JSON.stringify(payload));
  });

  it('audits each check with its question, never the answer (LOG-11, LOG-14)', async () => {
    const quiz = draw();
    const [first] = quiz.questions;
    await check({ attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: right(first.id) } });
    const entry = context.logs.listAudit({}, null, 500).find((candidate) => candidate.action === 'checkQuizAnswer' && candidate.targetId === first.id)!;
    assert.equal(entry.actorType, 'anonymous');
    assert.equal(entry.targetType, 'question');
    assert.doesNotMatch(JSON.stringify(entry), new RegExp(right(first.id)[0]));
    assert.doesNotMatch(JSON.stringify(entry), new RegExp(quiz.attempt.token.split('.')[2]));
  });

  it('is rate limited per client address by rateLimits.quizChecks (SEC-7)', async () => {
    const quiz = draw();
    const [first] = quiz.questions;
    let response;
    for (let index = 0; index < 40; index += 1) {
      response = await check({ attemptToken: quiz.attempt.token, questionId: first.id, answer: { choiceIds: [] } });
      if (response.statusCode === 429) break;
    }
    assert.equal(response!.statusCode, 429);
    assert.equal(response!.json().error, 'rate_limited');
  });

  it('is public in the OpenAPI document (API-11)', async () => {
    const paths = (await app.inject('/api/openapi.json')).json().paths;
    assert.ok(paths['/api/quiz/check'].post);
  });
});

describe('every question type in storage, the draw and the check (#100)', () => {
  const context = testContext();
  let app: FastifyInstance;
  let categoryId: string;
  before(async () => {
    app = buildApp(context);
    await app.ready();
    categoryId = (await seedQuiz(context, 0)).category.id;
  });
  after(async () => { await app.close(); context.close(); });

  const empty = { choices: [], isTrue: null, numeric: null, acceptedAnswers: [], items: [], pairs: [] };
  const contents: Record<string, QuestionContentFields> = {
    choice: { ...empty, type: 'choice', choices: [{ text: 'Jupiter', isCorrect: true }, { text: 'Mars', isCorrect: false }] },
    true_false: { ...empty, type: 'true_false', isTrue: false },
    numeric: { ...empty, type: 'numeric', numeric: { answer: 9.8, tolerance: 0.1, unit: 'm/s²' } },
    short_answer: { ...empty, type: 'short_answer', acceptedAnswers: ['Atlas', 'The Atlas'] },
    fill_blank: { ...empty, type: 'fill_blank', acceptedAnswers: ['Atlas'] },
    ordering: { ...empty, type: 'ordering', items: ['First', 'Second', 'Third', 'Fourth'] },
    matching: { ...empty, type: 'matching', pairs: [{ left: 'Gek', right: 'Traders' }, { left: 'Korvax', right: 'Scientists' }, { left: 'Vy’keen', right: 'Warriors' }] },
  };
  const store = (content: QuestionContentFields, prompt: string = content.type) => withDataWrite(context.operations, () => insertQuestion(context.db, {
    ...sampleQuestion(categoryId, content.type === 'fill_blank' ? 'The ___ guides you.' : prompt), ...content,
  }));
  const csrf = { 'x-agt-request': '1' };
  const check = (token: string, questionId: string, answer: object) => app.inject({ method: 'POST', url: '/api/quiz/check', headers: csrf, payload: { attemptToken: token, questionId, answer } });

  it('stores and reads back the content of every type', async () => {
    for (const content of Object.values(contents)) {
      const stored = await store(content, `Round trip ${content.type}`);
      assert.equal(stored.type, content.type);
      assert.deepEqual(contentOf(stored), content, content.type);
      assert.deepEqual(contentOf(getQuestion(context.db, stored.id)!), content);
    }
    // Replacing a question may change its type: the old content goes.
    const question = await store(contents.matching, 'Becomes numeric');
    const replaced = await withDataWrite(context.operations, () => replaceQuestion(context.db, question.id, 1, {
      categoryId, prompt: 'Becomes numeric', authorCredit: null, ...contents.numeric,
    }, 'approved', randomUUID()));
    assert.ok(replaced);
    assert.deepEqual(contentOf(getQuestion(context.db, question.id)!), contents.numeric);
    assert.deepEqual(getQuestion(context.db, question.id)!.matches, []);
  });

  it('draws every type without its answer key', async () => {
    const quiz = publicQuiz(context, categoryId, 'all');
    const body = JSON.stringify(quiz);
    // Both sides of a Matching question are shown; which goes with which is not.
    for (const secret of ['isCorrect', 'pairKey', 'correct', '"Atlas"', 'The Atlas', '9.8', 'tolerance', 'isTrue']) {
      assert.ok(!body.includes(secret), `${secret} must not be public`);
    }
    const byType = (type: string) => quiz.questions.find((question) => question.type === type)!;
    assert.deepEqual(byType('true_false').choices.map((choice) => choice.text), ['True', 'False']);
    assert.equal(byType('numeric').unit, 'm/s²');
    assert.deepEqual(byType('numeric').choices, []);
    assert.deepEqual(byType('short_answer').choices, []);
    assert.deepEqual(byType('fill_blank').choices, []);
    assert.equal(byType('matching').choices.length, 3);
    assert.deepEqual(byType('matching').matches.map((item) => item.text).sort(), ['Scientists', 'Traders', 'Warriors']);
    for (const question of quiz.questions) assert.equal(question.multiAnswer, false);
    // Over the HTTP route too: only the declared fields leave the server.
    const response = await app.inject({ method: 'GET', url: `/api/categories/${categoryId}/quiz?length=all` });
    for (const question of response.json().questions) {
      assert.deepEqual(Object.keys(question).sort(), ['authorCredit', 'choices', 'id', 'image', 'matches', 'multiAnswer', 'prompt', 'type', 'unit']);
    }
  });

  it('never draws the items of an Ordering question already in order, and shuffles both sides of a Matching question', () => {
    const ordering = approvedQuestions(context.db, categoryId).find((question) => question.type === 'ordering')!;
    const matching = approvedQuestions(context.db, categoryId).find((question) => question.type === 'matching')!;
    const inOrder = ordering.choices.map((item) => item.id);
    // A "random" source that leaves everything where it is: the draw still moves the items.
    const identity = () => 0.999999;
    for (const random of [identity, Math.random]) {
      for (let round = 0; round < 50; round += 1) {
        const drawn = publicQuiz(context, categoryId, 'all', random).questions.find((question) => question.id === ordering.id)!;
        assert.notDeepEqual(drawn.choices.map((item) => item.id), inOrder);
        assert.deepEqual(drawn.choices.map((item) => item.id).sort(), [...inOrder].sort());
      }
    }
    const lefts = new Set<string>();
    const rights = new Set<string>();
    for (let round = 0; round < 50; round += 1) {
      const drawn = publicQuiz(context, categoryId, 'all').questions.find((question) => question.id === matching.id)!;
      lefts.add(drawn.choices.map((item) => item.id).join());
      rights.add(drawn.matches.map((item) => item.id).join());
    }
    assert.ok(lefts.size > 1 && rights.size > 1, 'both sides are shuffled');
  });

  it('checks the answer of every type and returns its correct answer', async () => {
    const quiz = publicQuiz(context, categoryId, 'all');
    const token = quiz.attempt.token;
    const stored = (type: string) => getQuestion(context.db, quiz.questions.find((question) => question.type === type)!.id)!;

    const trueFalse = stored('true_false');
    const falseId = trueFalse.choices[1].id;
    assert.deepEqual((await check(token, trueFalse.id, { choiceIds: [falseId] })).json(), {
      questionId: trueFalse.id, correct: true, correctChoiceIds: [falseId], correctOrder: [], correctPairs: [], correctNumber: null, tolerance: null, acceptedAnswers: [],
      explanation: '', sourceUrl: '',
    });

    const numeric = stored('numeric');
    assert.equal((await check(token, numeric.id, { number: 9.75 })).json().correct, true);
    const far = (await check(token, numeric.id, { number: 10 })).json();
    assert.equal(far.correct, false);
    assert.equal(far.correctNumber, 9.8);
    assert.equal(far.tolerance, 0.1);

    const short = stored('short_answer');
    assert.equal((await check(token, short.id, { text: ' the atlas ' })).json().correct, true);
    assert.deepEqual((await check(token, short.id, { text: 'Gek' })).json().acceptedAnswers, ['Atlas', 'The Atlas']);

    const ordering = stored('ordering');
    const order = ordering.choices.map((item) => item.id);
    assert.equal((await check(token, ordering.id, { order })).json().correct, true);
    const reversed = (await check(token, ordering.id, { order: [...order].reverse() })).json();
    assert.equal(reversed.correct, false);
    assert.deepEqual(reversed.correctOrder, order);

    const matching = stored('matching');
    const pairs = matching.choices.map((left) => ({ leftId: left.id, rightId: matching.matches.find((right) => right.pairKey === left.pairKey)!.id }));
    assert.equal((await check(token, matching.id, { pairs })).json().correct, true);
    const swapped = [{ ...pairs[0], rightId: pairs[1].rightId }, { ...pairs[1], rightId: pairs[0].rightId }, pairs[2]];
    const mismatched = (await check(token, matching.id, { pairs: swapped })).json();
    assert.equal(mismatched.correct, false);
    assert.deepEqual(mismatched.correctPairs, pairs);
  });

  it('refuses another type\'s answer field and items the question does not have', async () => {
    const quiz = publicQuiz(context, categoryId, 'all');
    const token = quiz.attempt.token;
    const of = (type: string) => quiz.questions.find((question) => question.type === type)!.id;
    const refusals: [string, object, string][] = [
      [of('numeric'), { text: '9.8' }, 'answer.text'],
      [of('short_answer'), { number: 1 }, 'answer.number'],
      [of('ordering'), { order: [randomUUID(), randomUUID(), randomUUID(), randomUUID()] }, 'answer.order'],
      [of('matching'), { pairs: [{ leftId: randomUUID(), rightId: randomUUID() }] }, 'answer.pairs'],
      [of('choice'), { pairs: [] }, 'answer.pairs'],
    ];
    for (const [questionId, answer, field] of refusals) {
      const response = await check(token, questionId, answer);
      assert.equal(response.statusCode, 400, field);
      assert.equal(response.json().error, 'validation_failed');
      assert.equal(response.json().fields[0].field, field);
    }
    // Wrong JSON types fail the schema first (API-10).
    for (const answer of [{ number: '9.8' }, { text: 5 }, { order: 'a' }, { pairs: [{ leftId: 'a' }] }, { colour: 'red' }]) {
      assert.equal((await check(token, of('numeric'), answer)).statusCode, 400);
    }
  });
});

describe('categories and questions in backups (BAK-2, BAK-3)', () => {
  const context = testContext('', { file: true });
  let app: FastifyInstance;
  before(async () => { app = buildApp(context); await app.ready(); });
  after(async () => { await app.close(); context.close(); });

  it('backs them up, and the preview counts them', async () => {
    await seedQuiz(context, 2);
    const cookie = await adminCookie(context);
    const backup = await app.inject({ url: '/api/admin/backup', headers: { cookie } });
    assert.equal(backup.statusCode, 200);
    const boundary = 'quiz-test-boundary';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="action"\r\n\r\npreview\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="backup"; filename="b.zip"\r\nContent-Type: application/zip\r\n\r\n`),
      backup.rawPayload,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const preview = await app.inject({
      method: 'POST', url: '/api/admin/restore', payload,
      headers: { cookie, 'x-agt-request': '1', 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    assert.equal(preview.statusCode, 200, preview.body);
    assert.deepEqual(preview.json().counts, { categories: 1, questions: 5, members: 0, images: 0, admin: 1, settings: 0 });
  });
});

describe('explanations come with the check, never with the draw (#106)', () => {
  const context = testContext();
  let app: FastifyInstance;
  let categoryId: string;
  let explained: string;
  let plain: string;
  const explanation = '**Jupiter** is the largest.\n\n<script>alert(1)</script>';
  before(async () => {
    app = buildApp(context);
    await app.ready();
    ({ id: categoryId } = await withDataWrite(context.operations, () => insertCategory(context.db, { shortName: 'explain', name: 'Explain', description: 'd', priority: 0 })));
    explained = (await withDataWrite(context.operations, () => insertQuestion(context.db, {
      ...sampleQuestion(categoryId, 'Largest planet?'), explanation, sourceUrl: 'https://example.org/jupiter',
    }))).id;
    plain = (await withDataWrite(context.operations, () => insertQuestion(context.db, sampleQuestion(categoryId, 'Smallest planet?')))).id;
  });
  after(async () => { await app.close(); context.close(); });

  it('stores the explanation exactly as written, and none by default', () => {
    assert.equal(getQuestion(context.db, explained)!.explanation, explanation);
    assert.equal(getQuestion(context.db, explained)!.sourceUrl, 'https://example.org/jupiter');
    assert.deepEqual([getQuestion(context.db, plain)!.explanation, getQuestion(context.db, plain)!.sourceUrl], ['', '']);
  });

  it('leaves both out of the drawn quiz and returns them with the check of the answer', async () => {
    const drawn = await app.inject(`/api/categories/${categoryId}/quiz?length=all`);
    assert.equal(drawn.statusCode, 200);
    assert.equal(drawn.body.includes('Jupiter is') || drawn.body.includes('example.org') || drawn.body.includes('explanation'), false);
    const token = drawn.json().attempt.token as string;
    const answer = { choiceIds: getQuestion(context.db, explained)!.choices.filter((choice) => !choice.isCorrect).map((choice) => choice.id) };
    const checked = await app.inject({ method: 'POST', url: '/api/quiz/check', headers: { 'x-agt-request': '1' }, payload: { attemptToken: token, questionId: explained, answer } });
    assert.equal(checked.statusCode, 200, checked.body);
    assert.equal(checked.json().correct, false, 'a wrong answer gets the explanation too');
    assert.equal(checked.json().explanation, explanation);
    assert.equal(checked.json().sourceUrl, 'https://example.org/jupiter');
    const none = await app.inject({ method: 'POST', url: '/api/quiz/check', headers: { 'x-agt-request': '1' }, payload: { attemptToken: token, questionId: plain, answer: { choiceIds: [] } } });
    assert.deepEqual([none.json().explanation, none.json().sourceUrl], ['', '']);
  });
});
