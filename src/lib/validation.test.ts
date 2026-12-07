import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isUuidV4, roleAtLeast } from './api.js';
import {
  adminUsernameError, categoryErrors, displayNameError, memberUsernameError, normalizeMemberUsername, confirmationError, errorsOf, newPasswordError, normalizeCategory, normalizeQuestion,
  questionErrors, questionNotices, quizLengthsError, requiredError, type CategoryInput, type QuestionInput,
  normalizeReport, reportInputErrors, resolutionNoteError, moveTargetError, playerAnswerError, isWebUrl, codePointCount, explanationText, imageAltError, imageFileError, megabytes,
} from './validation.js';
import type { GradableQuestion } from './grading.js';
import { AVAILABLE_QUESTION_TYPES, QUESTION_TYPES } from './questionTypes.js';

describe('shared validators', () => {
  it('requires a long quiz longer than a short one', () => {
    assert.equal(quizLengthsError(10, 30), null);
    assert.equal(quizLengthsError(10, 11), null);
    assert.deepEqual(quizLengthsError(10, 10), {
      field: 'quiz.longLength', code: 'out_of_range', message: 'quiz.longLength must be greater than quiz.shortLength (10).', params: { min: 11 },
    });
    assert.equal(quizLengthsError(30, 10)?.code, 'out_of_range');
  });

  it('accepts only UUIDv4 IDs (DATA-6, API-5)', () => {
    assert.equal(isUuidV4('3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e'), true);
    assert.equal(isUuidV4('3F2B8C1E-4D5A-4B6C-8D7E-9F0A1B2C3D4E'), true);
    assert.equal(isUuidV4('3f2b8c1e-4d5a-1b6c-8d7e-9f0a1b2c3d4e'), false, 'version 1');
    assert.equal(isUuidV4('3f2b8c1e-4d5a-4b6c-7d7e-9f0a1b2c3d4e'), false, 'wrong variant');
    assert.equal(isUuidV4('not-a-uuid'), false);
    assert.equal(isUuidV4(42), false);
  });

  it('checks the Admin username after trimming, counting code points (AUTH-3)', () => {
    assert.equal(adminUsernameError(' keeper '), null);
    assert.equal(adminUsernameError('   ')?.code, 'required');
    assert.equal(adminUsernameError('x'.repeat(64)), null);
    assert.deepEqual(adminUsernameError('x'.repeat(65))?.params, { max: 64 });
    assert.equal(adminUsernameError('🚀'.repeat(64)), null, 'emoji count once each');
  });

  it('requires new passwords of 12 to 1024 characters (AUTH-3)', () => {
    assert.equal(newPasswordError('a'.repeat(12)), null);
    assert.deepEqual(newPasswordError('a'.repeat(11)), { field: 'password', code: 'too_short', message: 'The password must be at least 12 characters.', params: { min: 12 } });
    assert.equal(newPasswordError('')?.code, 'required');
    assert.equal(newPasswordError('a'.repeat(1025))?.code, 'too_long');
    assert.equal(newPasswordError('🔑'.repeat(12)), null);
  });

  it('checks the confirmation and required fields, and collects the failures', () => {
    assert.equal(confirmationError('same', 'same'), null);
    assert.deepEqual(confirmationError('one', 'two'), { field: 'passwordConfirmation', code: 'mismatch', message: 'The passwords do not match.', params: { other: 'password' } });
    assert.equal(requiredError('username', '')?.code, 'required');
    assert.deepEqual(errorsOf(null, requiredError('a', ''), null).map((error) => error.field), ['a']);
  });
});

describe('category and question validators (#15, FE-6)', () => {
  const category: CategoryInput = { shortName: 'space-1', name: 'Space', description: 'About space.', priority: 10 };
  const codes = (errors: { field: string; code: string }[]) => errors.map((error) => `${error.field}:${error.code}`);

  it('accepts a valid category and trims it', () => {
    assert.deepEqual(categoryErrors(category), []);
    assert.deepEqual(normalizeCategory({ ...category, name: '  Space  ', shortName: ' space-1 ' }), category);
    assert.deepEqual(categoryErrors({ ...category, priority: 0 }), []);
    assert.deepEqual(categoryErrors({ ...category, priority: 100, shortName: 'a'.repeat(16) }), []);
  });

  it('checks every category field', () => {
    assert.deepEqual(codes(categoryErrors({ shortName: ' ', name: '', description: '  ', priority: -1 })), [
      'shortName:required', 'name:required', 'description:required', 'priority:out_of_range',
    ]);
    assert.deepEqual(codes(categoryErrors({ ...category, shortName: 'space one' })), ['shortName:invalid_format']);
    assert.deepEqual(codes(categoryErrors({ ...category, shortName: 'ünïcode' })), ['shortName:invalid_format']);
    assert.deepEqual(codes(categoryErrors({ ...category, shortName: 'a'.repeat(17) })), ['shortName:too_long']);
    assert.deepEqual(codes(categoryErrors({ ...category, name: 'n'.repeat(101), description: 'd'.repeat(301) })), ['name:too_long', 'description:too_long']);
    assert.deepEqual(codes(categoryErrors({ ...category, priority: 101 })), ['priority:out_of_range']);
    assert.deepEqual(codes(categoryErrors({ ...category, priority: 1.5 })), ['priority:out_of_range']);
    // Limits count code points, not UTF-16 units.
    assert.deepEqual(categoryErrors({ ...category, name: '🚀'.repeat(100) }), []);
  });

  const question: QuestionInput = {
    prompt: 'Which planet is largest?',
    choices: [{ text: 'Jupiter', isCorrect: true }, { text: 'Mars', isCorrect: false }],
    authorCredit: null,
  };

  it('accepts a valid question, multi-answer and commas included', () => {
    assert.deepEqual(questionErrors(question), []);
    assert.deepEqual(questionErrors({
      ...question,
      choices: [{ text: 'Red, hot', isCorrect: true }, { text: 'Blue', isCorrect: true }, { text: 'Green', isCorrect: false }, { text: 'Grey', isCorrect: false }],
      authorCredit: 'Traveller',
      reviewNote: 'Checked.',
    }), []);
  });

  it('normalizes a question: trims texts, an empty credit is null, no review note is empty', () => {
    assert.deepEqual(normalizeQuestion({ prompt: ' Why? ', choices: [{ text: ' A ', isCorrect: true }], authorCredit: '  ' }), {
      prompt: 'Why?', type: 'choice', choices: [{ text: 'A', isCorrect: true }], isTrue: null, numeric: null, acceptedAnswers: [], items: [], pairs: [],
      authorCredit: null, reviewNote: '', explanation: '', sourceUrl: '',
    });
  });

  it('needs 2 to 4 distinct answers, at least one correct', () => {
    assert.deepEqual(codes(questionErrors({ ...question, choices: [{ text: 'Only', isCorrect: true }] })), ['choices:too_few']);
    const five = ['A', 'B', 'C', 'D', 'E'].map((text) => ({ text, isCorrect: text === 'A' }));
    assert.deepEqual(codes(questionErrors({ ...question, choices: five })), ['choices:too_many']);
    assert.deepEqual(codes(questionErrors({ ...question, choices: question.choices!.map((choice) => ({ ...choice, isCorrect: false })) })), ['choices:correct_choice_required']);
    assert.deepEqual(codes(questionErrors({ ...question, choices: [{ text: 'Mars', isCorrect: true }, { text: ' MARS ', isCorrect: false }] })), ['choices.1:duplicate']);
    assert.deepEqual(codes(questionErrors({ ...question, choices: [{ text: 'Mars', isCorrect: true }, { text: ' ', isCorrect: false }] })), ['choices.1:required']);
    assert.deepEqual(codes(questionErrors({ ...question, choices: [{ text: 'x'.repeat(201), isCorrect: true }, { text: 'B', isCorrect: false }] })), ['choices.0:too_long']);
  });

  it('checks the prompt, the credit and the review note', () => {
    assert.deepEqual(codes(questionErrors({ ...question, prompt: ' ' })), ['prompt:required']);
    assert.deepEqual(codes(questionErrors({ ...question, prompt: 'p'.repeat(301) })), ['prompt:too_long']);
    assert.deepEqual(codes(questionErrors({ ...question, authorCredit: 'c'.repeat(65), reviewNote: 'n'.repeat(1001) })), ['authorCredit:too_long', 'reviewNote:too_long']);
    assert.deepEqual(questionErrors({ ...question, authorCredit: '', reviewNote: '' }), []);
  });

  it('notices a prompt longer than 15 words without refusing it (API-2)', () => {
    const explained = { explanation: 'Because.' };
    assert.deepEqual(questionNotices({ prompt: Array(15).fill('word').join(' '), ...explained }), []);
    const long = Array(16).fill('word').join('  ');
    assert.deepEqual(questionNotices({ prompt: long, ...explained }).map((notice) => [notice.field, notice.code, notice.params]), [['prompt', 'too_many_words', { max: 15, count: 16 }]]);
    assert.deepEqual(questionErrors({ ...question, prompt: long }), []);
  });

  it('accepts an explanation of up to 1000 characters and an http: or https: source link (#106, SEC-13)', () => {
    assert.deepEqual(questionErrors({ ...question, explanation: 'é'.repeat(1000), sourceUrl: ' https://example.org/a?b=c ' }), []);
    assert.deepEqual(questionErrors({ ...question, explanation: '   ', sourceUrl: '' }), [], 'both are optional');
    assert.deepEqual(codes(questionErrors({ ...question, explanation: 'x'.repeat(1001) })), ['explanation:too_long']);
    for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.org/', '/relative', 'example.org', 'https://', 'https:example.org', 'http:/x.org']) {
      assert.deepEqual(codes(questionErrors({ ...question, sourceUrl: url })), ['sourceUrl:invalid_url'], url);
    }
    assert.deepEqual(codes(questionErrors({ ...question, sourceUrl: `https://example.org/${'a'.repeat(500)}` })), ['sourceUrl:too_long']);
    assert.equal(isWebUrl('HTTP://Example.org'), true);
    assert.equal(isWebUrl('https:example.org'), false, 'it parses, but is not written as a web address');
  });

  it('counts the explanation without its trailing whitespace (#106)', () => {
    assert.deepEqual(questionErrors({ ...question, explanation: `${'x'.repeat(1000)}\n\n   \n` }), []);
    assert.deepEqual(codes(questionErrors({ ...question, explanation: `  ${'x'.repeat(999)}` })), ['explanation:too_long'], 'leading spaces are part of the Markdown');
    assert.equal(codePointCount(explanationText('é\n\n')), 1);
  });

  it('stores the explanation as written (SEC-12) less trailing whitespace, only spaces as none, and the link trimmed (#106)', () => {
    const written = '  **Jupiter** is the largest.\n\n- It has 95 moons';
    assert.equal(normalizeQuestion({ ...question, explanation: written }).explanation, written);
    assert.equal(normalizeQuestion({ ...question, explanation: `${written}  \n\n` }).explanation, written);
    assert.equal(normalizeQuestion({ ...question, explanation: ' \n ' }).explanation, '');
    assert.equal(normalizeQuestion({ ...question, sourceUrl: ' https://example.org ' }).sourceUrl, 'https://example.org');
  });

  it('notices a question without an explanation: optional, but encouraged (#106)', () => {
    assert.deepEqual(questionNotices({ prompt: 'Why?' }).map((notice) => [notice.field, notice.code]), [['explanation', 'recommended']]);
    assert.deepEqual(questionNotices({ prompt: 'Why?', explanation: '  ' }).map((notice) => notice.code), ['recommended']);
  });
});

describe('member accounts (#17)', () => {
  it('ranks the roles: each has every power of the ones before it', () => {
    assert.equal(roleAtLeast('Player', 'Player'), true);
    assert.equal(roleAtLeast('Player', 'Editor'), false);
    assert.equal(roleAtLeast('Editor', 'Player'), true);
    assert.equal(roleAtLeast('Editor', 'Moderator'), false);
    assert.equal(roleAtLeast('Moderator', 'Editor'), true);
    assert.equal(roleAtLeast('Moderator', 'Moderator'), true);
  });

  it('checks usernames after trimming and lowercasing', () => {
    assert.equal(normalizeMemberUsername('  Pilot.One '), 'pilot.one');
    assert.equal(memberUsernameError('  Pilot.One_2-x '), null);
    const code = (value: string) => memberUsernameError(value)?.code;
    assert.equal(code(' '), 'required');
    assert.equal(code('ab'), 'too_short');
    assert.equal(code('a'.repeat(65)), 'too_long');
    assert.equal(code('has space'), 'invalid_format');
    assert.equal(code('émile'), 'invalid_format');
  });

  it('checks display names after trimming, counting code points', () => {
    assert.equal(displayNameError('  Pilot  '), null);
    assert.equal(displayNameError(' ')?.code, 'required');
    assert.equal(displayNameError('🚀'.repeat(120)), null);
    assert.equal(displayNameError('x'.repeat(121))?.code, 'too_long');
  });
});

describe('question reports (#46)', () => {
  const codes = (input: { reason: string; note: string; answer?: string }) => reportInputErrors(input).map((error) => [error.field, error.code]);

  it('needs a known reason, and details only for "other"', () => {
    assert.deepEqual(codes({ reason: 'typo', note: '' }), []);
    assert.deepEqual(codes({ reason: '', note: '' }), [['reason', 'required']]);
    assert.deepEqual(codes({ reason: 'boring', note: '' }), [['reason', 'not_allowed']]);
    assert.deepEqual(codes({ reason: 'other', note: '  ' }), [['note', 'required']]);
    assert.deepEqual(codes({ reason: 'other', note: 'The image is missing.' }), []);
  });

  it('limits the notes to 500 characters, counted in code points, and trims the stored note', () => {
    assert.deepEqual(codes({ reason: 'unclear', note: '🚀'.repeat(500) }), []);
    assert.deepEqual(codes({ reason: 'unclear', note: 'x'.repeat(501) }), [['note', 'too_long']]);
    assert.equal(resolutionNoteError(''), null);
    assert.equal(resolutionNoteError('y'.repeat(501))?.code, 'too_long');
    assert.deepEqual(normalizeReport({ reason: 'typo', note: '  spaced  ' }), { reason: 'typo', note: 'spaced', answer: '' });
  });

  it('takes the typed answer with "My answer should have counted", and only there (#102)', () => {
    assert.deepEqual(codes({ reason: 'answer_should_count', note: '', answer: 'Atlas station' }), []);
    assert.deepEqual(codes({ reason: 'answer_should_count', note: '' }), [['answer', 'required']]);
    assert.deepEqual(codes({ reason: 'answer_should_count', note: '', answer: '🚀'.repeat(201) }), [['answer', 'too_long']]);
    assert.deepEqual(codes({ reason: 'typo', note: '', answer: 'Atlas' }), [['answer', 'not_allowed']]);
    assert.deepEqual(reportInputErrors({ reason: 'answer_should_count', note: '', answer: 'Atlas' }, 'short_answer'), []);
    assert.deepEqual(reportInputErrors({ reason: 'answer_should_count', note: '', answer: 'Atlas' }, 'fill_blank'), []);
    assert.deepEqual(reportInputErrors({ reason: 'answer_should_count', note: '', answer: 'Atlas' }, 'choice').map((error) => error.field), ['reason']);
    assert.deepEqual(normalizeReport({ reason: 'answer_should_count', note: '', answer: '  Atlas  ' }), { reason: 'answer_should_count', note: '', answer: 'Atlas' });
  });
});

describe('moving a category\'s questions (#47)', () => {
  it('needs another category than the one the questions leave, ignoring case', () => {
    const source = '11111111-1111-4111-8111-111111111111';
    assert.equal(moveTargetError(source, '')?.code, 'required');
    assert.equal(moveTargetError(source, '  ')?.code, 'required');
    assert.equal(moveTargetError(source, source.toUpperCase())?.code, 'not_allowed');
    assert.equal(moveTargetError(source, '22222222-2222-4222-8222-222222222222'), null);
  });
});

describe('question types (#100)', () => {
  const codes = (errors: { field: string; code: string }[]) => errors.map((error) => `${error.field}:${error.code}`);
  /** The content errors of a type, without the refusal of a type members may not write yet. */
  const content = (input: QuestionInput) => codes(questionErrors(input)).filter((code) => code !== 'type:not_allowed');
  const base = { prompt: 'Is it?', authorCredit: null };

  it('lets members write every type once each has its form and play screen (#101–#104)', () => {
    assert.deepEqual([...AVAILABLE_QUESTION_TYPES].sort(), [...QUESTION_TYPES].sort());
    assert.deepEqual(codes(questionErrors({ ...base, type: 'choice', choices: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }] })), []);
    assert.deepEqual(codes(questionErrors({ ...base, type: 'true_false', isTrue: true })), [], 'True/False opened in #101');
    assert.deepEqual(codes(questionErrors({ ...base, type: 'numeric', numeric: { answer: 1, tolerance: 0, unit: '' } })), [], 'Numeric opened in #101');
    assert.deepEqual(codes(questionErrors({ ...base, type: 'ordering', items: ['A', 'B', 'C'] })), [], 'Ordering opened in #103');
    assert.deepEqual(codes(questionErrors({ ...base, type: 'matching', pairs: [{ left: 'A', right: '1' }, { left: 'B', right: '2' }, { left: 'C', right: '3' }] })), [], 'Matching opened in #104');
  });

  it('refuses the fields of another type', () => {
    assert.deepEqual(codes(questionErrors({ ...base, choices: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }], isTrue: false, items: ['x'] })), [
      'isTrue:not_allowed', 'items:not_allowed',
    ]);
    assert.deepEqual(content({ ...base, type: 'true_false', isTrue: true, choices: [{ text: 'A', isCorrect: true }] }), ['choices:not_allowed']);
    // Empty lists and nulls count as not set.
    assert.deepEqual(content({ ...base, type: 'true_false', isTrue: true, choices: [], numeric: null, pairs: [] }), []);
  });

  it('checks True/False and Numeric content', () => {
    assert.deepEqual(content({ ...base, type: 'true_false' }), ['isTrue:required']);
    assert.deepEqual(content({ ...base, type: 'numeric', numeric: { answer: 9.8, tolerance: 0.1, unit: 'm/s²' } }), []);
    assert.deepEqual(content({ ...base, type: 'numeric' }), ['numeric.answer:required']);
    assert.deepEqual(content({ ...base, type: 'numeric', numeric: { answer: 1e13, tolerance: -1, unit: 'u'.repeat(21) } }), [
      'numeric.answer:out_of_range', 'numeric.tolerance:out_of_range', 'numeric.unit:too_long',
    ]);
    assert.deepEqual(content({ ...base, type: 'numeric', numeric: { answer: Number.NaN, tolerance: 0, unit: '' } }), ['numeric.answer:required']);
  });

  it('checks accepted answers, and the one blank of Fill in the blank', () => {
    assert.deepEqual(content({ ...base, type: 'short_answer', acceptedAnswers: ['Atlas', 'Atlas Station'] }), []);
    // #102: accepted answers compare as players' answers do.
    assert.deepEqual(content({ ...base, type: 'short_answer', acceptedAnswers: ['Atlas', 'The Atlas', 'Vy’keen', "Vy'keen", '21', 'twenty-one'] }), ['acceptedAnswers.1:duplicate', 'acceptedAnswers.3:duplicate', 'acceptedAnswers.5:duplicate']);
    assert.deepEqual(content({ ...base, type: 'short_answer', acceptedAnswers: ['Atlas', '?!'] }), ['acceptedAnswers.1:invalid_format']);
    assert.deepEqual(content({ ...base, type: 'short_answer' }), ['acceptedAnswers:too_few']);
    assert.deepEqual(content({ ...base, type: 'short_answer', acceptedAnswers: Array.from({ length: 11 }, (_, index) => `A${index}`) }), ['acceptedAnswers:too_many']);
    assert.deepEqual(content({ ...base, type: 'short_answer', acceptedAnswers: ['Atlas', ' atlas ', ' '] }), ['acceptedAnswers.1:duplicate', 'acceptedAnswers.2:required']);
    assert.deepEqual(content({ ...base, type: 'fill_blank', prompt: 'The ___ guides travellers.', acceptedAnswers: ['Atlas'] }), []);
    assert.deepEqual(content({ ...base, type: 'fill_blank', prompt: 'No blank here.', acceptedAnswers: ['Atlas'] }), ['prompt:invalid_format']);
    assert.deepEqual(content({ ...base, type: 'fill_blank', prompt: '___ and ____', acceptedAnswers: ['Atlas'] }), ['prompt:invalid_format']);
    assert.deepEqual(content({ ...base, type: 'fill_blank', prompt: 'Only __ two.', acceptedAnswers: ['Atlas'] }), ['prompt:invalid_format']);
  });

  it('checks Ordering items and Matching pairs', () => {
    assert.deepEqual(content({ ...base, type: 'ordering', items: ['One', 'Two', 'Three'] }), []);
    assert.deepEqual(content({ ...base, type: 'ordering', items: ['One', 'Two'] }), ['items:too_few']);
    assert.deepEqual(content({ ...base, type: 'ordering', items: ['1', '2', '3', '4', '5', '6', '7'] }), ['items:too_many']);
    assert.deepEqual(content({ ...base, type: 'ordering', items: ['One', 'ONE', 'Three'] }), ['items.1:duplicate']);
    const pairs = [{ left: 'Gek', right: 'Traders' }, { left: 'Korvax', right: 'Scientists' }, { left: 'Vy’keen', right: 'Warriors' }];
    assert.deepEqual(content({ ...base, type: 'matching', pairs }), []);
    assert.deepEqual(content({ ...base, type: 'matching', pairs: pairs.slice(0, 2) }), ['pairs:too_few']);
    assert.deepEqual(content({ ...base, type: 'matching', pairs: [...pairs, { left: 'gek', right: ' ' }] }), ['pairs.3.left:duplicate', 'pairs.3.right:required']);
  });

  it('normalizes every type field', () => {
    assert.deepEqual(normalizeQuestion({
      ...base, type: 'matching', numeric: { answer: 1, tolerance: 0, unit: ' kg ' }, acceptedAnswers: [' a '], items: [' i '], pairs: [{ left: ' L ', right: ' R ' }],
    }), {
      prompt: 'Is it?', type: 'matching', choices: [], isTrue: null, numeric: { answer: 1, tolerance: 0, unit: 'kg' }, acceptedAnswers: ['a'], items: ['i'],
      pairs: [{ left: 'L', right: 'R' }], authorCredit: null, reviewNote: '', explanation: '', sourceUrl: '',
    });
  });
});

describe('player answers (#100)', () => {
  const item = (id: string, pairKey: number | null = null) => ({ id, text: id, isCorrect: id === 'a', pairKey });
  const of = (type: GradableQuestion['type'], choices = [item('a'), item('b'), item('c')], matches: ReturnType<typeof item>[] = []): GradableQuestion => (
    { type, choices, matches, numeric: type === 'numeric' ? { answer: 1, tolerance: 0 } : null }
  );
  const code = (error: { field: string; code: string } | null) => error && `${error.field}:${error.code}`;

  it('accepts the field of the question\'s type and refuses another type\'s', () => {
    assert.equal(playerAnswerError(of('choice'), { choiceIds: ['A'] }, true), null);
    assert.equal(code(playerAnswerError(of('choice'), { choiceIds: ['a'], text: 'a' }, false)), 'text:not_allowed');
    assert.equal(code(playerAnswerError(of('numeric'), { choiceIds: ['a'] }, false)), 'choiceIds:not_allowed');
  });

  it('checks chosen choices', () => {
    assert.equal(playerAnswerError(of('choice'), {}, false), null, 'an empty practice answer simply scores nothing');
    assert.equal(code(playerAnswerError(of('choice'), {}, true)), 'choiceIds:too_few');
    assert.equal(code(playerAnswerError(of('true_false'), { choiceIds: ['a', 'A'] }, false)), 'choiceIds:duplicate');
    assert.equal(code(playerAnswerError(of('choice'), { choiceIds: ['z'] }, false)), 'choiceIds:not_allowed');
  });

  it('checks numbers and typed answers', () => {
    assert.equal(playerAnswerError(of('numeric'), { number: 2 }, true), null);
    assert.equal(playerAnswerError(of('numeric'), {}, false), null);
    assert.equal(code(playerAnswerError(of('numeric'), {}, true)), 'number:required');
    assert.equal(playerAnswerError(of('short_answer'), { text: 'Atlas' }, true), null);
    assert.equal(code(playerAnswerError(of('fill_blank'), { text: '  ' }, true)), 'text:required');
    assert.equal(code(playerAnswerError(of('short_answer'), { text: 'x'.repeat(201) }, false)), 'text:too_long');
  });

  it('needs an order to hold every item once', () => {
    assert.equal(playerAnswerError(of('ordering'), { order: ['c', 'A', 'b'] }, true), null);
    assert.equal(playerAnswerError(of('ordering'), {}, false), null);
    assert.equal(code(playerAnswerError(of('ordering'), {}, true)), 'order:too_few');
    assert.equal(code(playerAnswerError(of('ordering'), { order: ['a', 'a', 'b'] }, false)), 'order:duplicate');
    assert.equal(code(playerAnswerError(of('ordering'), { order: ['a', 'b'] }, false)), 'order:not_allowed');
    assert.equal(code(playerAnswerError(of('ordering'), { order: ['a', 'b', 'z'] }, false)), 'order:not_allowed');
  });

  it('needs pairs of the question\'s own items, each matched once', () => {
    const matching = of('matching', [item('l1', 0), item('l2', 1), item('l3', 2)], [item('r1', 0), item('r2', 1), item('r3', 2)]);
    const pairs = [{ leftId: 'l1', rightId: 'r2' }, { leftId: 'l2', rightId: 'r1' }, { leftId: 'L3', rightId: 'R3' }];
    assert.equal(playerAnswerError(matching, { pairs }, true), null);
    assert.equal(playerAnswerError(matching, { pairs: pairs.slice(0, 1) }, false), null);
    assert.equal(code(playerAnswerError(matching, { pairs: pairs.slice(0, 2) }, true)), 'pairs:too_few');
    assert.equal(code(playerAnswerError(matching, { pairs: [pairs[0], { leftId: 'l2', rightId: 'r2' }] }, false)), 'pairs:duplicate');
    assert.equal(code(playerAnswerError(matching, { pairs: [{ leftId: 'r1', rightId: 'l1' }] }, false)), 'pairs:not_allowed');
  });
});

describe('image uploads (#107)', () => {
  it('needs alt text of at most 300 characters', () => {
    assert.equal(imageAltError('  ')?.code, 'required');
    assert.equal(imageAltError('a'.repeat(301))?.code, 'too_long');
    assert.equal(imageAltError(` ${'🪐'.repeat(300)} `), null);
  });

  it('checks a chosen file before it is uploaded: not empty, an accepted type, within the limit', () => {
    const max = 1024 * 1024;
    assert.equal(imageFileError({ size: 10, type: 'image/png' }, max), null);
    assert.equal(imageFileError({ size: 0, type: 'image/png' }, max)?.code, 'required');
    assert.equal(imageFileError({ size: 10, type: 'image/svg+xml' }, max)?.code, 'not_allowed');
    const tooLarge = imageFileError({ size: max + 1, type: 'image/gif' }, max);
    assert.deepEqual([tooLarge?.field, tooLarge?.code, tooLarge?.params], ['image', 'too_large', { max: 1 }]);
    assert.equal(megabytes(10 * 1024 * 1024), 10);
    assert.equal(megabytes(1536 * 1024), 1.5);
  });
});
