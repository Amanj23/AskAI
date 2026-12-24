/**
 * The question and options shown when a lookup for one record found none or several. Built in code from the
 * candidate rows and the entity card; nothing here names a module or an entity.
 */
import type { EntityCard } from '../types.ts';

/** Most records offered as options. */
export const MAX_OPTIONS = 8;
/** Options a later prompt may carry: no more records than a result preview holds (CLAUDE.md rule 4). */
export const PROMPT_OPTIONS = 3;
/** Differing fields added to every option beyond the display fields: none, so options stay short; fields are added only where options would otherwise read the same. */
const EXTRA = 0;
const SHORT = 60;

type Row = Record<string, unknown>;
export interface OptionContext {
  timeZone: string;
  refLabel(field: string, id: string): string | undefined;
}

const RECORD_ID = /^[a-z]+_\d+$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T/;
const STAMPS = new Set(['createdAt', 'updatedAt']);
const isDate = (v: unknown): boolean => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(v);

/** "amountMinor" → "amount", "companyId" → "company", "dueDate" → "due date". */
const words = (field: string): string => field.replace(/(Id|Minor|At)$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();

/** One line per row without card metadata: text fields first (name, email, title…), ids only as a last resort. */
function plainLine(row: Row): string {
  const text = Object.entries(row)
    .filter(([k, v]) => typeof v === 'string' && v !== '' && v.length <= SHORT && k !== 'id' && !/Id$|At$|Date$/.test(k))
    .map(([, v]) => v as string);
  return (text.length ? text.slice(0, 3) : [String(row.id ?? '')]).join(' · ');
}

function money(minor: number, currency: unknown): string {
  const major = minor / 100;
  return typeof currency === 'string' && currency.length === 3
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(major) : major.toFixed(2);
}

/** A formatter for one field: the value as a person reads it, or undefined when there is nothing readable. */
function formatter(field: string, rows: Row[], card: EntityCard, ctx: OptionContext): (row: Row) => string | undefined {
  const day = (v: string): string => (INSTANT.test(v) ? new Date(v).toLocaleDateString('en-CA', { timeZone: ctx.timeZone }) : v);
  // the time of day is shown only when two different instants would otherwise read the same
  const instants = [...new Set(rows.map((r) => r[field]).filter((v): v is string => isDate(v)))];
  const withTime = new Set(instants.map(day)).size < instants.length;
  return (row) => {
    const v = row[field];
    if (typeof v === 'number') return card.moneyFields?.includes(field) ? money(v, row.currency) : String(v);
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (typeof v !== 'string' || v.trim() === '') return undefined;
    if (field === 'id') return undefined;
    if (/Id$/.test(field)) return ctx.refLabel(field, v);
    if (RECORD_ID.test(v)) return undefined;
    if (isDate(v)) return withTime && INSTANT.test(v) ? `${day(v)} ${new Date(v).toLocaleTimeString('en-GB', { timeZone: ctx.timeZone, hour: '2-digit', minute: '2-digit' })}` : day(v);
    const text = v.replace(/\s+/g, ' ').trim();
    if (text.length > SHORT) return field === 'body' || card.display?.includes(field) ? `${text.slice(0, SHORT - 1)}…` : undefined;
    return /^[a-z]+(_[a-z]+)+$/.test(text) ? text.replace(/_/g, ' ') : text;
  };
}

/** A bare number, date or yes/no means nothing without its field name. */
const needsLabel = (field: string, v: unknown, card: EntityCard): boolean =>
  typeof v === 'boolean' || isDate(v) || (typeof v === 'number' && !card.moneyFields?.includes(field));

/**
 * One option per row: its display fields, then a few other short fields that differ between the rows, then more of
 * them only for options that still read the same.
 */
export function clarifyOptions(rows: Row[], card: EntityCard | undefined, ctx: OptionContext): string[] {
  const display = card?.display;
  if (!card || !display?.length) return rows.map(plainLine);
  const formats = new Map<string, (row: Row) => string | undefined>();
  const format = (field: string, row: Row): string | undefined => {
    let f = formats.get(field);
    if (!f) formats.set(field, (f = formatter(field, rows, card, ctx)));
    return f(row);
  };
  const part = (field: string, row: Row, label: boolean): string[] => {
    const v = format(field, row);
    return v === undefined ? [] : [label || needsLabel(field, row[field], card) ? `${words(field)}: ${v}` : v];
  };
  const parts = rows.map((row) => {
    const person = ['firstName', 'lastName'].filter((f) => display.includes(f)).flatMap((f) => format(f, row) ?? []).join(' ');
    const shown = [...(person ? [person] : []), ...display.filter((f) => f !== 'firstName' && f !== 'lastName').flatMap((f) => part(f, row, false))];
    return shown.length ? shown : [plainLine(row)];
  });

  const known = card.fields.map((f) => f.name);
  const differing = [...new Set([...known, ...rows.flatMap((r) => Object.keys(r))])]
    .filter((f) => f !== 'id' && !display.includes(f) && !(f === 'currency' && card.moneyFields?.length)
      && new Set(rows.map((r) => format(f, r) ?? '')).size > 1)
    .sort((a, b) => Number(STAMPS.has(a)) - Number(STAMPS.has(b)));

  const line = (i: number): string => parts[i]!.join(' · ');
  const tied = (): number[] => {
    const lines = rows.map((_, i) => line(i));
    return lines.flatMap((l, i) => (lines.indexOf(l) !== lines.lastIndexOf(l) ? [i] : []));
  };
  differing.forEach((field, n) => {
    for (const i of n < EXTRA ? rows.keys() : tied()) parts[i]!.push(...part(field, rows[i]!, true));
  });
  for (const i of tied()) parts[i]!.push(`id: ${String(rows[i]!.id ?? i + 1)}`);
  return rows.map((_, i) => line(i));
}

/** "first name, email or company": what the user can add to tell records apart. */
function details(card: EntityCard | undefined): string | undefined {
  const names = (card?.display ?? []).map(words);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0];
}

export function clarifyQuestion(label: string, count: number, shown: number, card: EntityCard | undefined): string {
  const hint = details(card);
  if (count === 0) return `I couldn't find anything for "${label}". Can you give another detail${hint ? `, such as ${hint}` : ''}?`;
  if (count > MAX_OPTIONS) {
    return `"${label}" matched ${count} records; the list shows the first ${shown}. Which one did you mean? You can also give a detail${hint ? `, such as ${hint},` : ''} to narrow it.`;
  }
  return `"${label}" matched ${count} records. Which one did you mean?`;
}
