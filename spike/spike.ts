/**
 * C1.5 planner spike (throwaway harness; findings go to spike/FINDINGS.md).
 *
 *   tsx spike/spike.ts render              -> spike/prompts/<case>.txt   (system + user, for inspection or a stand-in model)
 *   tsx spike/spike.ts validate            -> checks spike/out/<case>.json against the DSL rules + case expectations
 *   tsx spike/spike.ts live [model]        -> calls the Anthropic API for every case, writes spike/out/, records latency/tokens
 *                                             (needs ANTHROPIC_API_KEY in the environment; never commit it)
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
type ActionCard = { id: string; name: string; description: string; risk: string; input: Record<string, string> };
type Case = { name: string; message: string; context: string; expect: Record<string, unknown> };

const actions: ActionCard[] = JSON.parse(readFileSync(join(DIR, 'actions.json'), 'utf8'));
const cases: Case[] = JSON.parse(readFileSync(join(DIR, 'cases.json'), 'utf8'));
const byId = new Map(actions.map((a) => [a.id, a]));

function system(): string {
  const tpl = readFileSync(join(DIR, 'planner-prompt.md'), 'utf8');
  const acts = actions
    .map((a) => `- ${a.id} ${a.name} [${a.risk}]: ${a.description}\n  input: ${JSON.stringify(a.input)}`)
    .join('\n');
  return tpl.replace('{{ENTITY_CARDS}}', readFileSync(join(DIR, 'entities.md'), 'utf8').trim()).replace('{{ACTIONS}}', acts);
}
function user(c: Case): string {
  return `CONTEXT: ${c.context}\nNOW: 2026-12-17T10:00:00+05:30 (Thursday), business time zone Asia/Kolkata\n\nUSER: ${c.message}`;
}

/* ---------------- validation ---------------- */
const DATES = /^@(now|today|tomorrow|lastWeek\.(start|end)|thisWeek\.(start|end)|today[+-]\d+d)$/;
const OPS: Record<string, string[]> = {
  filter: ['from', 'where'], exclude: ['from', 'by', 'in'], intersect: ['from', 'by', 'with'], pick: ['from', 'fields'],
  dedupe: ['from', 'by'], sort: ['from', 'by', 'dir'], limit: ['from', 'n'], group_count: ['from', 'by'],
  assign_round_robin: ['items', 'to', 'as'], if: ['cond', 'then'], replan: ['after', 'reason'],
};
type Step = Record<string, unknown> & { id: string };

function collectStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectStrings(x, out));
  return out;
}

function validate(c: Case, raw: string): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = []; const warnings: string[] = [];
  let out: Record<string, unknown>;
  try { out = JSON.parse(raw.trim().replace(/^```(json)?|```$/g, '')); } catch (e) { return { ok: false, errors: [`invalid JSON: ${(e as Error).message}`], warnings }; }
  const exp = c.expect;
  const types = Array.isArray(exp.type) ? (exp.type as string[]) : [exp.type as string];
  if (!types.includes(out.type as string)) errors.push(`type ${String(out.type)} not in [${types.join(',')}]`);
  if (out.type !== 'plan') return { ok: errors.length === 0, errors, warnings };

  const steps = ((out.plan as { steps?: Step[] })?.steps ?? []) as Step[];
  const seen = new Set<string>();
  for (const s of steps) {
    if (!s.id || seen.has(s.id)) errors.push(`step id missing/duplicate: ${s.id}`);
    if (!s.label) warnings.push(`${s.id}: no label`);
    if ('action' in s) {
      const a = byId.get(s.action as string);
      if (!a) { errors.push(`${s.id}: unknown action ${String(s.action)}`); }
      else {
        const args = (s.args ?? {}) as Record<string, unknown>;
        for (const k of Object.keys(args)) if (!(k in a.input)) errors.push(`${s.id}: ${a.id} has no arg "${k}"`);
        for (const [k, t] of Object.entries(a.input)) if (t.split(' ')[0]!.endsWith('!') && !(k in args)) errors.push(`${s.id}: missing required arg "${k}"`);
        if (typeof args.limit === 'number' && (args.limit < 1 || args.limit > 200)) errors.push(`${s.id}: limit ${args.limit} out of range 1-200`);
        if (s.action === 'M06.A01' && s.forEach && !('relatedEntity' in args)) warnings.push(`${s.id}: task created per item without relatedEntity`);
      }
      if (s.forEach !== undefined && !(typeof s.forEach === 'string' && s.forEach.startsWith('$s'))) errors.push(`${s.id}: bad forEach`);
    } else if ('op' in s) {
      const req = OPS[s.op as string];
      if (!req) errors.push(`${s.id}: unknown op ${String(s.op)}`);
      else for (const k of req) if (!(k in s)) errors.push(`${s.id}: op ${String(s.op)} missing "${k}"`);
    } else errors.push(`${s.id}: neither action nor op`);

    for (const str of collectStrings({ ...s, label: undefined })) {
      for (const m of str.matchAll(/\$(s\d+|item)\b/g)) {
        const ref = m[1]!;
        if (ref === 'item') { if (!('forEach' in s)) errors.push(`${s.id}: $item used outside forEach`); }
        else if (!seen.has(ref)) errors.push(`${s.id}: reference to ${ref} which is not an earlier step`);
      }
      if (str.startsWith('@') && !DATES.test(str)) errors.push(`${s.id}: unknown symbolic date ${str}`);
      if (/^20\d\d-\d\d-\d\d/.test(str)) warnings.push(`${s.id}: literal date ${str} (should be symbolic)`);
    }
    seen.add(s.id);
  }

  const used = steps.filter((s) => 'action' in s).map((s) => s.action as string);
  const ops = steps.filter((s) => 'op' in s).map((s) => s.op as string);
  for (const id of (exp.include as string[] | undefined) ?? []) if (!used.includes(id)) errors.push(`expected action ${id}`);
  const any = exp.includeAny as string[] | undefined;
  if (any && !any.some((id) => used.includes(id))) errors.push(`expected one of ${any.join(',')}`);
  for (const id of (exp.exclude as string[] | undefined) ?? []) if (used.includes(id)) errors.push(`forbidden action ${id}`);
  for (const id of (exp.excludeCreate as string[] | undefined) ?? []) if (used.includes(id)) errors.push(`follow-up re-created records with ${id} (duplicates)`);
  for (const op of (exp.ops as string[] | undefined) ?? []) if (!ops.includes(op)) errors.push(`expected operator ${op}`);
  for (const id of (exp.forEach as string[] | undefined) ?? []) if (!steps.some((s) => s.action === id && s.forEach)) errors.push(`expected ${id} with forEach`);
  const all = JSON.stringify(steps);
  for (const m of (exp.mentions as string[] | undefined) ?? []) if (!all.includes(m)) errors.push(`expected plan to mention ${m}`);
  return { ok: errors.length === 0, errors, warnings };
}

/* ---------------- live ---------------- */
async function live(model: string): Promise<void> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY not set');
  const sys = system();
  mkdirSync(join(DIR, 'out'), { recursive: true });
  const rows: string[] = ['case,ms,input_tokens,cache_read,cache_write,output_tokens'];
  for (const c of cases) {
    const t0 = performance.now();
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model, max_tokens: 2000, temperature: 0,
        system: [{ type: 'text', text: sys, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: user(c) }],
      }),
    });
    const ms = Math.round(performance.now() - t0);
    const body = (await res.json()) as { content?: { text?: string }[]; usage?: Record<string, number>; error?: unknown };
    if (!res.ok) throw new Error(`API ${res.status}: ${JSON.stringify(body.error)}`);
    writeFileSync(join(DIR, 'out', `${c.name}.json`), body.content?.[0]?.text ?? '');
    const u = body.usage ?? {};
    rows.push([c.name, ms, u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, u.output_tokens].join(','));
    console.log(`${c.name}: ${ms} ms`);
  }
  writeFileSync(join(DIR, 'out', `latency-${model}.csv`), rows.join('\n') + '\n');
}

/* ---------------- main ---------------- */
const mode = process.argv[2] ?? 'validate';
if (mode === 'render') {
  mkdirSync(join(DIR, 'prompts'), { recursive: true });
  const sys = system();
  for (const c of cases) writeFileSync(join(DIR, 'prompts', `${c.name}.txt`), `=== SYSTEM ===\n${sys}\n\n=== USER ===\n${user(c)}\n`);
  console.log(`rendered ${cases.length} prompts; system prompt ~${Math.round(sys.length / 4)} tokens`);
} else if (mode === 'validate') {
  let pass = 0;
  for (const c of cases) {
    const f = join(DIR, 'out', `${c.name}.json`);
    if (!existsSync(f)) { console.log(`- ${c.name}: no output`); continue; }
    const r = validate(c, readFileSync(f, 'utf8'));
    if (r.ok) pass++;
    console.log(`${r.ok ? 'PASS' : 'FAIL'} ${c.name}${r.errors.length ? '\n    ' + r.errors.join('\n    ') : ''}${r.warnings.length ? '\n    (warn) ' + r.warnings.join('\n    (warn) ') : ''}`);
  }
  console.log(`\n${pass}/${cases.length} valid`);
} else if (mode === 'live') {
  await live(process.argv[3] ?? 'claude-sonnet-5-5');
}
