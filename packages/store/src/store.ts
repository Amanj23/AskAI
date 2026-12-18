import { createHash } from 'node:crypto';
import { ActionError } from '@askai/core';
import type { Clock } from '@askai/core';
import { ENTITIES, ENTITY_KEYS } from './entities/index.ts';
import type { EntityKey, EntityTypes, OutboxItem } from './entities/index.ts';

export interface Change<T> {
  entity: string;
  id: string;
  before: T | null;
  after: T | null;
}

export interface AuditEntry {
  at: string;
  entity: string;
  id: string;
  op: 'insert' | 'update' | 'delete';
  before: unknown;
  after: unknown;
}

export interface StoreSnapshot {
  collections: Record<string, unknown[]>;
  counters: Record<string, number>;
  audit: AuditEntry[];
  idempotency: [string, string][];
}

type Timestamped = { createdAt?: string; updatedAt?: string };
export type InsertInput<T> = Omit<T, 'id' | 'createdAt' | 'updatedAt'> & {
  id?: string;
  createdAt?: string;
  updatedAt?: string;
};

interface Schema<T> {
  safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}

const clone = <T>(v: T): T => structuredClone(v);

/** Canonical JSON: object keys sorted, so equal data always hashes equally. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const o = val as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
    }
    return val;
  });
}

export class Collection<T extends { id: string }> {
  readonly name: string;
  readonly prefix: string;
  private records = new Map<string, T>();
  private counter = 0;

  constructor(
    name: string,
    prefix: string,
    private readonly schema: Schema<T>,
    private readonly clock: Clock,
    private readonly audit: AuditEntry[],
  ) {
    this.name = name;
    this.prefix = prefix;
  }

  private validate(record: unknown): T {
    const res = this.schema.safeParse(record);
    if (!res.success) {
      const issues = res.error.issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`);
      throw new ActionError('VALIDATION', `Invalid ${this.name} record: ${issues.join('; ')}`, { issues });
    }
    return res.data;
  }

  private log(op: AuditEntry['op'], id: string, before: T | null, after: T | null): void {
    this.audit.push({
      at: this.clock.now().toISOString(),
      entity: this.name,
      id,
      op,
      before: before === null ? null : clone(before),
      after: after === null ? null : clone(after),
    });
  }

  private idFor(n: number): string {
    return `${this.prefix}_${String(n).padStart(4, '0')}`;
  }

  /** Returns the id the next insert without an explicit id will get. */
  nextId(): string {
    return this.idFor(this.counter + 1);
  }

  insert(data: InsertInput<T>): T {
    const nowIso = this.clock.now().toISOString();
    const explicit = (data as { id?: string }).id;
    let id: string;
    if (explicit !== undefined) {
      if (this.records.has(explicit)) throw new ActionError('CONFLICT', `${this.name} ${explicit} already exists`);
      id = explicit;
      const m = new RegExp(`^${this.prefix}_(\\d+)$`).exec(explicit);
      if (m?.[1] !== undefined) this.counter = Math.max(this.counter, Number(m[1]));
    } else {
      this.counter += 1;
      id = this.idFor(this.counter);
    }
    const ts = data as Timestamped;
    const record = this.validate({ ...data, id, createdAt: ts.createdAt ?? nowIso, updatedAt: ts.updatedAt ?? nowIso });
    this.records.set(id, record);
    this.log('insert', id, null, record);
    return record;
  }

  get(id: string): T | undefined {
    return this.records.get(id);
  }

  require(id: string): T {
    const r = this.records.get(id);
    if (!r) throw new ActionError('NOT_FOUND', `${this.name} ${id} not found`, { entity: this.name, id });
    return r;
  }

  update(id: string, patch: Partial<T>): Change<T> {
    const before = this.require(id);
    const touched = 'updatedAt' in patch ? {} : { updatedAt: this.clock.now().toISOString() };
    const after = this.validate({ ...before, ...patch, ...touched, id });
    this.records.set(id, after);
    this.log('update', id, before, after);
    return { entity: this.name, id, before, after };
  }

  delete(id: string): Change<T> {
    const before = this.require(id);
    this.records.delete(id);
    this.log('delete', id, before, null);
    return { entity: this.name, id, before, after: null };
  }

  find(pred: (r: T) => boolean): T[] {
    const out: T[] = [];
    for (const r of this.records.values()) if (pred(r)) out.push(r);
    return out;
  }

  all(): T[] {
    return [...this.records.values()];
  }

  count(pred?: (r: T) => boolean): number {
    if (!pred) return this.records.size;
    let n = 0;
    for (const r of this.records.values()) if (pred(r)) n += 1;
    return n;
  }

  /** @internal used by Store.snapshot/restore */
  dump(): { records: T[]; counter: number } {
    return { records: clone(this.all()), counter: this.counter };
  }

  /** @internal */
  load(records: T[], counter: number): void {
    this.records = new Map(clone(records).map((r) => [r.id, r]));
    this.counter = counter;
  }
}

export class Store {
  readonly clock: Clock;
  readonly audit: AuditEntry[] = [];
  /** idempotencyKey -> id of the record it created (handlers use this to avoid duplicates). */
  idempotency = new Map<string, string>();
  private readonly collections = new Map<EntityKey, Collection<{ id: string }>>();
  readonly outbox: Collection<OutboxItem>;

  constructor(clock: Clock) {
    this.clock = clock;
    for (const key of ENTITY_KEYS) {
      const d = ENTITIES[key];
      this.collections.set(key, new Collection(key, d.prefix, d.schema as Schema<{ id: string }>, clock, this.audit));
    }
    this.outbox = this.c('outbox');
  }

  c<K extends EntityKey>(name: K): Collection<EntityTypes[K]> {
    const col = this.collections.get(name);
    if (!col) throw new ActionError('INTERNAL', `Unknown collection ${name}`);
    return col as unknown as Collection<EntityTypes[K]>;
  }

  /** Looks up a collection by a runtime string (e.g. an entity name in a record reference). */
  has(name: string): name is EntityKey {
    return this.collections.has(name as EntityKey);
  }

  keys(): EntityKey[] {
    return [...ENTITY_KEYS];
  }

  snapshot(): StoreSnapshot {
    const collections: Record<string, unknown[]> = {};
    const counters: Record<string, number> = {};
    for (const [name, col] of this.collections) {
      const d = col.dump();
      collections[name] = d.records;
      counters[name] = d.counter;
    }
    return { collections, counters, audit: clone(this.audit), idempotency: [...this.idempotency.entries()] };
  }

  restore(s: StoreSnapshot): void {
    for (const [name, col] of this.collections) {
      col.load((s.collections[name] ?? []) as { id: string }[], s.counters[name] ?? 0);
    }
    this.audit.length = 0;
    this.audit.push(...clone(s.audit));
    this.idempotency = new Map(s.idempotency);
  }

  hash(): string {
    const data: Record<string, unknown[]> = {};
    for (const key of [...ENTITY_KEYS].sort()) data[key] = this.c(key).all();
    return createHash('sha256').update(canonicalJson(data)).digest('hex');
  }
}
