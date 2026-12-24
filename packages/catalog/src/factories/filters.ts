import type { z } from 'zod';
import type { HandlerContext } from '@askai/core';
import type { Store } from '@askai/store';

/**
 * A search filter: the zod schema of the input value plus a predicate over a record.
 * `ctx` lets derived filters look at other collections (DECISIONS D-09).
 */
export interface Filter<S extends z.ZodType = z.ZodType> {
  schema: S;
  match(record: Record<string, unknown>, value: z.infer<S>, ctx: HandlerContext<Store>): boolean;
}

/**
 * A filter defined by code rather than a field comparison, e.g. "replied since created".
 * Use for business definitions (D-09); document the definition in the action description.
 */
export function derived<S extends z.ZodType>(
  schema: S,
  match: (record: Record<string, unknown>, value: z.infer<S>, ctx: HandlerContext<Store>) => boolean,
): Filter<S> {
  return { schema, match };
}

const ISO_LIKE = /^\d{4}-\d{2}-\d{2}/;

/** Compare two values: ISO dates by instant, numbers numerically, otherwise as strings. Null if incomparable. */
function compare(a: unknown, b: unknown): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  if (typeof a === 'string' && typeof b === 'string' && ISO_LIKE.test(a) && ISO_LIKE.test(b)) {
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Field equals value. */
export function eq<S extends z.ZodType>(field: string, schema: S): Filter<S> {
  return { schema, match: (r, v) => r[field] === v };
}

/** Field is one of the listed values (an array field matches if it contains any of them). */
export function inList<S extends z.ZodType<readonly unknown[]>>(field: string, schema: S): Filter<S> {
  return {
    schema,
    match: (r, v) => {
      const list = v as readonly unknown[];
      const f = r[field];
      return Array.isArray(f) ? f.some((x) => list.includes(x)) : list.includes(f);
    },
  };
}

/** Field >= value. Null or missing field values never match. */
export function gte<S extends z.ZodType>(field: string, schema: S): Filter<S> {
  return { schema, match: (r, v) => { const c = compare(r[field], v); return c !== null && c >= 0; } };
}

/** Field <= value. Null or missing field values never match. */
export function lte<S extends z.ZodType>(field: string, schema: S): Filter<S> {
  return { schema, match: (r, v) => { const c = compare(r[field], v); return c !== null && c <= 0; } };
}

/**
 * Free-text match used by every search (D-37): each word of the query appears somewhere in the text, in any order,
 * ignoring case. "contract review" finds "Review contract for Katelyn Mraz"; a phrase that matched before still does.
 */
export function matchesText(text: string, query: string): boolean {
  const hay = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** Lowercase words without diacritics or possessive "'s"; hyphens, apostrophes and punctuation split words. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/['’]s(?![\p{L}\p{N}])/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Whole-word equality; a query word of 4+ letters ending in "s" also equals the word without it. */
function hasToken(tokens: ReadonlySet<string>, q: string): boolean {
  return tokens.has(q) || (q.length >= 4 && q.endsWith('s') && tokens.has(q.slice(0, -1)));
}

/**
 * The words that name an entity, taken from the catalog's own labels for it ("smartLists", "business listings"),
 * each in singular and plural. A search for that entity may drop them: "customer success course" means the course.
 */
export function entityWords(...labels: string[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const word of labels.flatMap((l) => tokenize(l.replace(/([a-z])([A-Z])/g, '$1 $2')))) {
    out.add(word);
    // Labels are singular or plural English; a form that is not a real word matches nothing, so extras are harmless.
    if (word.endsWith('ies')) out.add(`${word.slice(0, -3)}y`);
    if (/(?:s|x|z|ch|sh)es$/.test(word)) out.add(word.slice(0, -2));
    if (/[^s]s$/.test(word)) out.add(word.slice(0, -1));
    else out.add(/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(?:s|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`);
  }
  return out;
}

/** hasToken, or (for 3+ letters) the start of a word, so an abbreviation such as "Dec" finds "December". */
function hasPrefix(tokens: ReadonlySet<string>, q: string): boolean {
  return hasToken(tokens, q) || (/^\p{L}{3,}$/u.test(q) && [...tokens].some((t) => t.startsWith(q)));
}

/**
 * Tiered free-text search: the records of the FIRST tier that matches any, in their original order.
 * 0: every query word is a whole word of the name. 1: every query word is a whole word of the text.
 * 2 and 3: the same, also accepting the start of a word (hasPrefix). 4: matchesText (substrings).
 * 5: all words but one, only for queries typed as three or more words: a two-word person name that doesn't exist
 * ("Jane Doe") must not land on a namesake ("Jane Smith"), and one e-mail address or code such as "INV-1042" must
 * not match nearly everything through shared parts.
 * Words naming the searched entity (`entity`, see entityWords) are optional: tiers 0 to 4 try the query as typed and
 * then without them, and tier 5 ignores them. A query made only of such words keeps them.
 */
export function tieredSearch<T>(
  records: readonly T[],
  query: string,
  fields: { name: (rec: T) => string; text: (rec: T) => string },
  entity: ReadonlySet<string> = new Set(),
): T[] {
  const words = tokenize(query);
  // A query of punctuation only has no words to compare.
  if (words.length === 0) return records.filter((r) => matchesText(fields.text(r), query));
  const rest = words.filter((w) => !entity.has(w));
  const core = rest.length > 0 ? rest : words;
  const variants = core.length < words.length ? [words, core] : [words];
  const rows = records.map((rec) => {
    const text = fields.text(rec);
    return { rec, text, name: new Set(tokenize(fields.name(rec))), all: new Set(tokenize(text)) };
  });
  type Row = (typeof rows)[number];
  const misses = (qs: readonly string[], tokens: ReadonlySet<string>, has = hasToken): number =>
    qs.filter((w) => !has(tokens, w)).length;
  const tiers: ((row: Row) => boolean)[] = [hasToken, hasPrefix].flatMap((has) =>
    (['name', 'all'] as const).flatMap((part) => variants.map((qs) => (row: Row) => misses(qs, row[part], has) === 0)));
  tiers.push((row) => matchesText(row.text, query));
  if (core.length < words.length) tiers.push((row) => matchesText(row.text, core.join(' ')));
  if (core.length >= 3 && query.trim().split(/\s+/).length >= 3) tiers.push((row) => misses(core, row.all) === 1);
  for (const tier of tiers) {
    const hits = rows.filter(tier);
    if (hits.length > 0) return hits.map((row) => row.rec);
  }
  return [];
}

/** Case-insensitive substring match on a string field. */
export function contains<S extends z.ZodType>(field: string, schema: S): Filter<S> {
  return {
    schema,
    match: (r, v) => {
      const f = r[field];
      return typeof f === 'string' && f.toLowerCase().includes(String(v).toLowerCase());
    },
  };
}
