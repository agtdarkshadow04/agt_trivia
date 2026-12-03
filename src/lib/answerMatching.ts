/**
 * How a typed answer is compared with a question's accepted answers (#102),
 * for Short answer and Fill in the blank. Shared by grading on the server and
 * the question form's "Try an answer" box, so both always agree.
 *
 * - Case, accents, apostrophe styles (Vy'keen, Vy’keen, Vykeen), punctuation
 *   and extra spaces are ignored, and so is a leading "the", "a" or "an".
 * - Numbers count written as digits or as English words: "twenty-one" is 21,
 *   and "1,000" is 1000.
 * - One typo is allowed from 6 letters and two from 10, measured on the
 *   accepted answer; never when either answer has a number in it, and never
 *   below 6 letters, so "Gek" never matches "Geek". A typo is a letter added,
 *   left out, changed, or two neighbours swapped.
 */

const APOSTROPHES = /['’‘ʼʻ`´′]/gu;
const ARTICLE = /^(?:the|a|an) (?=\S)/u;

const SMALL: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };

type WordKind = 'small' | 'tens' | 'hundred' | 'scale';

function kindOf(word: string): WordKind | null {
  if (word in SMALL) return 'small';
  if (word in TENS) return 'tens';
  if (word === 'hundred') return 'hundred';
  if (word in SCALES) return 'scale';
  return null;
}

/** Whether `word` may follow `previous` within one number: "twenty one", "one hundred five", never "one one". */
function follows(previous: WordKind | null, word: string) {
  const kind = kindOf(word);
  if (kind === null) return false;
  if (previous === null) return true;
  if (kind === 'small') return previous === 'hundred' || previous === 'scale' || (previous === 'tens' && SMALL[word] >= 1 && SMALL[word] <= 9);
  if (kind === 'tens') return previous === 'hundred' || previous === 'scale';
  // "hundred" and the scales multiply what comes before them.
  return previous === 'small' || previous === 'tens' || (kind === 'scale' && previous === 'hundred');
}

/** Replaces each run of English number words with its digits: "one hundred and five ships" → "105 ships". */
function numberWordsToDigits(words: string[]): string[] {
  const out: string[] = [];
  let index = 0;
  while (index < words.length) {
    if (kindOf(words[index]) === null) {
      out.push(words[index]);
      index += 1;
      continue;
    }
    let total = 0;
    let current = 0;
    let previous: WordKind | null = null;
    let end = index;
    while (end < words.length) {
      let word = words[end];
      let step = 1;
      // "and" belongs to the number only after "hundred" or a scale, before another number word.
      if (word === 'and' && (previous === 'hundred' || previous === 'scale') && end + 1 < words.length) {
        const next = kindOf(words[end + 1]);
        if (next !== 'small' && next !== 'tens') break;
        word = words[end + 1];
        step = 2;
      }
      if (!follows(previous, word)) break;
      const kind = kindOf(word)!;
      // "hundred" or "thousand" on its own is one of them.
      const base = previous === null ? 1 : current;
      if (kind === 'small') current += SMALL[word];
      else if (kind === 'tens') current += TENS[word];
      else if (kind === 'hundred') current = base * 100;
      else {
        total += base * SCALES[word];
        current = 0;
      }
      previous = kind;
      end += step;
    }
    out.push(String(total + current));
    index = end;
  }
  return out;
}

/** A typed answer as it is compared; empty when it has no letters or digits. */
export function normalizeTypedAnswer(text: string): string {
  const folded = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(APOSTROPHES, '')
    // Thousands separators between digit groups ("1,000", "1 000"), then a decimal point kept as one.
    .replace(/(?<=\d)[,   ](?=\d{3}(?!\d))/gu, '')
    .replace(/(?<=\d)\.(?=\d)/gu, '\u0000')
    .replace(/[^\p{L}\p{N}\u0000]+/gu, ' ')
    .trim()
    .replace(ARTICLE, '');
  if (!folded) return '';
  return numberWordsToDigits(folded.split(' ')).join(' ').replace(/\u0000/gu, '.');
}

/** How many typos an accepted answer allows: none below 6 letters or with a number, one from 6, two from 10. */
export function typoAllowance(normalizedAccepted: string, normalizedGiven: string) {
  if (/\p{N}/u.test(normalizedAccepted) || /\p{N}/u.test(normalizedGiven)) return 0;
  const letters = (normalizedAccepted.match(/\p{L}/gu) ?? []).length;
  return letters >= 10 ? 2 : letters >= 6 ? 1 : 0;
}

/**
 * The edit distance between two texts, counting a swap of two neighbours as
 * one edit (optimal string alignment), by code point; stops early once it is
 * above `limit`.
 */
export function editDistance(a: string, b: string, limit = Infinity) {
  const x = [...a];
  const y = [...b];
  if (Math.abs(x.length - y.length) > limit) return limit + 1;
  let before = new Array<number>(y.length + 1).fill(0);
  let previous = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i += 1) {
    const row = new Array<number>(y.length + 1).fill(0);
    row[0] = i;
    let best = row[0];
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
      best = Math.min(best, row[j]);
    }
    if (best > limit) return limit + 1;
    before = previous;
    previous = row;
  }
  return previous[y.length];
}

/** Whether a typed answer counts for one accepted answer. */
export function matchesAccepted(given: string, accepted: string) {
  const a = normalizeTypedAnswer(accepted);
  const g = normalizeTypedAnswer(given);
  if (!g || !a) return false;
  if (g === a) return true;
  const allowance = typoAllowance(a, g);
  return allowance > 0 && editDistance(g, a, allowance) <= allowance;
}

/** The first accepted answer a typed answer counts for, or null. */
export function matchingAnswer(given: string, accepted: readonly string[]) {
  return accepted.find((answer) => matchesAccepted(given, answer)) ?? null;
}
