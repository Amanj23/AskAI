/**
 * Grounding check for model-written answers (DESIGN §1 step 7): every number in the answer must appear in the
 * request or the results the model was given. Ids, dates and clock times are not counted as numbers.
 */

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const YEAR = '(?:,?\\s+(?:19|20)\\d{2}\\b)?'; // "Dec 17, 2026": the year belongs to the date
const DATE_WORDS = new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b${YEAR}|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}${YEAR}|\\b${MONTH}\\s+(?:19|20)\\d{2}\\b`, 'gi');
const TIME = /\b\d{1,2}:\d{2}(?::\d{2})?\b/g;
// A number standing on its own: not part of an id (INV-1035, led_0016), an ISO date, a version or a word.
const NUM = /(?<![\w.\-/])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w\-/])|(?<![\w.\-/,])\d+(?:\.\d+)?(?![\w\-/]|,\d{3})/g;

const values = (text: string): number[] =>
  [...text.replace(DATE_WORDS, ' ').replace(TIME, ' ').matchAll(NUM)].map((m) => Number(m[0].replace(/,/g, '')));

/** Distinct source numbers used for sums and differences (bounds the pair count). */
const MAX_PAIRED = 200;

/**
 * Numbers in `answer` that none of `sources` contains. Money may be shown in major units of a minor-unit amount, and
 * a number may be the sum or difference of two source numbers ("5 members, 3 shown, the other 2"; D-42).
 */
export function ungroundedNumbers(answer: string, sources: readonly string[]): number[] {
  const src = [...new Set(sources.flatMap(values))];
  const known = new Set<number>();
  for (const n of src) { known.add(n); known.add(n / 100); }
  const paired = src.slice(0, MAX_PAIRED);
  for (let i = 0; i < paired.length; i++) {
    for (let j = i + 1; j < paired.length; j++) { known.add(paired[i]! + paired[j]!); known.add(Math.abs(paired[i]! - paired[j]!)); }
  }
  return [...new Set(values(answer))].filter((n) => !known.has(n));
}
