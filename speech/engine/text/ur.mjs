// Urdu text for a voice that reads Urdu letters as they are written (a
// grapheme voice, such as the Matcha Urdu voice): no phonemes and no
// dictionary, so this step only makes the text the kind the voice learned.
//
//   - Unicode NFKC, so presentation forms and ligatures become plain letters;
//   - Arabic letters typed for their Urdu look-alikes become the Urdu ones
//     (yeh, kaf, heh), and the marks that carry no sound (tatweel, the
//     joiners, direction marks) go;
//   - numbers, in Western, Urdu or Arabic digits, become Urdu words, counted
//     in lakh and crore; a number starting 0 (a telephone number) and a very
//     long one are read digit by digit;
//   - Latin full stop, question mark, comma and semicolon become the Urdu
//     ones; Latin letters are not read (the voice never learned them) and are
//     counted, so the reader can show what was left out;
//   - anything the voice does not know becomes a space.
//
// The words for 0 to 99, and for hundred, thousand, lakh, crore and arab, are
// those Nawa's Urdu normaliser lists (github.com/mwzkhalil/nawa-tts,
// nawa/normalize.py at 4efbb82a, MIT, copyright 2026 Mahwiz Khalil); see
// THIRD-PARTY-NOTICES.md.

const UNITS = (
  'صفر ایک دو تین چار پانچ چھ سات آٹھ نو دس گیارہ بارہ تیرہ چودہ پندرہ سولہ سترہ '
  + 'اٹھارہ انیس بیس اکیس بائیس تئیس چوبیس پچیس چھبیس ستائیس اٹھائیس انتیس تیس اکتیس '
  + 'بتیس تینتیس چونتیس پینتیس چھتیس سینتیس اڑتیس انتالیس چالیس اکتالیس بیالیس '
  + 'تینتالیس چوالیس پینتالیس چھیالیس سینتالیس اڑتالیس انچاس پچاس اکاون باون ترپن '
  + 'چوون پچپن چھپن ستاون اٹھاون انسٹھ ساٹھ اکسٹھ باسٹھ تریسٹھ چونسٹھ پینسٹھ چھیاسٹھ '
  + 'سڑسٹھ اڑسٹھ انہتر ستر اکہتر بہتر تہتر چوہتر پچھتر چھہتر ستتر اٹھہتر اناسی اسی '
  + 'اکیاسی بیاسی تراسی چوراسی پچاسی چھیاسی ستاسی اٹھاسی نواسی نوے اکانوے بانوے '
  + 'ترانوے چورانوے پچانوے چھیانوے ستانوے اٹھانوے ننانوے'
).split(' ');

/** Arab, crore, lakh, thousand, hundred: the South Asian scale. */
const SCALES = [[1e9, 'ارب'], [1e7, 'کروڑ'], [1e5, 'لاکھ'], [1000, 'ہزار'], [100, 'سو']];

/** A whole number from 0 as Urdu words. */
export function urduNumber(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('an Urdu number is a whole number from 0');
  if (n < 100) return UNITS[n];
  for (const [value, word] of SCALES) {
    if (n >= value) {
      const head = Math.floor(n / value);
      const rest = n % value;
      const said = `${urduNumber(head)} ${word}`;
      return rest ? `${said} ${urduNumber(rest)}` : said;
    }
  }
  throw new Error('unreachable');
}

const digitsOf = (s) => [...s].map((d) => UNITS[Number(d)]).join(' ');

/** One number as written (digits, thousands commas, one decimal point) as Urdu words. */
export function sayNumber(written) {
  const s = written.replace(/,/g, '');
  const [whole, frac] = s.split('.');
  if (frac !== undefined) return `${sayNumber(whole || '0')} اعشاریہ ${digitsOf(frac)}`;
  if ((s.length > 1 && s.startsWith('0')) || s.length > 12) return digitsOf(s);
  return urduNumber(Number(s));
}

/** Arabic letters typed in place of their Urdu look-alikes, and marks with no sound. */
const LETTERS = new Map([
  ['ي', 'ی'], // Arabic yeh to Farsi yeh
  ['ى', 'ی'], // alef maksura to Farsi yeh
  ['ك', 'ک'], // Arabic kaf to keheh
  ['ه', 'ہ'], // Arabic heh to heh goal
  ['ە', 'ہ'], // ae to heh goal
  ['ة', 'ۃ'], // teh marbuta to teh marbuta goal
  ['ۀ', 'ۂ'], // heh with yeh above to heh goal with hamza
  ['ـ', ''], ['\u200C', ''], ['\u200D', ''], ['\u200E', ''], ['\u200F', ''], ['\uFEFF', ''],
]);

/** Latin marks the Urdu voice knows in their Urdu form. */
const MARKS = new Map([['.', '۔'], ['?', '؟'], [',', '،'], [';', '؛']]);

/** Urdu and Arabic digits as Western ones. */
const DIGITS = new Map([...'۰۱۲۳۴۵۶۷۸۹'].map((d, i) => [d, String(i)]).concat([...'٠١٢٣٤٥٦٧٨٩'].map((d, i) => [d, String(i)])));

/**
 * Urdu text as the symbols a grapheme voice reads.
 * @param {string} text
 * @param {Record<string, number>} vocab  the voice's symbols
 * @returns {{ text: string, dropped: string[] }}  `dropped`: the Latin words not read
 */
export function urduText(text, vocab) {
  let s = String(text ?? '').normalize('NFKC');
  s = [...s].map((c) => (LETTERS.has(c) ? LETTERS.get(c) : DIGITS.get(c) ?? c)).join('');
  s = s.replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, (m) => ` ${sayNumber(m)} `);
  const dropped = s.match(/[A-Za-z][A-Za-z'-]*/g) || [];
  s = s.replace(/[A-Za-z][A-Za-z'-]*/g, ' ');
  // Only Arabic-script symbols, the space and the exclamation mark are kept:
  // the voice's table also lists Latin and phonetic symbols and its own blank
  // (`_`), which Urdu text never means.
  s = [...s].map((c) => {
    const m = MARKS.get(c) ?? c;
    return vocab[m] !== undefined && (/[؀-ۿ]/.test(m) || m === '!') ? m : ' ';
  }).join('');
  s = s.replace(/\s+/g, ' ').replace(/ ([۔؟،؛!])/g, '$1').trim();
  return { text: s, dropped };
}
