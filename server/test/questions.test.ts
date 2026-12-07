import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { AdminMember, MemberQuestion } from '../../src/lib/api.js';
import type { QuestionStatus } from '../../src/lib/validation.js';
import { buildApp } from '../app.js';
import { withDataWrite } from '../dataWrite.js';
import { publicQuiz } from '../quizRoutes.js';
import { insertCategory } from '../repository/categories.js';
import { getQuestion, insertQuestion } from '../repository/questions.js';
import { createMember, memberCookie, sampleQuestion, testContext } from './helpers.js';

/** Question authoring and review (#19): the role × action × status rules, concurrency, notices and the audit log. */

const csrf = { 'x-agt-request': '1' };
const statuses: QuestionStatus[] = ['draft', 'pending', 'approved', 'rejected'];
type Action = 'read' | 'edit' | 'delete' | 'submit' | 'approve' | 'reject' | 'unpublish';
const actions: Action[] = ['read', 'edit', 'delete', 'submit', 'approve', 'reject', 'unpublish'];

const body = (categoryId: string, prompt: string, extra: Record<string, unknown> = {}) => ({
  categoryId,
  prompt,
  choices: [{ text: 'Right', isCorrect: true }, { text: 'Wrong', isCorrect: false }],
  // #106: without one, every save would carry the explanation notice.
  explanation: 'Because it is.',
  ...extra,
});

describe('question authoring and review', () => {
  const context = testContext();
  let app: FastifyInstance;
  let categoryId: string;
  let otherCategoryId: string;
  const members: Record<'player' | 'author' | 'editor' | 'moderator', { member: AdminMember; cookie: string }> = {} as never;

  before(async () => {
    app = buildApp(context);
    await app.ready();
    ({ id: categoryId } = await withDataWrite(context.operations, () => insertCategory(context.db, { shortName: 'space', name: 'Space', description: 'd', priority: 0 })));
    ({ id: otherCategoryId } = await withDataWrite(context.operations, () => insertCategory(context.db, { shortName: 'bio', name: 'Biology', description: 'd', priority: 0 })));
    for (const [key, role] of [['player', 'Player'], ['author', 'Editor'], ['editor', 'Editor'], ['moderator', 'Moderator']] as const) {
      const member = await createMember(context, `q.${key}`, role);
      members[key] = { member, cookie: await memberCookie(context, `q.${key}`) };
    }
  });
  after(async () => { await app.close(); context.close(); });

  let count = 0;
  /** A question the author wrote, with `status`. */
  const seed = (status: QuestionStatus, createdBy = members.author.member.id) => withDataWrite(context.operations, () => {
    count += 1;
    return insertQuestion(context.db, sampleQuestion(categoryId, `Seeded question ${count}`, { status, createdBy, reviewNote: status === 'rejected' ? 'Needs a source.' : '' }));
  });

  const as = (key: keyof typeof members, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => app.inject({
    method,
    url,
    headers: { cookie: members[key].cookie, ...(method === 'GET' ? {} : csrf) },
    ...(payload ? { payload } : {}),
  });

  async function act(key: keyof typeof members, action: Action, id: string, version: number) {
    const url = `/api/member/questions/${id}`;
    switch (action) {
      case 'read': return as(key, 'GET', url);
      case 'edit': return as(key, 'PUT', url, body(categoryId, `Changed ${id}`, { version }));
      case 'delete': return as(key, 'DELETE', `${url}?version=${version}`);
      case 'reject': return as(key, 'POST', `${url}/reject`, { version, reviewNote: 'Not quite.' });
      default: return as(key, 'POST', `${url}/${action}`, { version });
    }
  }

  // The rules, written out by hand: what each member gets for each action on the author's question in each status.
  const ok = (action: Action) => (action === 'delete' ? 204 : 200);
  function expected(key: keyof typeof members, action: Action, status: QuestionStatus): number {
    if (key === 'player') return 403;
    if (key === 'editor') return 404;
    const from: Record<Exclude<Action, 'read'>, QuestionStatus[]> = {
      edit: statuses, delete: statuses, submit: ['draft', 'rejected'], approve: ['pending'], reject: ['pending'], unpublish: ['approved'],
    };
    if (action === 'read') return 200;
    if (key === 'author') {
      if (action === 'approve' || action === 'reject' || action === 'unpublish' || status === 'approved') return 403;
    }
    return from[action].includes(status) ? ok(action) : 409;
  }

  it('applies the rules for every role, action and status (#19)', async () => {
    for (const key of ['player', 'author', 'editor', 'moderator'] as const) {
      for (const status of statuses) {
        for (const action of actions) {
          const question = await seed(status);
          const response = await act(key, action, question.id, question.version);
          const want = expected(key, action, status);
          assert.equal(response.statusCode, want, `${key} ${action} ${status}: ${response.body}`);
          const stored = getQuestion(context.db, question.id);
          if (want >= 400) {
            assert.deepEqual(stored, question, `${key} ${action} ${status} changes nothing`);
            assert.equal(response.json().error, { 403: 'forbidden', 404: 'not_found', 409: 'conflict' }[want]);
          } else if (action === 'delete') {
            assert.equal(stored, null);
          } else if (action !== 'read') {
            const after = { edit: status === 'rejected' ? 'draft' : status, submit: 'pending', approve: 'approved', reject: 'rejected', unpublish: 'draft' }[action];
            assert.equal(stored!.status, after, `${key} ${action} ${status}`);
            assert.equal(stored!.version, question.version + 1);
            assert.equal(stored!.modifiedBy, members[key].member.id);
          }
        }
      }
    }
  });

  it('refuses a member without the CSRF header, and a visitor or the Admin cookie', async () => {
    const question = await seed('draft');
    const noCsrf = await app.inject({ method: 'POST', url: `/api/member/questions/${question.id}/submit`, headers: { cookie: members.author.cookie }, payload: { version: 1 } });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(noCsrf.json().error, 'csrf');
    const visitor = await app.inject({ url: '/api/member/questions' });
    assert.equal(visitor.statusCode, 401);
    assert.equal((await as('player', 'GET', '/api/member/questions')).statusCode, 403);
    assert.equal((await as('player', 'POST', '/api/member/questions', body(categoryId, 'Players cannot write?'))).statusCode, 403);
    assert.equal((await as('player', 'GET', '/api/member/question-counts')).statusCode, 403);
    assert.equal((await as('author', 'GET', '/api/member/questions/not-an-id')).statusCode, 404);
  });

  it('creates drafts with the author\'s display name as credit, which only Moderators can change', async () => {
    const created = await as('author', 'POST', '/api/member/questions', body(categoryId, '  Which planet has rings?  '));
    assert.equal(created.statusCode, 201);
    const { question, notices } = created.json() as { question: MemberQuestion; notices: unknown[] };
    assert.equal(question.status, 'draft');
    assert.equal(question.prompt, 'Which planet has rings?');
    assert.equal(question.authorCredit, 'Display q.author');
    assert.equal(question.createdBy, members.author.member.id);
    assert.equal(question.createdByName, 'Display q.author');
    assert.equal(question.version, 1);
    assert.deepEqual(notices, []);

    const same = await as('author', 'POST', '/api/member/questions', body(categoryId, 'Second?', { authorCredit: 'display Q.AUTHOR' }));
    assert.equal(same.statusCode, 201);
    assert.equal(same.json().question.authorCredit, 'Display q.author');
    const other = await as('author', 'POST', '/api/member/questions', body(categoryId, 'Third?', { authorCredit: 'Someone else' }));
    assert.equal(other.statusCode, 400);
    assert.deepEqual(other.json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [['authorCredit', 'not_allowed']]);
    const changed = await as('author', 'PUT', `/api/member/questions/${question.id}`, body(categoryId, 'Which planet has rings?', { version: 1, authorCredit: null }));
    assert.equal(changed.statusCode, 400);

    const moderated = await as('moderator', 'POST', '/api/member/questions', body(categoryId, 'Credited?', { authorCredit: 'Traveller Ada' }));
    assert.equal(moderated.json().question.authorCredit, 'Traveller Ada');
    const kept = await as('moderator', 'PUT', `/api/member/questions/${question.id}`, body(otherCategoryId, 'Which planet has rings?', { version: 1 }));
    assert.equal(kept.statusCode, 200);
    assert.equal(kept.json().question.authorCredit, 'Display q.author');
    const cleared = await as('moderator', 'PUT', `/api/member/questions/${question.id}`, body(otherCategoryId, 'Which planet has rings?', { version: 2, authorCredit: '' }));
    assert.equal(cleared.json().question.authorCredit, null);
  });

  it('checks questions with the shared validators, and gives notices for long and repeated prompts (API-2)', async () => {
    const invalid = await as('author', 'POST', '/api/member/questions', {
      categoryId: '00000000-0000-4000-8000-000000000000', prompt: ' ', choices: [{ text: 'Same', isCorrect: false }, { text: 'same', isCorrect: false }],
    });
    assert.equal(invalid.statusCode, 400);
    assert.deepEqual(invalid.json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [
      ['categoryId', 'not_allowed'], ['prompt', 'required'], ['choices.1', 'duplicate'], ['choices', 'correct_choice_required'],
    ]);
    const shape = await as('author', 'POST', '/api/member/questions', { ...body(categoryId, 'Q?'), status: 'approved' });
    assert.equal(shape.statusCode, 400);
    assert.deepEqual(shape.json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [['status', 'not_allowed']]);

    const long = 'Which of these is the largest moon of the planet Saturn in our own solar system today?';
    await as('author', 'POST', '/api/member/questions', body(categoryId, 'Is Titan large?'));
    const noticed = await as('editor', 'POST', '/api/member/questions', body(categoryId, 'is titan LARGE?'));
    assert.deepEqual(noticed.json().notices.map((notice: { field: string; code: string }) => [notice.field, notice.code]), [['prompt', 'duplicate']]);
    const wordy = await as('editor', 'POST', '/api/member/questions', body(otherCategoryId, long));
    assert.equal(wordy.statusCode, 201);
    assert.deepEqual(wordy.json().notices.map((notice: { field: string; code: string; params: object }) => [notice.field, notice.code, notice.params]), [['prompt', 'too_many_words', { max: 15, count: 17 }]]);
    // A question is not its own duplicate.
    const { question } = wordy.json() as { question: MemberQuestion };
    const replaced = await as('editor', 'PUT', `/api/member/questions/${question.id}`, body(otherCategoryId, 'Is Titan the largest?', { version: 1 }));
    assert.deepEqual(replaced.json().notices, []);
  });

  it('writes every type, refuses the fields of another, and reads every type with its content (#100)', async () => {
    const pairs = (response: { json(): { fields: { field: string; code: string }[] } }) => response.json().fields.map((field) => [field.field, field.code]);
    const created = await as('author', 'POST', '/api/member/questions', body(categoryId, 'Typed?', { type: 'choice' }));
    assert.equal(created.statusCode, 201);
    const question = created.json().question as MemberQuestion;
    assert.equal(question.type, 'choice');
    assert.deepEqual([question.isTrue, question.numeric, question.acceptedAnswers, question.items, question.pairs], [null, null, [], [], []]);
    const mixed = await as('author', 'POST', '/api/member/questions', body(categoryId, 'Mixed?', { isTrue: false }));
    assert.deepEqual(pairs(mixed), [['isTrue', 'not_allowed']]);
    assert.equal((await as('author', 'POST', '/api/member/questions', body(categoryId, 'Unknown?', { type: 'essay' }))).statusCode, 400);
    // A stored question of another type reads back with its content, and no answer choices.
    const numeric = await withDataWrite(context.operations, () => insertQuestion(context.db, sampleQuestion(categoryId, 'Gravity?', {
      createdBy: members.author.member.id, status: 'draft', choices: [], type: 'numeric', numeric: { answer: 9.8, tolerance: 0.1, unit: 'm/s²' },
    })));
    const read = (await as('author', 'GET', `/api/member/questions/${numeric.id}`)).json() as MemberQuestion;
    assert.equal(read.type, 'numeric');
    assert.deepEqual(read.numeric, { answer: 9.8, tolerance: 0.1, unit: 'm/s²' });
    assert.deepEqual(read.choices, []);
  });

  it('writes, approves and plays True/False and Numeric questions, and switches a question\'s type (#101)', async () => {
    const pairs = (response: { json(): { fields: { field: string; code: string }[] } }) => response.json().fields.map((field) => [field.field, field.code]);
    const typed = { categoryId: otherCategoryId };
    const trueFalse = await as('author', 'POST', '/api/member/questions', { ...typed, prompt: 'Atlas is a star?', type: 'true_false', isTrue: false });
    assert.equal(trueFalse.statusCode, 201, trueFalse.body);
    const tf = trueFalse.json().question as MemberQuestion;
    assert.deepEqual([tf.type, tf.isTrue, tf.choices, tf.numeric], ['true_false', false, [], null]);
    const numericResponse = await as('author', 'POST', '/api/member/questions', {
      ...typed, prompt: 'Gravity on Earth?', type: 'numeric', numeric: { answer: 9.8, tolerance: 0.1, unit: ' m/s² ' },
    });
    assert.equal(numericResponse.statusCode, 201, numericResponse.body);
    const numeric = numericResponse.json().question as MemberQuestion;
    assert.deepEqual(numeric.numeric, { answer: 9.8, tolerance: 0.1, unit: 'm/s²' });
    // The shared validators per type, and no fields of another type.
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { ...typed, prompt: 'Missing?', type: 'true_false' })), [['isTrue', 'required']]);
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { ...typed, prompt: 'Range?', type: 'numeric', numeric: { answer: 1, tolerance: -1, unit: '' } })), [['numeric.tolerance', 'out_of_range']]);
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { ...typed, prompt: 'Both?', type: 'true_false', isTrue: true, numeric: { answer: 1, tolerance: 0, unit: '' } })), [['numeric', 'not_allowed']]);

    for (const question of [tf, numeric]) {
      const submitted = await as('author', 'POST', `/api/member/questions/${question.id}/submit`, { version: 1 });
      assert.equal(submitted.statusCode, 200);
      assert.equal((await as('moderator', 'POST', `/api/member/questions/${question.id}/approve`, { version: 2 })).statusCode, 200);
    }
    const quiz = publicQuiz(context, otherCategoryId, 'all');
    const drawnTf = quiz.questions.find((question) => question.id === tf.id)!;
    const drawnNumeric = quiz.questions.find((question) => question.id === numeric.id)!;
    assert.deepEqual(drawnTf.choices.map((choice) => choice.text), ['True', 'False']);
    assert.equal(drawnNumeric.unit, 'm/s²');
    const check = (questionId: string, answer: object) => app.inject({
      method: 'POST', url: '/api/quiz/check', headers: csrf, payload: { attemptToken: quiz.attempt.token, questionId, answer },
    });
    const falseId = drawnTf.choices[1].id;
    assert.equal((await check(tf.id, { choiceIds: [falseId] })).json().correct, true);
    assert.equal((await check(tf.id, { choiceIds: [drawnTf.choices[0].id] })).json().correct, false);
    assert.equal((await check(numeric.id, { number: 9.9 })).json().correct, true);
    assert.equal((await check(numeric.id, { number: 9.95 })).json().correct, false);

    // A Moderator changes the True/False question into a Numeric one: its True and False rows go.
    const changed = await as('moderator', 'PUT', `/api/member/questions/${tf.id}`, {
      ...typed, prompt: 'How many moons?', type: 'numeric', numeric: { answer: 2, tolerance: 0, unit: '' }, version: 3,
    });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.deepEqual([changed.json().question.type, changed.json().question.isTrue, changed.json().question.numeric], ['numeric', null, { answer: 2, tolerance: 0, unit: '' }]);
    assert.deepEqual(getQuestion(context.db, tf.id)!.choices, []);
  });

  it('writes, approves and plays Short answer and Fill in the blank questions by the matching rules (#102)', async () => {
    const pairs = (response: { json(): { fields: { field: string; code: string }[] } }) => response.json().fields.map((field) => [field.field, field.code]);
    const typed = { categoryId: otherCategoryId };
    const shortResponse = await as('author', 'POST', '/api/member/questions', {
      ...typed, prompt: 'Which race built the Atlas Interfaces?', type: 'short_answer', acceptedAnswers: [' The Atlas ', 'Korvax'],
    });
    assert.equal(shortResponse.statusCode, 201, shortResponse.body);
    const short = shortResponse.json().question as MemberQuestion;
    assert.deepEqual([short.type, short.acceptedAnswers, short.choices], ['short_answer', ['The Atlas', 'Korvax'], []]);
    const blankResponse = await as('author', 'POST', '/api/member/questions', {
      ...typed, prompt: 'The ___ guides every Traveller.', type: 'fill_blank', acceptedAnswers: ['Space Anomaly'],
    });
    assert.equal(blankResponse.statusCode, 201, blankResponse.body);
    const blank = blankResponse.json().question as MemberQuestion;

    // The shared validators: answers that compare the same, an answer without letters, and the one blank.
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { ...typed, prompt: 'Same?', type: 'short_answer', acceptedAnswers: ['Vy’keen', "vy'keen"] })), [['acceptedAnswers.1', 'duplicate']]);
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { ...typed, prompt: 'Empty?', type: 'short_answer', acceptedAnswers: ['?!'] })), [['acceptedAnswers.0', 'invalid_format']]);
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { ...typed, prompt: 'No blank here.', type: 'fill_blank', acceptedAnswers: ['Atlas'] })), [['prompt', 'invalid_format']]);

    for (const question of [short, blank]) {
      assert.equal((await as('author', 'POST', `/api/member/questions/${question.id}/submit`, { version: 1 })).statusCode, 200);
      assert.equal((await as('moderator', 'POST', `/api/member/questions/${question.id}/approve`, { version: 2 })).statusCode, 200);
    }
    const quiz = publicQuiz(context, otherCategoryId, 'all');
    for (const question of [short, blank]) {
      const drawn = quiz.questions.find((candidate) => candidate.id === question.id)!;
      assert.deepEqual(drawn.choices, [], 'no accepted answers before answering');
      assert.equal(drawn.type, question.type);
    }
    const check = (questionId: string, text: string) => app.inject({
      method: 'POST', url: '/api/quiz/check', headers: csrf, payload: { attemptToken: quiz.attempt.token, questionId, answer: { text } },
    });
    for (const [text, correct] of [['atlas', true], ['The  ATLAS!', true], ['Korvex', true], ['Gek', false], ['Atlantis', false]] as const) {
      const response = await check(short.id, text);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().correct, correct, text);
      assert.deepEqual(response.json().acceptedAnswers, ['The Atlas', 'Korvax']);
    }
    assert.equal((await check(blank.id, 'space anomoly')).json().correct, true, 'one typo in 12 letters');
    assert.equal((await check(blank.id, 'spice anomoly')).json().correct, true, 'two typos from 10 letters');
    assert.equal((await check(blank.id, 'spice anomolies')).json().correct, false);
  });

  it('writes, approves and plays Ordering questions, never drawn already in order (#103)', async () => {
    const pairs = (response: { json(): { fields: { field: string; code: string }[] } }) => response.json().fields.map((field) => [field.field, field.code]);
    const items = ['Big Bang', 'First stars', 'Milky Way', 'Sun', 'Earth'];
    const response = await as('author', 'POST', '/api/member/questions', { categoryId: otherCategoryId, prompt: 'Oldest first?', type: 'ordering', items: items.map((item) => ` ${item} `) });
    assert.equal(response.statusCode, 201, response.body);
    const question = response.json().question as MemberQuestion;
    assert.deepEqual([question.type, question.items, question.choices], ['ordering', items, []]);
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { categoryId: otherCategoryId, prompt: 'Two?', type: 'ordering', items: ['A', 'B'] })), [['items', 'too_few']]);
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { categoryId: otherCategoryId, prompt: 'Same?', type: 'ordering', items: ['A', 'a', 'C'] })), [['items.1', 'duplicate']]);

    // Changing the order is a change like any other.
    const reordered = await as('author', 'PUT', `/api/member/questions/${question.id}`, { categoryId: otherCategoryId, prompt: 'Oldest first?', type: 'ordering', items, version: 1 });
    assert.equal(reordered.statusCode, 200, reordered.body);
    assert.equal((await as('author', 'POST', `/api/member/questions/${question.id}/submit`, { version: 2 })).statusCode, 200);
    assert.equal((await as('moderator', 'POST', `/api/member/questions/${question.id}/approve`, { version: 3 })).statusCode, 200);
    const read = (await as('author', 'GET', `/api/member/questions/${question.id}`)).json() as MemberQuestion;
    assert.deepEqual(read.items, items);

    for (let draw = 0; draw < 20; draw += 1) {
      const quiz = publicQuiz(context, otherCategoryId, 'all');
      const drawn = quiz.questions.find((candidate) => candidate.id === question.id)!;
      assert.deepEqual(drawn.choices.map((choice) => choice.text).sort(), [...items].sort());
      assert.notDeepEqual(drawn.choices.map((choice) => choice.text), items, 'never drawn in order');
      if (draw > 0) continue;
      const idOf = (text: string) => drawn.choices.find((choice) => choice.text === text)!.id;
      const check = (order: string[]) => app.inject({
        method: 'POST', url: '/api/quiz/check', headers: csrf, payload: { attemptToken: quiz.attempt.token, questionId: question.id, answer: { order } },
      });
      const right = await check(items.map(idOf));
      assert.equal(right.statusCode, 200, right.body);
      assert.equal(right.json().correct, true);
      assert.deepEqual(right.json().correctOrder, items.map(idOf));
      const swapped = [items[1], items[0], ...items.slice(2)].map(idOf);
      assert.equal((await check(swapped)).json().correct, false, 'all or nothing');
      assert.equal((await check(items.slice(1).map(idOf))).statusCode, 400, 'every item, once');
    }
  });

  it('writes, approves and plays Matching questions, both sides shuffled (#104)', async () => {
    const pairs = (response: { json(): { fields: { field: string; code: string }[] } }) => response.json().fields.map((field) => [field.field, field.code]);
    const given = [{ left: 'Gek', right: 'Traders' }, { left: 'Korvax', right: 'Scholars' }, { left: 'Vy’keen', right: 'Warriors' }, { left: 'Atlas', right: 'Guide' }];
    const response = await as('author', 'POST', '/api/member/questions', {
      categoryId: otherCategoryId, prompt: 'Which race is which?', type: 'matching', pairs: given.map(({ left, right }) => ({ left: ` ${left}`, right: `${right} ` })),
    });
    assert.equal(response.statusCode, 201, response.body);
    const question = response.json().question as MemberQuestion;
    assert.deepEqual([question.type, question.pairs, question.choices], ['matching', given, []]);
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', { categoryId: otherCategoryId, prompt: 'Two?', type: 'matching', pairs: given.slice(0, 2) })), [['pairs', 'too_few']]);
    assert.deepEqual(pairs(await as('author', 'POST', '/api/member/questions', {
      categoryId: otherCategoryId, prompt: 'Same?', type: 'matching', pairs: [...given.slice(0, 2), { left: 'gek', right: 'traders' }],
    })), [['pairs.2.left', 'duplicate'], ['pairs.2.right', 'duplicate']]);
    assert.equal((await as('author', 'POST', `/api/member/questions/${question.id}/submit`, { version: 1 })).statusCode, 200);
    assert.equal((await as('moderator', 'POST', `/api/member/questions/${question.id}/approve`, { version: 2 })).statusCode, 200);

    const quiz = publicQuiz(context, otherCategoryId, 'all');
    const drawn = quiz.questions.find((candidate) => candidate.id === question.id)!;
    assert.deepEqual(drawn.choices.map((choice) => choice.text).sort(), given.map((pair) => pair.left).sort());
    assert.deepEqual(drawn.matches.map((match) => match.text).sort(), given.map((pair) => pair.right).sort());
    const leftId = (text: string) => drawn.choices.find((choice) => choice.text === text)!.id;
    const rightId = (text: string) => drawn.matches.find((match) => match.text === text)!.id;
    const check = (answer: { leftId: string; rightId: string }[]) => app.inject({
      method: 'POST', url: '/api/quiz/check', headers: csrf, payload: { attemptToken: quiz.attempt.token, questionId: question.id, answer: { pairs: answer } },
    });
    const right = given.map((pair) => ({ leftId: leftId(pair.left), rightId: rightId(pair.right) }));
    const checked = await check(right);
    assert.equal(checked.statusCode, 200, checked.body);
    assert.equal(checked.json().correct, true);
    assert.deepEqual([...checked.json().correctPairs].sort((a: { leftId: string }, b: { leftId: string }) => a.leftId.localeCompare(b.leftId)), [...right].sort((a, b) => a.leftId.localeCompare(b.leftId)));
    const swapped = [{ ...right[0], rightId: right[1].rightId }, { ...right[1], rightId: right[0].rightId }, ...right.slice(2)];
    assert.equal((await check(swapped)).json().correct, false, 'all or nothing');
    assert.equal((await check([...right.slice(0, 3), { ...right[3], rightId: right[0].rightId }])).statusCode, 400, 'each match once');
  });

  it('requires a review note to reject, shows it to the author, and clears it on approval', async () => {
    const question = await seed('pending');
    const empty = await as('moderator', 'POST', `/api/member/questions/${question.id}/reject`, { version: 1, reviewNote: '  ' });
    assert.equal(empty.statusCode, 400);
    assert.deepEqual(empty.json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [['reviewNote', 'required']]);
    const rejected = await as('moderator', 'POST', `/api/member/questions/${question.id}/reject`, { version: 1, reviewNote: ' Please add a source. ' });
    assert.equal(rejected.json().reviewNote, 'Please add a source.');
    assert.equal((await as('author', 'GET', `/api/member/questions/${question.id}`)).json().reviewNote, 'Please add a source.');
    // The author changes it (a draft again) and submits it; the note stays until it is approved.
    const fixed = await as('author', 'PUT', `/api/member/questions/${question.id}`, body(categoryId, 'Fixed question?', { version: 2 }));
    assert.equal(fixed.json().question.status, 'draft');
    const submitted = await as('author', 'POST', `/api/member/questions/${question.id}/submit`, { version: 3 });
    assert.equal(submitted.json().status, 'pending');
    assert.equal(submitted.json().reviewNote, 'Please add a source.');
    const approved = await as('moderator', 'POST', `/api/member/questions/${question.id}/approve`, { version: 4 });
    assert.equal(approved.json().status, 'approved');
    assert.equal(approved.json().reviewNote, '');
    assert.ok(approved.json().approvedAt);
    const stored = getQuestion(context.db, question.id)!;
    assert.equal(stored.approvedBy, members.moderator.member.id);
  });

  it('puts approved questions in the public quiz and takes unpublished ones out', async () => {
    const created = await as('moderator', 'POST', '/api/member/questions', body(otherCategoryId, 'My own question?'));
    const { id } = created.json().question as MemberQuestion;
    const inQuiz = () => publicQuiz(context, otherCategoryId, 'all').questions.some((question) => question.id === id);
    assert.equal(inQuiz(), false);
    await as('moderator', 'POST', `/api/member/questions/${id}/submit`, { version: 1 });
    // Moderators may approve their own questions.
    assert.equal((await as('moderator', 'POST', `/api/member/questions/${id}/approve`, { version: 2 })).statusCode, 200);
    assert.equal(inQuiz(), true);
    // A Moderator's change keeps it approved.
    const changed = await as('moderator', 'PUT', `/api/member/questions/${id}`, body(otherCategoryId, 'My own question, changed?', { version: 3 }));
    assert.equal(changed.json().question.status, 'approved');
    assert.equal(inQuiz(), true);
    const unpublished = await as('moderator', 'POST', `/api/member/questions/${id}/unpublish`, { version: 4 });
    assert.equal(unpublished.json().status, 'draft');
    assert.equal(unpublished.json().approvedAt, null);
    assert.equal(inQuiz(), false);
  });

  it('answers 409 conflict to every change with an old version, changing nothing', async () => {
    const question = await seed('pending');
    await as('author', 'PUT', `/api/member/questions/${question.id}`, body(categoryId, 'Changed first?', { version: 1 }));
    const fresh = getQuestion(context.db, question.id)!;
    for (const action of ['edit', 'delete', 'approve', 'reject'] as const) {
      const response = await act(action === 'edit' || action === 'delete' ? 'author' : 'moderator', action, question.id, 1);
      assert.equal(response.statusCode, 409, action);
      assert.equal(response.json().error, 'conflict');
      assert.deepEqual(getQuestion(context.db, question.id), fresh);
    }
  });

  it('lists the author\'s own questions to Editors and every question to Moderators, newest first, a page at a time (API-8)', async () => {
    const list = context.db.connection.prepare('DELETE FROM questions');
    await withDataWrite(context.operations, () => list.run());
    const times = ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z'];
    const ids: string[] = [];
    for (const [index, at] of times.entries()) {
      const createdBy = index === 1 ? members.editor.member.id : members.author.member.id;
      const status = index === 2 ? 'pending' : 'draft';
      ids.push((await withDataWrite(context.operations, () => insertQuestion(context.db, sampleQuestion(categoryId, `Listed ${index}`, { status, createdBy, reviewNote: '' }), new Date(at)))).id);
    }
    const page = async (key: keyof typeof members, query = '') => (await as(key, 'GET', `/api/member/questions${query}`)).json() as { items: MemberQuestion[]; nextCursor: string | null };
    assert.deepEqual((await page('author')).items.map((question) => question.id), [ids[2], ids[0]]);
    // Editors never see others' questions, whatever they ask.
    assert.deepEqual((await page('editor', '?mine=false')).items.map((question) => question.id), [ids[1]]);
    assert.deepEqual((await page('moderator')).items.map((question) => question.id), [ids[2], ids[1], ids[0]]);
    assert.deepEqual((await page('moderator', '?mine=true')).items, []);
    assert.deepEqual((await page('moderator', '?status=pending')).items.map((question) => question.id), [ids[2]]);
    assert.deepEqual((await page('moderator', `?categoryId=${otherCategoryId}`)).items, []);
    assert.deepEqual((await page('moderator', '?q=listed%201')).items.map((question) => question.id), [ids[1]]);
    assert.equal((await page('moderator')).items[1].createdByName, 'Display q.editor');

    const first = await page('moderator', '?limit=2');
    assert.equal(first.items.length, 2);
    const second = await page('moderator', `?limit=2&cursor=${first.nextCursor}`);
    assert.deepEqual(second.items.map((question) => question.id), [ids[0]]);
    assert.equal(second.nextCursor, null);
    const bad = await as('moderator', 'GET', '/api/member/questions?cursor=nope');
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error, 'invalid_request');

    assert.deepEqual((await as('author', 'GET', '/api/member/question-counts')).json(), { mine: { draft: 1, pending: 1, approved: 0, rejected: 0 }, reviewQueue: null, openReports: null });
    assert.deepEqual((await as('moderator', 'GET', '/api/member/question-counts')).json(), { mine: { draft: 0, pending: 0, approved: 0, rejected: 0 }, reviewQueue: 1, openReports: 0 });
  });

  it('audits every change by question ID, status and changed field names, never the text (LOG-14)', async () => {
    const created = await as('author', 'POST', '/api/member/questions', body(categoryId, 'Secret prompt text?'));
    const { id } = created.json().question as MemberQuestion;
    await as('author', 'PUT', `/api/member/questions/${id}`, body(categoryId, 'Secret changed text?', { version: 1 }));
    await as('author', 'POST', `/api/member/questions/${id}/submit`, { version: 2 });
    await as('moderator', 'POST', `/api/member/questions/${id}/reject`, { version: 3, reviewNote: 'Secret review note' });
    await as('author', 'DELETE', `/api/member/questions/${id}?version=4`);
    const entries = context.logs.listAudit({}, null, 200).filter((entry) => entry.targetId === id);
    assert.deepEqual(entries.map((entry) => [entry.action, entry.actorType, entry.outcome]).reverse(), [
      ['createQuestion', 'member', 'success'],
      ['replaceQuestion', 'member', 'success'],
      ['submitQuestion', 'member', 'success'],
      ['rejectQuestion', 'member', 'success'],
      ['deleteQuestion', 'member', 'success'],
    ]);
    const replace = entries.find((entry) => entry.action === 'replaceQuestion')!;
    assert.deepEqual(replace.details, { changed: ['prompt'], status: 'draft' });
    assert.deepEqual(entries.find((entry) => entry.action === 'rejectQuestion')!.details, { from: 'pending', status: 'rejected' });
    assert.doesNotMatch(JSON.stringify(entries), /Secret/);
  });

  it('writes, reads, clears and audits an explanation and its source link by name only (#106)', async () => {
    const markdown = '  **Secret explanation**\n\n- with a [link](https://example.org)  ';
    const created = await as('author', 'POST', '/api/member/questions', body(categoryId, 'Explained question?', { explanation: markdown, sourceUrl: ' https://example.org/secret ' }));
    assert.equal(created.statusCode, 201, created.body);
    const { question, notices } = created.json() as { question: MemberQuestion; notices: unknown[] };
    assert.equal(question.explanation, markdown.trimEnd(), 'Markdown is stored as written, less trailing whitespace (SEC-12)');
    assert.equal(question.sourceUrl, 'https://example.org/secret');
    assert.deepEqual(notices, []);
    assert.equal((await as('author', 'GET', `/api/member/questions/${question.id}`)).json().explanation, markdown.trimEnd());

    for (const sourceUrl of ['javascript:alert(1)', 'ftp://example.org', '/relative', 'https:example.org']) {
      const refused = await as('author', 'PUT', `/api/member/questions/${question.id}`, body(categoryId, 'Explained question?', { version: 1, sourceUrl }));
      assert.equal(refused.statusCode, 400, sourceUrl);
      assert.deepEqual(refused.json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [['sourceUrl', 'invalid_url']]);
    }
    const tooLong = await as('author', 'PUT', `/api/member/questions/${question.id}`, body(categoryId, 'Explained question?', { version: 1, explanation: 'x'.repeat(1001) }));
    assert.deepEqual(tooLong.json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [['explanation', 'too_long']]);

    // Left out on a change, both are cleared, and the notice says an explanation helps.
    const { explanation: _left, ...withoutExplanation } = body(categoryId, 'Explained question?', { version: 1 });
    const cleared = await as('author', 'PUT', `/api/member/questions/${question.id}`, withoutExplanation);
    assert.equal(cleared.statusCode, 200, cleared.body);
    assert.deepEqual([cleared.json().question.explanation, cleared.json().question.sourceUrl], ['', '']);
    assert.deepEqual(cleared.json().notices.map((notice: { field: string; code: string }) => [notice.field, notice.code]), [['explanation', 'recommended']]);
    const replace = context.logs.listAudit({}, null, 200).find((entry) => entry.targetId === question.id && entry.action === 'replaceQuestion')!;
    assert.deepEqual(replace.details, { changed: ['explanation', 'sourceUrl'], status: 'draft' });
    assert.doesNotMatch(JSON.stringify(context.logs.listAudit({}, null, 200)), /Secret explanation|example\.org\/secret/);
  });
});
