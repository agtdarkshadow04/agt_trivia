import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MemberQuestion } from './api.js';
import { allowedQuestionActions, questionPermission, statusAfterEdit, defaultCredit } from './questionRules.js';
import { canAddAcceptedAnswer, canAddChoice, canAddItem, canAddPair, canRemoveAcceptedAnswer, canRemoveChoice, canRemoveItem, canRemovePair, choiceLetter, draftBody, draftErrors, draftFromQuestion, emptyDraft } from './questionForm.js';

describe('the question form (#19)', () => {
  it('starts with two answers, the first correct, and checks the draft like the server', () => {
    const draft = emptyDraft();
    assert.equal(draft.choices.length, 2);
    assert.deepEqual(draftErrors(draft, false, '.').map((error) => [error.field, error.code]), [
      ['categoryId', 'required'], ['prompt', 'required'], ['choices.0', 'required'], ['choices.1', 'required'],
    ]);
    const filled = { ...draft, categoryId: 'c', prompt: 'Why?', choices: [{ text: 'A', isCorrect: false }, { text: 'B', isCorrect: false }] };
    assert.deepEqual(draftErrors(filled, false, '.').map((error) => error.code), ['correct_choice_required']);
    assert.equal(canRemoveChoice(filled), false);
    assert.equal(canAddChoice(filled), true);
    assert.equal(canAddChoice({ ...filled, choices: [...filled.choices, ...filled.choices] }), false);
    assert.equal(choiceLetter(3), 'D');
  });

  it('sends the credit only for Moderators', () => {
    const draft = { ...emptyDraft('c', 'Ada'), prompt: 'Q?' };
    assert.equal('authorCredit' in draftBody(draft, false, '.'), false);
    assert.equal(draftBody(draft, true, '.').authorCredit, 'Ada');
    assert.deepEqual(draftErrors({ ...draft, authorCredit: 'x'.repeat(65), choices: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }] }, true, '.').map((error) => error.field), ['authorCredit']);
  });

  it('reads a question back into a draft', () => {
    const question = { categoryId: 'c', prompt: 'P', type: 'choice', choices: [{ id: 'x', text: 'A', isCorrect: true }], isTrue: null, numeric: null, acceptedAnswers: [], items: [], pairs: [], explanation: '', sourceUrl: '', authorCredit: null } as unknown as MemberQuestion;
    assert.deepEqual(draftFromQuestion(question, '.'), { ...emptyDraft('c'), prompt: 'P', choices: [{ text: 'A', isCorrect: true }] });
  });
});

describe('True/False and Numeric in the question form (#101)', () => {
  const base = { ...emptyDraft('c'), prompt: 'Is it?' };

  it('sends only the fields of the chosen type', () => {
    assert.deepEqual(draftBody({ ...base, type: 'true_false', isTrue: false }, false, '.'), { categoryId: 'c', prompt: 'Is it?', type: 'true_false', isTrue: false });
    assert.deepEqual(draftBody({ ...base, type: 'numeric', numericAnswer: '9,8', numericTolerance: '0,1', numericUnit: 'm/s²' }, false, ','), {
      categoryId: 'c', prompt: 'Is it?', type: 'numeric', numeric: { answer: 9.8, tolerance: 0.1, unit: 'm/s²' },
    });
    assert.deepEqual(draftBody({ ...base, type: 'numeric', numericAnswer: '42' }, false, '.').numeric, { answer: 42, tolerance: 0, unit: '' }, 'no tolerance is an exact answer');
    assert.deepEqual(draftBody(base, false, '.').type, 'choice');
  });

  it('checks the numbers as typed in the reader\'s notation', () => {
    const numeric = { ...base, type: 'numeric' as const };
    assert.deepEqual(draftErrors({ ...numeric, numericAnswer: '9,8' }, false, ','), []);
    assert.deepEqual(draftErrors(numeric, false, '.').map((error) => [error.field, error.code]), [['numeric.answer', 'required']]);
    assert.deepEqual(draftErrors({ ...numeric, numericAnswer: 'nine', numericTolerance: '1,5' }, false, '.').map((error) => [error.field, error.code]), [
      ['numeric.answer', 'invalid_format'], ['numeric.tolerance', 'invalid_format'],
    ]);
    assert.deepEqual(draftErrors({ ...numeric, numericAnswer: '1', numericTolerance: '-1' }, false, '.').map((error) => [error.field, error.code]), [['numeric.tolerance', 'out_of_range']]);
    assert.deepEqual(draftErrors({ ...base, type: 'true_false' }, false, '.'), [], 'the empty answers of multiple choice do not matter');
  });

  it('reads each type back into a draft, numbers in the reader\'s notation', () => {
    const question = (fields: object) => ({ categoryId: 'c', prompt: 'P', choices: [], isTrue: null, numeric: null, acceptedAnswers: [], items: [], pairs: [], explanation: '', sourceUrl: '', authorCredit: 'Ada', ...fields }) as unknown as MemberQuestion;
    assert.deepEqual(draftFromQuestion(question({ type: 'true_false', isTrue: false }), '.'), { ...emptyDraft('c', 'Ada'), prompt: 'P', type: 'true_false', isTrue: false });
    assert.deepEqual(draftFromQuestion(question({ type: 'numeric', numeric: { answer: 9.8, tolerance: 0, unit: 'm' } }), ','), {
      ...emptyDraft('c', 'Ada'), prompt: 'P', type: 'numeric', numericAnswer: '9,8', numericTolerance: '', numericUnit: 'm',
    });
  });
});

describe('Short answer and Fill in the blank in the question form (#102)', () => {
  const base = { ...emptyDraft('c'), prompt: 'Which station guides travellers?' };

  it('starts with one empty accepted answer, and sends the accepted answers as typed', () => {
    assert.deepEqual(emptyDraft().acceptedAnswers, ['']);
    assert.deepEqual(draftBody({ ...base, type: 'short_answer', acceptedAnswers: ['Atlas', ' The Atlas '] }, false, '.'), {
      categoryId: 'c', prompt: 'Which station guides travellers?', type: 'short_answer', acceptedAnswers: ['Atlas', ' The Atlas '],
    });
    assert.deepEqual(draftBody({ ...base, type: 'fill_blank', prompt: 'The ___ guides travellers.', acceptedAnswers: ['Atlas'] }, false, '.').acceptedAnswers, ['Atlas']);
  });

  it('checks the accepted answers and the blank as the server does', () => {
    assert.deepEqual(draftErrors({ ...base, type: 'short_answer', acceptedAnswers: ['Atlas'] }, false, '.'), []);
    assert.deepEqual(draftErrors({ ...base, type: 'short_answer' }, false, '.').map((error) => [error.field, error.code]), [['acceptedAnswers.0', 'required']]);
    assert.deepEqual(draftErrors({ ...base, type: 'short_answer', acceptedAnswers: ['Atlas', 'the atlas'] }, false, '.').map((error) => [error.field, error.code]), [['acceptedAnswers.1', 'duplicate']]);
    assert.deepEqual(draftErrors({ ...base, type: 'fill_blank', acceptedAnswers: ['Atlas'] }, false, '.').map((error) => [error.field, error.code]), [['prompt', 'invalid_format']]);
  });

  it('adds up to 10 accepted answers and keeps at least one', () => {
    assert.equal(canAddAcceptedAnswer(base), true);
    assert.equal(canRemoveAcceptedAnswer(base), false);
    assert.equal(canAddAcceptedAnswer({ ...base, acceptedAnswers: Array.from({ length: 10 }, (_, index) => `A${index}`) }), false);
    assert.equal(canRemoveAcceptedAnswer({ ...base, acceptedAnswers: ['A', 'B'] }), true);
  });

  it('reads the accepted answers back into a draft', () => {
    const question = { categoryId: 'c', prompt: 'P', type: 'short_answer', choices: [], isTrue: null, numeric: null, acceptedAnswers: ['Atlas', 'The Atlas'], items: [], pairs: [], explanation: '', sourceUrl: '', authorCredit: null } as unknown as MemberQuestion;
    assert.deepEqual(draftFromQuestion(question, '.'), { ...emptyDraft('c'), prompt: 'P', type: 'short_answer', acceptedAnswers: ['Atlas', 'The Atlas'] });
  });
});

describe('who may do what with a question (#19)', () => {
  const editor = { id: 'e', role: 'Editor' as const };
  const moderator = { id: 'm', role: 'Moderator' as const };
  const player = { id: 'p', role: 'Player' as const };

  it('lets Editors work on their own questions until they are approved', () => {
    assert.deepEqual(allowedQuestionActions(editor, { status: 'draft', createdBy: 'e' }), ['submit', 'edit', 'delete']);
    assert.deepEqual(allowedQuestionActions(editor, { status: 'pending', createdBy: 'e' }), ['edit', 'delete']);
    assert.deepEqual(allowedQuestionActions(editor, { status: 'rejected', createdBy: 'e' }), ['submit', 'edit', 'delete']);
    assert.deepEqual(allowedQuestionActions(editor, { status: 'approved', createdBy: 'e' }), []);
    assert.equal(questionPermission(editor, { status: 'approved', createdBy: 'e' }, 'edit'), 'forbidden');
    assert.deepEqual(allowedQuestionActions(editor, { status: 'draft', createdBy: 'other' }), []);
    assert.deepEqual(allowedQuestionActions(player, { status: 'draft', createdBy: 'p' }), []);
  });

  it('lets Moderators review and change any question', () => {
    assert.deepEqual(allowedQuestionActions(moderator, { status: 'pending', createdBy: 'm' }), ['approve', 'reject', 'edit', 'delete']);
    assert.deepEqual(allowedQuestionActions(moderator, { status: 'approved', createdBy: null }), ['unpublish', 'edit', 'delete']);
    assert.equal(questionPermission(moderator, { status: 'draft', createdBy: 'e' }, 'approve'), 'wrong_status');
  });

  it('makes a changed rejected question a draft, and defaults the credit to the display name', () => {
    assert.equal(statusAfterEdit('rejected'), 'draft');
    assert.equal(statusAfterEdit('approved'), 'approved');
    assert.equal(defaultCredit('  Ada  ', 64), 'Ada');
    assert.equal(defaultCredit('é'.repeat(70), 64), 'é'.repeat(64));
  });
});

describe('Ordering in the question form (#103)', () => {
  const base = { ...emptyDraft('c'), prompt: 'Which came first?' };

  it('starts with three empty items and sends only the items', () => {
    assert.deepEqual(emptyDraft().items, ['', '', '']);
    assert.deepEqual(draftBody({ ...base, type: 'ordering', items: ['One', 'Two', 'Three'] }, false, '.'), {
      categoryId: 'c', prompt: 'Which came first?', type: 'ordering', items: ['One', 'Two', 'Three'],
    });
  });

  it('checks the items with the server\'s rules', () => {
    assert.deepEqual(draftErrors({ ...base, type: 'ordering', items: ['One', 'Two', 'Three'] }, false, '.'), []);
    assert.deepEqual(draftErrors({ ...base, type: 'ordering' }, false, '.').map((error) => [error.field, error.code]), [
      ['items.0', 'required'], ['items.1', 'required'], ['items.2', 'required'],
    ]);
    assert.deepEqual(draftErrors({ ...base, type: 'ordering', items: ['One', 'one', 'Three'] }, false, '.').map((error) => [error.field, error.code]), [['items.1', 'duplicate']]);
  });

  it('adds items up to six and removes them down to three', () => {
    assert.equal(canRemoveItem(base), false);
    assert.equal(canAddItem(base), true);
    const six = { ...base, items: ['1', '2', '3', '4', '5', '6'] };
    assert.equal(canAddItem(six), false);
    assert.equal(canRemoveItem(six), true);
  });

  it('reads the items back into a draft, in the right order', () => {
    const question = { categoryId: 'c', prompt: 'P', type: 'ordering', choices: [], isTrue: null, numeric: null, acceptedAnswers: [], items: ['A', 'B', 'C', 'D'], pairs: [], explanation: '', sourceUrl: '', authorCredit: null } as unknown as MemberQuestion;
    const draft = draftFromQuestion(question, '.');
    assert.equal(draft.type, 'ordering');
    assert.deepEqual(draft.items, ['A', 'B', 'C', 'D']);
  });
});

describe('Matching in the question form (#104)', () => {
  const base = { ...emptyDraft('c'), prompt: 'Which race?' };
  const three = [{ left: 'Gek', right: 'Traders' }, { left: 'Korvax', right: 'Scholars' }, { left: 'Vy’keen', right: 'Warriors' }];

  it('starts with three empty pairs and sends only the pairs', () => {
    assert.deepEqual(emptyDraft().pairs, [{ left: '', right: '' }, { left: '', right: '' }, { left: '', right: '' }]);
    assert.deepEqual(draftBody({ ...base, type: 'matching', pairs: three }, false, '.'), { categoryId: 'c', prompt: 'Which race?', type: 'matching', pairs: three });
  });

  it('checks both sides with the server\'s rules', () => {
    assert.deepEqual(draftErrors({ ...base, type: 'matching', pairs: three }, false, '.'), []);
    assert.deepEqual(draftErrors({ ...base, type: 'matching', pairs: [...three.slice(0, 2), { left: 'gek', right: '' }] }, false, '.').map((error) => [error.field, error.code]), [
      ['pairs.2.left', 'duplicate'], ['pairs.2.right', 'required'],
    ]);
  });

  it('adds pairs up to six and removes them down to three', () => {
    assert.equal(canRemovePair(base), false);
    assert.equal(canAddPair(base), true);
    const six = { ...base, pairs: [...three, ...three.map((pair) => ({ left: `${pair.left}!`, right: `${pair.right}!` }))] };
    assert.equal(canAddPair(six), false);
    assert.equal(canRemovePair(six), true);
  });

  it('reads the pairs back into a draft', () => {
    const question = { categoryId: 'c', prompt: 'P', type: 'matching', choices: [], isTrue: null, numeric: null, acceptedAnswers: [], items: [], pairs: three, explanation: '', sourceUrl: '', authorCredit: null } as unknown as MemberQuestion;
    assert.deepEqual(draftFromQuestion(question, '.').pairs, three);
  });
});
