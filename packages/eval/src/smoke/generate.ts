/**
 * Smoke-test input generator (R-49). Builds an input for any ActionDef from its Zod input schema (zod v4
 * introspection via `_zod.def` / `_zod.bag`) and a seeded store, then drives the handler through up to
 * MAX_ATTEMPTS attempts (different records, minimal vs full optional fields) until one succeeds.
 *
 * No handler, factory, store or core code is touched; everything action-specific that the generator cannot
 * infer lives in ./overrides.ts.
 */
import { ActionError, outputShape, undeclaredFields } from '@askai/core';
import type { ActionDef as CoreActionDef, ModuleDef } from '@askai/core';
import { ENTITIES, createSeededStore } from '@askai/store';
import type { Store, StoreSnapshot } from '@askai/store';
import { OVERRIDES } from './overrides.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous action I/O, as in the registry
export type ActionDef = CoreActionDef<any, any, Store>;

export const MAX_ATTEMPTS = 25;
const DAY = 86_400_000;

/* ------------------------------ zod introspection ------------------------------ */

interface Bag {
  minimum?: number; maximum?: number; minLength?: number; maxLength?: number; format?: string;
  patterns?: Set<RegExp>;
}
type Def = Record<string, unknown> & { type: string };
export interface ZNode { _zod: { def: Def; bag?: Bag }; shape?: Record<string, ZNode> }

const def = (z: ZNode): Def => z._zod.def;
/** Constraint summary read from the schema's own checks (zod v4 keeps them on `def` and `def.checks[*]._zod.def`). */
function bagOf(z: ZNode): Bag {
  const out: Bag = { patterns: new Set() };
  const d = def(z);
  const apply = (c: Record<string, unknown>): void => {
    switch (c.check) {
      case 'greater_than': { const v = Number(c.value); out.minimum = Math.max(out.minimum ?? -Infinity, c.inclusive === false ? v + 1 : v); break; }
      case 'less_than': { const v = Number(c.value); out.maximum = Math.min(out.maximum ?? Infinity, c.inclusive === false ? v - 1 : v); break; }
      case 'min_length': out.minLength = Math.max(out.minLength ?? 0, Number(c.minimum)); break;
      case 'max_length': out.maxLength = Math.min(out.maxLength ?? Infinity, Number(c.maximum)); break;
      case 'length_equals': out.minLength = out.maxLength = Number(c.length); break;
      case 'string_format': {
        const f = String(c.format);
        if (f === 'regex') { if (c.pattern instanceof RegExp) out.patterns!.add(c.pattern); }
        else out.format = f;
        break;
      }
      case 'number_format': out.format = String(c.format); break;
      default:
    }
  };
  apply(d);
  for (const ch of (d.checks as { _zod?: { def: Record<string, unknown> } }[] | undefined) ?? []) if (ch._zod) apply(ch._zod.def);
  return out;
}

/** Strips optional/nullable/default/readonly wrappers; reports whether the field may be omitted. */
export function unwrap(z: ZNode): { node: ZNode; optional: boolean } {
  let cur = z;
  let optional = false;
  for (let i = 0; i < 12; i++) {
    const d = def(cur);
    if (d.type === 'optional' || d.type === 'default' || d.type === 'prefault') { optional = true; cur = d.innerType as ZNode; }
    else if (d.type === 'nullable' || d.type === 'readonly' || d.type === 'catch') cur = d.innerType as ZNode;
    else if (d.type === 'pipe') cur = d.in as ZNode;
    else if (d.type === 'lazy') cur = (d.getter as () => ZNode)();
    else break;
  }
  return { node: cur, optional };
}

export function requiredKeys(schema: unknown): string[] {
  const { node } = unwrap(schema as ZNode);
  if (def(node).type !== 'object' || !node.shape) return [];
  return Object.entries(node.shape).filter(([, v]) => !unwrap(v).optional).map(([k]) => k);
}

/* ------------------------------ id resolution ------------------------------ */

const USER_STEMS = new Set(['owner', 'host', 'user', 'author', 'instructor', 'manager', 'accountmanager', 'assignee', 'assignedto', 'createdby', 'member', 'agent', 'rep', 'assignedrep', 'actor', 'teammember']);
/** id fields that mean "another record of the action's own entity" (merge / compare / copy / link). */
const MERGE_STEMS = new Set(['winner', 'loser', 'source', 'target', 'from', 'to', 'survivor', 'duplicate', 'primary', 'secondary', 'other', 'sourceTag', 'targetTag', 'keep', 'merge', 'mergeinto', 'into', 'parent', 'clone', 'copy'].map((x) => x.toLowerCase()));
/** Fields that name a collection; paired with a record id field (recordId / refId / nested id). */
const POLY_NAME = /^(entity|entityType|recordType|refEntity|attachedToEntity|collection)$/;
const POLY_ID = /^(recordId|refId|attachedToId|includesRefId|targetId|subjectId)$/;
const POLY_ROTATION = ['contacts', 'companies', 'opportunities', 'leads', 'invoices', 'tasks'];
const ENTITY_KEYS = Object.keys(ENTITIES);
const LOWER_TO_KEY = new Map(ENTITY_KEYS.map((k) => [k.toLowerCase(), k]));

function plurals(stem: string): string[] {
  const s = stem.toLowerCase();
  const out = [s + 's', s + 'es'];
  if (s.endsWith('y')) out.unshift(s.slice(0, -1) + 'ies');
  return out;
}

/** field name -> collection (or undefined when unknown / embedded). */
function collFor(ctx: GenCtx, field: string): string | undefined {
  return ctx.hints.get(field) ?? collectionFor(field, ctx.action.entity);
}

export function collectionFor(field: string, actionEntity: string): string | undefined {
  if (field === 'id') return ENTITY_KEYS.includes(actionEntity) ? actionEntity : undefined;
  const m = /^(.*?)(Ids?)$/.exec(field);
  if (!m?.[1]) return undefined;
  const stem = m[1];
  const lower = stem.toLowerCase();
  if (USER_STEMS.has(lower)) return 'users';
  if (MERGE_STEMS.has(lower) && ENTITY_KEYS.includes(actionEntity)) return actionEntity;
  if (lower.endsWith('contact')) return 'contacts';
  if (lower === 'page' && actionEntity.toLowerCase().endsWith('pages')) return actionEntity;
  if (lower === 'plan' && ENTITY_KEYS.includes('membershipPlans') && actionEntity.startsWith('membership')) return 'membershipPlans';
  if (lower === 'cover' + 'media' || lower.endsWith('media')) return 'mediaAssets';
  for (const p of plurals(lower)) { const k = LOWER_TO_KEY.get(p); if (k) return k; }
  const suffix = ENTITY_KEYS.filter((k) => plurals(lower).some((p) => k.toLowerCase().endsWith(p)));
  if (suffix.length === 1) return suffix[0];
  if (suffix.length > 1) { const own = suffix.find((k) => k === actionEntity); return own ?? suffix[0]; }
  return undefined;
}

/** Pulls an embedded id (stage/step/block...) out of any chosen record, matching the array name to the stem. */
function subIdFrom(ctx: GenCtx, records: Record<string, unknown>[], stem: string): string | undefined {
  const s = stem.toLowerCase();
  for (const rec of records) {
    for (const [prop, val] of Object.entries(rec)) {
      if (!Array.isArray(val) || !prop.toLowerCase().includes(s)) continue;
      const first = pick(ctx, `sub:${s}`, val as (Record<string, unknown> | string)[]);
      if (first && typeof first === 'object' && typeof first.id === 'string') return first.id;
      if (typeof first === 'string') return first;
    }
  }
  return undefined;
}

/* ------------------------------ value generation ------------------------------ */

export interface GenCtx {
  store: Store;
  action: ActionDef;
  /** 0-based candidate rotation; larger values pick other records. */
  k: number;
  /** include optional fields */
  full: boolean;
  /** records chosen so far (for cross-field consistency and embedded ids) */
  chosen: Record<string, unknown>[];
  primary?: Record<string, unknown>;
  /** date-only formatting for `YYYY-MM-DD` style fields on alternate attempts */
  dateOnly: boolean;
  /** when set, only this optional field (by index among the object's optional keys) is included */
  single?: number;
  /** collection name used for polymorphic {entity, recordId} pairs */
  poly?: string;
  /** field name -> collection learned from NOT_FOUND errors on earlier attempts (action.entity can differ from what `id` means) */
  hints: Map<string, string>;
  /** the object being generated is itself an {entity, id} reference (id points into `poly`) */
  polyNested?: boolean;
  /** picks made so far per collection / embedded stem, so two id fields of one kind get different records */
  used: Map<string, number>;
}

/** Records of a collection ordered so different statuses interleave (state machines need varied states). */
function candidates(store: Store, coll: string): Record<string, unknown>[] {
  if (!store.has(coll)) return [];
  const all = store.c(coll).all() as unknown as Record<string, unknown>[];
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of all) {
    const g = String(r.status ?? r.stage ?? r.state ?? '');
    (groups.get(g) ?? groups.set(g, []).get(g)!).push(r);
  }
  const lists = [...groups.values()];
  const out: Record<string, unknown>[] = [];
  for (let i = 0; out.length < all.length && i < 40; i++) for (const l of lists) if (l[i]) out.push(l[i]!);
  return out;
}

function pick<T>(ctx: GenCtx, key: string, list: T[]): T | undefined {
  if (list.length === 0) return undefined;
  const n = ctx.used.get(key) ?? 0;
  ctx.used.set(key, n + 1);
  return list[(ctx.k + n) % list.length];
}

function futureIso(ctx: GenCtx, days: number): string {
  const d = new Date(ctx.store.clock.now().getTime() + days * DAY);
  return ctx.dateOnly ? d.toISOString().slice(0, 10) : d.toISOString();
}

function clamp(n: number, b: Bag): number {
  let v = n;
  if (b.minimum !== undefined && v < b.minimum) v = b.minimum;
  if (b.maximum !== undefined && v > b.maximum) v = b.maximum;
  return v;
}

/** Candidate strings for regex-constrained fields (HH:MM, YYYY-MM-DD, mime types, slugs, hex colours...). */
const PATTERN_GUESSES = (name: string): string[] => {
  const late = /(end|to|until)/i.test(name);
  return [late ? '17:00' : '09:00', '2026-12-24', 'image/png', '#3366ff', 'smoke-test', 'smoke_test', 'Smoke', '+919876543210', 'smoke.test@example.com', 'https://example.com', 'abc123', 'ABC123', '12345'];
};

function genString(name: string, node: ZNode, ctx: GenCtx): string {
  const b = bagOf(node);
  const n = name.toLowerCase();
  let s: string;
  if (b.format === 'email' || b.format === 'emailaddress' || n.includes('email')) s = 'smoke.test@example.com';
  else if (b.format === 'url' || /(url|link|href)$/.test(n)) s = 'https://example.com/smoke';
  else if (b.format === 'uuid') s = '123e4567-e89b-42d3-a456-426614174000';
  else if (b.format === 'datetime' || b.format === 'date' || /(at|date|from|to|start|end|until|time|deadline|due)$/.test(n) || n.startsWith('start') || n.startsWith('end')) {
    const late = /(to|end|until|deadline|due|dueat|dueDate)$/i.test(name) || n.startsWith('end');
    s = b.format === 'date' ? futureIso({ ...ctx, dateOnly: true }, late ? 8 : 7) : futureIso(ctx, late ? 8 : 7);
  }
  else if (n.includes('phone') || n === 'to' || n === 'mobile') s = '+919876543210';
  else if (n.includes('currency')) s = 'INR';
  else if (n.includes('timezone')) s = 'Asia/Kolkata';
  else if (n.includes('slug') || n.includes('domain') || n.includes('handle')) s = 'smoke-test';
  else if (n.includes('mimetype')) s = 'image/png';
  else if (n.includes('country')) s = 'IN';
  else if (n.includes('color') || n.includes('colour')) s = '#3366ff';
  else if (/(name|title|label|subject|query|q|text|keyword|search)$/.test(n)) s = 'Smoke test';
  else if (/(body|message|content|description|note|reason|comment|summary)/.test(n)) s = 'Smoke test message';
  else s = 'smoke';
  if (b.patterns && b.patterns.size > 0) {
    const guesses = [s, ...PATTERN_GUESSES(name)];
    s = guesses.find((g) => [...b.patterns!].every((re) => re.test(g))) ?? s;
  }
  if (b.minLength !== undefined) while (s.length < b.minLength) s += 'x';
  if (b.maxLength !== undefined) s = s.slice(0, b.maxLength);
  return s;
}

function genNumber(name: string, node: ZNode): number {
  const b = bagOf(node);
  const n = name.toLowerCase();
  let v = 1;
  if (/(minor|amount|price|total|cost|fee)/.test(n)) v = 1000;
  else if (/percent|rate|discount/.test(n)) v = 10;
  else if (/(limit|size|count|quantity|qty|max|seats|capacity|minutes|duration)/.test(n)) v = 10;
  else if (/(offset|index|position|order)/.test(n)) v = 0;
  else if (/(year)/.test(n)) v = 2027;
  v = clamp(v, b);
  if (b.format && /int/.test(b.format)) v = Math.round(v);
  return v;
}

export function genValue(name: string, raw: ZNode, ctx: GenCtx): unknown {
  const { node } = unwrap(raw);
  const d = def(node);
  switch (d.type) {
    case 'string': {
      if (POLY_NAME.test(name) && ctx.poly) return ctx.poly;
      const idv = genId(name, ctx);
      if (idv !== undefined) return idv;
      return genString(name, node, ctx);
    }
    case 'number': case 'int': return genNumber(name, node);
    case 'bigint': return 1n;
    case 'boolean': return true;
    case 'enum': return Object.values(d.entries as Record<string, string>)[0];
    case 'literal': return (d.values as unknown[])[0];
    case 'null': return null;
    case 'date': return new Date(ctx.store.clock.now().getTime() + 7 * DAY);
    case 'array': {
      const elName = /Ids$/.test(name) ? name.replace(/Ids$/, 'Id') : name;
      if (/Ids$/.test(name)) {
        const all = embeddedAll(ctx, name);
        if (all && ctx.k % 2 === 0) return all;
        const coll = collFor(ctx, name);
        const rec = coll ? pick(ctx, coll, candidates(ctx.store, coll)) : undefined;
        if (rec) { ctx.chosen.push(rec); return [rec.id]; }
      }
      const el = genValue(elName, d.element as ZNode, ctx);
      const min = bagOf(node).minLength ?? 1;
      return Array.from({ length: Math.max(1, min) }, () => el);
    }
    case 'object': return genObject(node, ctx, false);
    case 'record': return {};
    case 'tuple': return (d.items as ZNode[]).map((it, i) => genValue(`${name}${i}`, it, ctx));
    case 'union': return genValue(name, (d.options as ZNode[])[0]!, ctx);
    case 'any': case 'unknown': return 'smoke';
    default: return undefined;
  }
}

/** Embedded sub-records of the primary record whose array property matches the field stem (stages for stageId). */
function embeddedArray(ctx: GenCtx, name: string): { id: string }[] | undefined {
  if (!ctx.primary) return undefined;
  const stem = name.replace(/Ids?$/, '').toLowerCase();
  if (!stem) return undefined;
  for (const [prop, val] of Object.entries(ctx.primary)) {
    if (Array.isArray(val) && val.length > 0 && prop.toLowerCase().includes(stem) && val.every((e) => e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string')) return val as { id: string }[];
  }
  return undefined;
}
function embeddedOne(ctx: GenCtx, name: string): string | undefined {
  const arr = embeddedArray(ctx, name);
  return arr ? pick(ctx, `emb:${name}`, arr)?.id : undefined;
}
/** Every embedded id, reversed, so reorder actions get a genuine permutation of the existing ids. */
function embeddedAll(ctx: GenCtx, name: string): string[] | undefined {
  const arr = embeddedArray(ctx, name);
  return arr && arr.length > 1 ? arr.map((e) => e.id).reverse() : undefined;
}

function genId(name: string, ctx: GenCtx): string | undefined {
  if (!/(^id$|Id$)/.test(name)) return undefined;
  if (ctx.poly && (POLY_ID.test(name) || (name === 'id' && ctx.polyNested))) {
    const rec = pick(ctx, `poly:${ctx.poly}`, candidates(ctx.store, ctx.poly));
    if (rec) { ctx.chosen.push(rec); return rec.id as string; }
  }
  const emb = name !== 'id' ? embeddedOne(ctx, name) : undefined;
  if (emb !== undefined && !ctx.hints.has(name)) return emb;
  const coll = collFor(ctx, name);
  // value shared with the primary record wins (keeps contactId/companyId etc. consistent)
  if (name !== 'id' && ctx.primary && typeof ctx.primary[name] === 'string') return ctx.primary[name] as string;
  if (coll) {
    const rec = pick(ctx, coll, candidates(ctx.store, coll));
    if (rec) {
      ctx.chosen.push(rec);
      if (name === 'id' || !ctx.primary) ctx.primary = ctx.primary ?? rec;
      return rec.id as string;
    }
    return undefined;
  }
  const stem = name.replace(/Id$/, '');
  return subIdFrom(ctx, ctx.primary ? [ctx.primary, ...ctx.chosen] : ctx.chosen, stem);
}

function genObject(node: ZNode, ctx: GenCtx, top: boolean): Record<string, unknown> {
  const shape = node.shape ?? {};
  const entries = Object.entries(shape);
  const out: Record<string, unknown> = {};
  // `id` first so the primary record is known before dependent fields are resolved
  entries.sort(([a], [b]) => (a === 'id' ? -1 : b === 'id' ? 1 : /Id$/.test(a) === /Id$/.test(b) ? 0 : /Id$/.test(a) ? -1 : 1));
  const hasPolyName = entries.some(([k]) => POLY_NAME.test(k));
  const prevPoly = ctx.poly;
  const prevNested = ctx.polyNested;
  if (hasPolyName) {
    ctx.poly = POLY_ROTATION[ctx.k % POLY_ROTATION.length];
    ctx.polyNested = !top && 'id' in shape;
  }
  const optKeys = entries.filter(([, v]) => unwrap(v).optional).map(([k]) => k);
  for (const [k, v] of entries) {
    const { optional } = unwrap(v);
    if (optional && !ctx.full && !(top && ctx.single !== undefined && optKeys[ctx.single] === k)) continue;
    const val = genValue(k, v, ctx);
    if (val !== undefined) out[k] = val;
  }
  if (hasPolyName && !top) { ctx.poly = prevPoly; ctx.polyNested = prevNested; }
  return out;
}

export function generateInput(action: ActionDef, store: Store, attempt: number, hints: Map<string, string> = new Map()): unknown {
  const ov = OVERRIDES[action.id];
  if (ov) return ov(store);
  const { node } = unwrap(action.input as unknown as ZNode);
  // modes: minimal, full, then up to 3 "only optional field #i" variants (for exactly-one-of rules)
  const optCount = def(node).type === 'object' ? Object.values(node.shape ?? {}).filter((v) => unwrap(v).optional).length : 0;
  const nModes = 2 + (optCount > 1 ? Math.min(3, optCount) : 0);
  // attempts 0..nModes-1 try every mode on the first candidate record; after that alternate minimal/full while
  // walking through further candidate records (so state-machine guards get many different record states).
  const mode = attempt < nModes ? attempt : (attempt - nModes) % 2;
  const k = attempt < nModes ? 0 : 1 + Math.floor((attempt - nModes) / 2);
  const ctx: GenCtx = { store, action, k, full: mode === 1, chosen: [], dateOnly: k % 2 === 1, used: new Map(), hints };
  if (mode >= 2) ctx.single = mode - 2;
  if (def(node).type !== 'object') return genValue('input', node, ctx);
  return genObject(node, ctx, true);
}

/* ------------------------------ running ------------------------------ */

export type Outcome = 'success' | 'typed-error' | 'fail';

export interface AttemptLog { n: number; status: 'ok' | 'typed-error' | 'input-invalid' | 'crash' | 'bad-output' | 'noop-write' | 'read-mutated'; code?: string; detail?: string }

export interface ActionResult {
  id: string;
  moduleId: string;
  name: string;
  risk: string;
  outcome: Outcome;
  attempts: number;
  errorCodes: string[];
  failure?: string;
  input?: unknown;
  stack?: string;
  override: boolean;
  log: AttemptLog[];
}

/** Documented idempotent no-ops: a successful write may leave the store byte-identical. */
export const NOOP_WRITE_ALLOWED: Record<string, string> = {};

export function makeActor(store: Store): { userId: string; name: string; role: string } {
  const u = store.c('users').all().find((x) => x.status === 'active') ?? store.c('users').all()[0]!;
  return { userId: u.id, name: u.name, role: u.role };
}

/**
 * One seeded store is built once; every attempt starts with `store.restore(base)`, which is byte-identical to a
 * fresh `createSeededStore()` (same hash) but ~15x cheaper.
 */
let shared: { store: Store; snap: StoreSnapshot; hash: string } | undefined;
function baseStore(): { store: Store; snap: StoreSnapshot; hash: string } {
  if (!shared) { const store = createSeededStore(); shared = { store, snap: store.snapshot(), hash: store.hash() }; }
  return shared;
}

/** NOT_FOUND {entity,id}: the field holding that id actually points into `entity`, not the action's own entity. */
function learnHint(hints: Map<string, string>, input: unknown, e: ActionError): void {
  const det = e.details as { entity?: unknown; id?: unknown } | undefined;
  if (e.code !== 'NOT_FOUND' || typeof det?.entity !== 'string' || typeof det.id !== 'string' || typeof input !== 'object' || input === null) return;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (v === det.id || (Array.isArray(v) && v.includes(det.id))) hints.set(k, det.entity);
  }
}

export async function runAction(action: ActionDef, mod: ModuleDef<Store>): Promise<ActionResult> {
  void mod;
  const { store, snap, hash: baseHash } = baseStore();
  const actor = makeActor(store);
  const res: ActionResult = {
    id: action.id, moduleId: action.moduleId, name: action.name, risk: action.risk,
    outcome: 'typed-error', attempts: 0, errorCodes: [], override: action.id in OVERRIDES, log: [],
  };
  let sawValidInput = false;
  const hints = new Map<string, string>();
  const clock = store.clock as unknown as { advance?: (ms: number) => void; now(): Date };
  const t0 = clock.now().getTime();
  for (let n = 0; n < MAX_ATTEMPTS; n++) {
    store.restore(snap);
    clock.advance?.(t0 - clock.now().getTime()); // overrides may move the frozen clock; always start at the base time
    res.attempts = n + 1;
    let input: unknown;
    try { input = generateInput(action, store, n, hints); }
    catch (e) { res.log.push({ n, status: 'crash', detail: `generator: ${String(e)}` }); continue; }
    const parsed = action.input.safeParse(input);
    if (!parsed.success) {
      res.log.push({ n, status: 'input-invalid', detail: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      if (action.id in OVERRIDES) break;
      continue;
    }
    sawValidInput = true;
    const before = action.id in OVERRIDES ? store.hash() : baseHash; // overrides may seed extra state first
    let out: unknown;
    try {
      out = await action.handler(parsed.data, { store, clock: store.clock, actor, idempotencyKey: `smoke:${action.id}:${n}` });
    } catch (e) {
      if (e instanceof ActionError) {
        res.errorCodes.push(e.code);
        learnHint(hints, input, e);
        res.log.push({ n, status: 'typed-error', code: e.code, detail: e.message.slice(0, 160) });
        if (action.id in OVERRIDES) break;
        continue;
      }
      res.outcome = 'fail';
      res.input = input;
      res.failure = `non-ActionError thrown: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`;
      if (e instanceof Error) res.stack = e.stack?.split('\n').slice(0, 8).join('\n');
      res.log.push({ n, status: 'crash', detail: res.failure });
      return res;
    }
    const outParse = action.output.safeParse(out);
    if (!outParse.success) {
      res.outcome = 'fail';
      res.input = input;
      res.failure = `output failed schema: ${outParse.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`;
      res.log.push({ n, status: 'bad-output', detail: res.failure });
      return res;
    }
    // the validator trusts declared outputs (D-28), so handlers may not return fields the schema leaves out
    const extra = undeclaredFields(outputShape(action.output), out);
    if (extra.length > 0) {
      res.outcome = 'fail';
      res.input = input;
      res.failure = `output has fields its schema does not declare: ${extra.join(', ')}`;
      res.log.push({ n, status: 'bad-output', detail: res.failure });
      return res;
    }
    const after = store.hash();
    if (action.risk === 'read') {
      if (after !== before) {
        res.outcome = 'fail'; res.input = input; res.failure = 'read action changed the store hash';
        res.log.push({ n, status: 'read-mutated', detail: res.failure });
        return res;
      }
    } else if (after === before && !(action.id in NOOP_WRITE_ALLOWED)) {
      res.log.push({ n, status: 'noop-write', detail: 'handler succeeded but store hash unchanged' });
      res.failure = 'write succeeded without changing the store hash or outbox';
      res.input = input;
      continue;
    }
    res.outcome = 'success';
    res.input = input;
    delete res.failure;
    res.log.push({ n, status: 'ok' });
    return res;
  }
  if (res.failure) res.outcome = 'fail';
  else if (!sawValidInput) { res.outcome = 'fail'; res.failure = 'generator never produced schema-valid input'; }
  return res;
}
