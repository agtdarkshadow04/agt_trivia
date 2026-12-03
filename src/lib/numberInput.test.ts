import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { acceptedRange, decimalSeparator, numberInputText, parseNumberInput } from './numberInput.js';

/** Numbers typed in the reader's language (#101, I18N-5). */

describe('typed numbers (#101)', () => {
  it('knows each locale\'s decimal separator', () => {
    for (const tag of ['en', 'th', 'zh', 'hi', 'ja']) assert.equal(decimalSeparator(tag), '.', tag);
    for (const tag of ['fr', 'de', 'es', 'pt-BR', 'it']) assert.equal(decimalSeparator(tag), ',', tag);
  });

  it('reads the locale\'s separator or a full stop, signs, spaces and full-width digits', () => {
    assert.equal(parseNumberInput('9.8', '.'), 9.8);
    assert.equal(parseNumberInput(' 9,8 ', ','), 9.8);
    assert.equal(parseNumberInput('9.8', ','), 9.8, 'a full stop works everywhere');
    assert.equal(parseNumberInput('-3', '.'), -3);
    assert.equal(parseNumberInput('−3,5', ','), -3.5);
    assert.equal(parseNumberInput('+7', '.'), 7);
    assert.equal(parseNumberInput('.5', '.'), 0.5);
    assert.equal(parseNumberInput('5.', '.'), 5);
    assert.equal(parseNumberInput('1 000 000', '.'), 1_000_000);
    assert.equal(parseNumberInput('1 234,5', ','), 1234.5);
    assert.equal(parseNumberInput('９．８', '.'), 9.8);
  });

  it('refuses what is not one plain number, rather than guessing', () => {
    for (const text of ['', '  ', '.', '-', 'nine', '1,5', '1,000', '1.2.3', '1e3', '0x10', '9.8 m', 'Infinity', '--1']) {
      assert.equal(parseNumberInput(text, '.'), null, text);
    }
    assert.equal(parseNumberInput('1,2,3', ','), null);
    assert.equal(parseNumberInput('1.000,5', ','), null);
  });

  it('writes a number back for editing without an exponent', () => {
    assert.equal(numberInputText(9.8, ','), '9,8');
    assert.equal(numberInputText(-12, '.'), '-12');
    assert.equal(numberInputText(0.0000001, '.'), '0.0000001');
    assert.equal(numberInputText(1e12, '.'), '1000000000000');
  });

  it('rounds the accepted range as the answer and tolerance are written', () => {
    assert.deepEqual(acceptedRange(9.8, 0.1), { min: 9.7, max: 9.9 });
    assert.deepEqual(acceptedRange(100, 2.5), { min: 97.5, max: 102.5 });
    assert.deepEqual(acceptedRange(-1.25, 0), { min: -1.25, max: -1.25 });
  });
});
