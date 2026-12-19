/**
 * M18 Forms. Catalog: "Capture structured input through reusable forms."
 * Submissions are keyed by field LABEL (as the seed does). A form must be published to accept submissions
 * and needs at least one field to be published.
 */
import { z } from 'zod';
import type { EntityTypes } from '@askai/store';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, transitionAction, customAction, assertRef, eq, inList, contains,
} from '../factories/index.ts';
import { iso, upd, type Ctx } from './_shared-b.ts';

type Form = EntityTypes['forms'];
type Field = Form['fields'][number];

const status = z.enum(['draft', 'published']);
const fieldType = z.enum(['text', 'email', 'phone', 'textarea', 'dropdown', 'checkbox', 'date']);
const TEXTUAL = ['text', 'email', 'phone', 'textarea'];

const fieldInput = z.object({
  label: z.string().min(1).max(120),
  type: fieldType,
  required: z.boolean().default(false),
  options: z.array(z.string().min(1).max(120)).max(50).default([]).describe('choices; required (at least 1) for dropdown'),
});
type FieldInput = z.infer<typeof fieldInput>;

const nextFieldId = (fields: Field[]): string => `fld_${fields.reduce((m, f) => Math.max(m, Number(/(\d+)$/.exec(f.id)?.[1] ?? 0)), 0) + 1}`;
const reorder = (fields: Field[]): Field[] => fields.map((f, order) => ({ ...f, order }));
const sorted = (fields: Field[]): Field[] => [...fields].sort((a, b) => a.order - b.order);

function checkField(f: { label: string; type: Field['type']; options: string[] }, others: Field[]): void {
  if (f.type === 'dropdown' && f.options.length === 0) throw new ActionError('VALIDATION', `Dropdown field "${f.label}" needs at least one option`);
  if (f.type !== 'dropdown' && f.options.length > 0) throw new ActionError('VALIDATION', `Only dropdown fields take options ("${f.label}" is ${f.type})`);
  if (others.some((o) => o.label.toLowerCase() === f.label.toLowerCase())) throw new ActionError('CONFLICT', `The form already has a field labelled "${f.label}"`);
}

const toField = (fi: FieldInput, id: string, order: number): Field => ({
  id, label: fi.label, type: fi.type, required: fi.required, order, options: fi.options,
  validation: { minLength: null, maxLength: null, pattern: null },
});

const formOut = z.object({ id: z.string(), status }).passthrough();

/** Validates one submitted value against its field; returns an error message or null. */
function fieldError(f: Field, value: string): string | null {
  const v = value.trim();
  if (v === '') return f.required ? `${f.label} is required` : null;
  if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `${f.label} must be a valid email`;
  if (f.type === 'phone' && !/^\+?[\d\s().-]{7,20}$/.test(v)) return `${f.label} must be a valid phone number`;
  if (f.type === 'date' && !(/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)))) return `${f.label} must be a date (YYYY-MM-DD)`;
  if (f.type === 'checkbox' && v !== 'true' && v !== 'false') return `${f.label} must be "true" or "false"`;
  if (f.type === 'dropdown' && !f.options.includes(v)) return `${f.label} must be one of: ${f.options.join(', ')}`;
  const { minLength, maxLength, pattern } = f.validation;
  if (minLength !== null && v.length < minLength) return `${f.label} must be at least ${minLength} characters`;
  if (maxLength !== null && v.length > maxLength) return `${f.label} must be at most ${maxLength} characters`;
  if (pattern !== null && !new RegExp(pattern).test(v)) return `${f.label} does not match the required format`;
  return null;
}

function assertPublishedForm(ctx: Ctx, id: string): Form {
  const f = assertRef(ctx.store, 'forms', id);
  if (f.status !== 'published') throw new ActionError('GUARD_FAILED', `Form ${f.id} is ${f.status}; publish it first`);
  return f;
}

export default defineModule({
  id: 'M18',
  key: 'forms',
  name: 'Forms',
  description: 'Capture structured input through reusable forms.',
  entity: 'forms',
  stateMachine: { draft: ['published'] },
  actions: [
    createAction({
      id: 'M18.A01', name: 'Create form',
      description: 'Create a draft form with optional fields (label, type text/email/phone/textarea/dropdown/checkbox/date, required, options for dropdowns). Publish it to start accepting submissions.',
      synonyms: ['new form', 'build a lead capture form', 'make a contact form', 'set up an intake form'],
      overlapGroup: 'create',
      useWhen: 'Creating a form. For questionnaires with branching use Create survey.',
      entity: 'forms',
      input: z.object({ name: z.string().min(1).max(160), fields: z.array(fieldInput).max(60).default([]) }),
      validate: (i) => {
        const done: Field[] = [];
        i.fields.forEach((fi, n) => {
          checkField(fi, done);
          done.push(toField(fi, `fld_${n + 1}`, n));
        });
      },
      build: (i) => ({ name: i.name, status: 'draft' as const, fields: i.fields.map((fi, n) => toField(fi, `fld_${n + 1}`, n)) }),
    }),

    getAction({
      id: 'M18.A02', name: 'Get form definition',
      description: 'Fetch one form by id: status and its ordered fields with types, required flags, options and validation rules.',
      synonyms: ['show form', 'form fields', 'open form'],
      overlapGroup: 'get',
      useWhen: 'You have a form id. For the responses use List form submissions.',
      entity: 'forms',
    }),

    searchAction({
      id: 'M18.A03', name: 'List forms',
      description: 'List forms, filtered by name text or status.',
      synonyms: ['show forms', 'find forms', 'published forms', 'which forms do we have'],
      overlapGroup: 'search',
      useWhen: 'Browsing or looking up forms.',
      entity: 'forms',
      textFields: ['name'],
      filters: {
        status: eq('status', status),
        statuses: inList('status', z.array(status)),
        name: contains('name', z.string()),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M18.A04', name: 'Add form field',
      description: 'Add a field to a form at a 0-based position (default: the end). Labels must be unique within the form; dropdowns need options.',
      synonyms: ['add a question to the form', 'new form field', 'append input to form', 'add a dropdown to the form'],
      needs: ['M18.A03'],
      entity: 'forms',
      risk: 'write',
      input: z.object({ id: z.string(), field: fieldInput, position: z.number().int().min(0).optional() }),
      output: formOut,
      handler: (i, ctx) => {
        const f = assertRef(ctx.store, 'forms', i.id);
        checkField(i.field, f.fields);
        const fields = sorted(f.fields);
        if (i.position !== undefined && i.position > fields.length) throw new ActionError('VALIDATION', `position ${i.position} is beyond the end (${fields.length} fields)`);
        fields.splice(i.position ?? fields.length, 0, toField(i.field, nextFieldId(f.fields), 0));
        return upd(ctx, 'forms', f.id, { fields: reorder(fields) });
      },
    }),

    customAction({
      id: 'M18.A05', name: 'Update form field',
      description: 'Change a field\'s label, type, required flag or options. Only the properties you pass change; validation rules are kept (cleared when the type stops being text-like).',
      synonyms: ['edit form field', 'rename form field', 'make field required', 'change field type'],
      needs: ['M18.A02'],
      entity: 'forms',
      risk: 'write',
      input: z.object({
        id: z.string(), fieldId: z.string(), label: z.string().min(1).max(120).optional(), type: fieldType.optional(),
        required: z.boolean().optional(), options: z.array(z.string().min(1).max(120)).max(50).optional(),
      }),
      output: formOut,
      handler: (i, ctx) => {
        const f = assertRef(ctx.store, 'forms', i.id);
        const old = f.fields.find((x) => x.id === i.fieldId);
        if (!old) throw new ActionError('NOT_FOUND', `Form ${f.id} has no field ${i.fieldId}`, { fieldIds: f.fields.map((x) => x.id) });
        const type = i.type ?? old.type;
        const options = i.options ?? (type === 'dropdown' ? old.options : []);
        const next: Field = {
          ...old, label: i.label ?? old.label, type, required: i.required ?? old.required, options,
          validation: TEXTUAL.includes(type) ? old.validation : { minLength: null, maxLength: null, pattern: null },
        };
        checkField(next, f.fields.filter((x) => x.id !== old.id));
        return upd(ctx, 'forms', f.id, { fields: f.fields.map((x) => (x.id === old.id ? next : x)) });
      },
    }),

    customAction({
      id: 'M18.A06', name: 'Reorder form fields',
      description: 'Set the display order of a form\'s fields. fieldIds must list every field of the form exactly once, in the new order.',
      synonyms: ['rearrange form fields', 'move field up', 'change field order', 'put the email field first'],
      overlapGroup: 'reorder',
      useWhen: 'Reordering the fields of a form. (Funnel steps, lessons etc. have their own reorder actions.)',
      needs: ['M18.A02'],
      entity: 'forms',
      risk: 'write',
      input: z.object({ id: z.string(), fieldIds: z.array(z.string()).min(1) }),
      output: formOut,
      handler: (i, ctx) => {
        const f = assertRef(ctx.store, 'forms', i.id);
        const have = new Set(f.fields.map((x) => x.id));
        const given = new Set(i.fieldIds);
        if (given.size !== i.fieldIds.length || given.size !== have.size || [...given].some((x) => !have.has(x))) {
          throw new ActionError('VALIDATION', 'fieldIds must contain every field of the form exactly once', { expected: [...have] });
        }
        const byId = new Map(f.fields.map((x) => [x.id, x]));
        return upd(ctx, 'forms', f.id, { fields: reorder(i.fieldIds.map((id) => byId.get(id)!)) });
      },
    }),

    customAction({
      id: 'M18.A07', name: 'Set form validation rules',
      description: 'Set minLength, maxLength and/or a regex pattern for a text, email, phone or textarea field. Replaces the field\'s previous rules (omitted ones are cleared). Pass nothing to clear all rules.',
      synonyms: ['limit field length', 'add a regex to the field', 'validate phone format', 'set max characters on field'],
      needs: ['M18.A02'],
      entity: 'forms',
      risk: 'write',
      input: z.object({
        id: z.string(), fieldId: z.string(), minLength: z.number().int().min(0).max(10000).optional(),
        maxLength: z.number().int().min(1).max(10000).optional(), pattern: z.string().max(200).optional().describe('JavaScript regex source'),
      }),
      output: formOut,
      handler: (i, ctx) => {
        const f = assertRef(ctx.store, 'forms', i.id);
        const fld = f.fields.find((x) => x.id === i.fieldId);
        if (!fld) throw new ActionError('NOT_FOUND', `Form ${f.id} has no field ${i.fieldId}`, { fieldIds: f.fields.map((x) => x.id) });
        if (!TEXTUAL.includes(fld.type)) throw new ActionError('GUARD_FAILED', `Validation rules apply to text-like fields; "${fld.label}" is ${fld.type}`);
        if (i.minLength !== undefined && i.maxLength !== undefined && i.minLength > i.maxLength) throw new ActionError('VALIDATION', 'minLength cannot exceed maxLength');
        if (i.pattern !== undefined) {
          try { new RegExp(i.pattern); } catch { throw new ActionError('VALIDATION', `pattern is not a valid regular expression: ${i.pattern}`); }
        }
        const validation = { minLength: i.minLength ?? null, maxLength: i.maxLength ?? null, pattern: i.pattern ?? null };
        return upd(ctx, 'forms', f.id, { fields: f.fields.map((x) => (x.id === fld.id ? { ...x, validation } : x)) });
      },
    }),

    transitionAction({
      id: 'M18.A08', name: 'Publish form',
      description: 'Publish a draft form so it accepts submissions. The form needs at least one field. There is no unpublish.',
      synonyms: ['make the form live', 'activate form', 'go live with form'],
      overlapGroup: 'publish',
      useWhen: 'Making a form live. For surveys use Publish survey; for workflows Publish workflow.',
      needs: ['M18.A02'],
      entity: 'forms', to: 'published', from: ['draft'], risk: 'external',
      guard: (f) => { if (f.fields.length === 0) throw new ActionError('GUARD_FAILED', `Form ${f.id} has no fields; add at least one before publishing`); },
    }),

    customAction({
      id: 'M18.A09', name: 'Submit simulated form response',
      description: 'Simulate a visitor submitting a published form. data maps field LABEL to value. Checks required fields, email/phone/date/checkbox formats, dropdown options and length/pattern rules (all errors reported together). Links to a contact by contactId, or by matching an email field to a contact.',
      synonyms: ['fill in the form', 'test form submission', 'pretend someone submitted the form', 'simulate lead form'],
      needs: ['M18.A02'],
      entity: 'formSubmissions',
      risk: 'write',
      input: z.object({ id: z.string().describe('forms id'), data: z.record(z.string(), z.string()), contactId: z.string().optional() }),
      output: z.object({ id: z.string() }).passthrough(),
      handler: (i, ctx) => {
        const form = assertPublishedForm(ctx, i.id);
        if (i.contactId) assertRef(ctx.store, 'contacts', i.contactId);
        const labels = new Map(form.fields.map((f) => [f.label, f]));
        const errors: string[] = [];
        for (const key of Object.keys(i.data)) if (!labels.has(key)) errors.push(`Unknown field "${key}"`);
        for (const f of form.fields) {
          const e = fieldError(f, i.data[f.label] ?? '');
          if (e) errors.push(e);
        }
        if (errors.length) throw new ActionError('VALIDATION', `Submission rejected: ${errors.join('; ')}`, { errors });
        let contactId: string | null = i.contactId ?? null;
        if (!contactId) {
          const emailField = form.fields.find((f) => f.type === 'email');
          const email = emailField ? i.data[emailField.label]?.trim().toLowerCase() : undefined;
          if (email) contactId = ctx.store.c('contacts').find((c) => !c.archived && c.email?.toLowerCase() === email)[0]?.id ?? null;
        }
        const now = ctx.clock.now().toISOString();
        const key = ctx.idempotencyKey;
        const prior = key === undefined ? undefined : ctx.store.idempotency.get(key);
        const existing = prior === undefined ? undefined : ctx.store.c('formSubmissions').get(prior);
        if (existing) return existing;
        const rec = ctx.store.c('formSubmissions').insert({ formId: form.id, contactId, data: i.data, submittedAt: now });
        if (key !== undefined) ctx.store.idempotency.set(key, rec.id);
        return rec;
      },
    }),

    customAction({
      id: 'M18.A10', name: 'List form submissions',
      description: 'List submissions of one form, newest first, optionally by contact or submitted window. Each item has the label-to-value data.',
      synonyms: ['form responses', 'who filled in the form', 'form entries', 'show submissions'],
      overlapGroup: 'search',
      useWhen: 'Listing responses to a FORM. For survey answers use Get survey response summary.',
      needs: ['M18.A03'],
      entity: 'formSubmissions',
      risk: 'read',
      input: z.object({
        formId: z.string(), contactId: z.string().optional(), submittedFrom: iso.optional(), submittedTo: iso.optional(),
        limit: z.number().int().min(1).max(200).default(25), offset: z.number().int().min(0).default(0),
      }),
      output: z.object({ items: z.array(z.object({ id: z.string() }).passthrough()), total: z.number() }),
      handler: (i, ctx) => {
        assertRef(ctx.store, 'forms', i.formId);
        const from = i.submittedFrom ? Date.parse(i.submittedFrom) : -Infinity;
        const to = i.submittedTo ? Date.parse(i.submittedTo) : Infinity;
        const rows = ctx.store.c('formSubmissions').find((s) => {
          const t = Date.parse(s.submittedAt);
          return s.formId === i.formId && (!i.contactId || s.contactId === i.contactId) && t >= from && t <= to;
        }).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || a.id.localeCompare(b.id));
        return { items: rows.slice(i.offset, i.offset + i.limit), total: rows.length };
      },
    }),
  ],
});
