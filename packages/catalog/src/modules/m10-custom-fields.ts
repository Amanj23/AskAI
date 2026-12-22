/**
 * M10 Custom Fields. Catalog: "Extend record schemas with typed business data."
 * Definitions live in `customFields`; values in `customFieldValues` {fieldId, entity, recordId, value}.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, archiveAction, customAction, eq,
} from '../factories/index.ts';
import { assertRecordEntity, sameText, slugify } from './_shared-a.ts';

type Field = EntityTypes['customFields'];
type Option = Field['options'][number];
const fieldType = z.enum(['text', 'number', 'dropdown', 'date', 'checkbox']);

function assertFieldLive(f: Field): void {
  if (f.archived) throw new ActionError('GUARD_FAILED', `Custom field ${f.label} (${f.id}) is archived`);
}

/** Validates a value against the field's type, rules and live options. null means "clear". */
function checkValue(f: Field, value: string | number | boolean | null): void {
  if (value === null) {
    if (f.required) throw new ActionError('GUARD_FAILED', `${f.label} is required and cannot be cleared`);
    return;
  }
  const bad = (msg: string): never => { throw new ActionError('VALIDATION', `${f.label}: ${msg}`, { fieldId: f.id }); };
  switch (f.type) {
    case 'text': {
      if (typeof value !== 'string') bad('expected text');
      const s = String(value);
      if (s.length > 2000) bad('text is too long (max 2000)');
      const v = f.validation;
      if (v?.min != null && s.length < v.min) bad(`needs at least ${v.min} characters`);
      if (v?.max != null && s.length > v.max) bad(`allows at most ${v.max} characters`);
      if (v?.pattern && !new RegExp(v.pattern).test(s)) bad(`does not match required pattern ${v.pattern}`);
      return;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) bad('expected a number');
      const n = Number(value);
      const v = f.validation;
      if (v?.min != null && n < v.min) bad(`must be at least ${v.min}`);
      if (v?.max != null && n > v.max) bad(`must be at most ${v.max}`);
      return;
    }
    case 'checkbox':
      if (typeof value !== 'boolean') bad('expected true or false');
      return;
    case 'date':
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) bad('expected a date as YYYY-MM-DD');
      return;
    case 'dropdown': {
      const opt = f.options.find((o) => o.value === value);
      if (!opt) bad(`"${String(value)}" is not an option; choose one of ${f.options.filter((o) => !o.retired).map((o) => o.value).join(', ')}`);
      else if (opt.retired) bad(`option "${String(value)}" is retired`);
      return;
    }
  }
}

const requireDropdown = (f: Field): void => {
  if (f.type !== 'dropdown') throw new ActionError('GUARD_FAILED', `${f.label} is a ${f.type} field, not a dropdown`);
};

function assertLabelFree(store: Store, entity: string, label: string, exceptId?: string): void {
  const dup = store.c('customFields').find((f) => f.id !== exceptId && f.entity === entity && !f.archived && sameText(f.label, label))[0];
  if (dup) throw new ActionError('CONFLICT', `A field labelled "${dup.label}" already exists on ${entity} (${dup.id})`, { existingId: dup.id });
}

export default defineModule({
  id: 'M10',
  key: 'custom_fields',
  name: 'Custom Fields',
  description: 'Extend record schemas with typed business data.',
  entity: 'customFields',
  actions: [
    createAction({
      id: 'M10.A01', name: 'Create custom field',
      description: 'Define a new typed field (text, number, dropdown, date, checkbox) for a record type such as contacts or opportunities. Dropdowns need at least one option label; the key is derived from the label if omitted.',
      synonyms: ['add a custom property', 'new field on contacts', 'extend the schema', 'add dropdown field'],
      overlapGroup: 'create',
      useWhen: 'Adding a new field definition. To set a value on a record use Set record field value.',
      entity: 'customFields',
      input: z.object({
        entity: z.string().describe('record type the field belongs to, e.g. contacts'),
        label: z.string().min(1).max(80),
        key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower_snake_case').optional(),
        type: fieldType,
        helpText: z.string().max(300).optional(),
        required: z.boolean().default(false),
        options: z.array(z.string().min(1).max(60)).max(50).optional().describe('option labels, dropdown only'),
      }),
      validate: (input, ctx) => {
        assertRecordEntity(ctx.store, input.entity);
        const key = input.key ?? slugify(input.label);
        if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new ActionError('VALIDATION', 'Could not derive a valid key; pass key explicitly');
        if (ctx.store.c('customFields').find((f) => f.entity === input.entity && !f.archived && f.key === key).length > 0) {
          throw new ActionError('CONFLICT', `Field key "${key}" already exists on ${input.entity}`);
        }
        assertLabelFree(ctx.store, input.entity, input.label);
        if (input.type === 'dropdown' && (!input.options || input.options.length === 0)) throw new ActionError('VALIDATION', 'A dropdown needs at least one option');
        if (input.type !== 'dropdown' && input.options?.length) throw new ActionError('VALIDATION', 'Options are only allowed on dropdown fields');
        if (input.options) {
          const values = input.options.map((o) => slugify(o));
          if (new Set(values).size !== values.length || values.some((v) => !v)) throw new ActionError('VALIDATION', 'Option labels must be distinct');
        }
      },
      build: (input) => ({
        entity: input.entity, key: input.key ?? slugify(input.label), label: input.label.trim(), type: input.type,
        helpText: input.helpText ?? '', required: input.required, validation: null,
        options: (input.options ?? []).map((o): Option => ({ value: slugify(o), label: o.trim(), retired: false })),
        archived: false,
      }),
    }),

    getAction({
      id: 'M10.A02', name: 'Get field definition',
      description: 'Fetch one custom field definition: type, label, help text, validation rules and dropdown options.',
      synonyms: ['show field', 'field details', 'what are the options for this field'],
      overlapGroup: 'get',
      useWhen: 'You have a field id. To find fields of a record type use List fields for module.',
      entity: 'customFields',
    }),

    searchAction({
      id: 'M10.A03', name: 'List fields for module',
      description: 'List the custom fields defined for a record type (entity such as contacts, companies, opportunities), optionally by type. Archived fields are hidden unless includeArchived is set.',
      synonyms: ['what custom fields exist on contacts', 'fields for opportunities', 'show custom properties', 'find field called'],
      overlapGroup: 'search',
      useWhen: 'You need field ids/keys for a record type before reading or setting values.',
      entity: 'customFields',
      textFields: ['label', 'key', 'helpText'],
      filters: { entity: eq('entity', z.string().describe('record type, e.g. contacts')), type: eq('type', fieldType) },
      defaultSort: (a, b) => a.entity.localeCompare(b.entity) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M10.A04', name: 'Rename field label',
      description: 'Change the display label of a custom field (its key and stored values are unchanged). Labels are unique per record type.',
      synonyms: ['change field name', 'relabel custom field', 'retitle property'],
      overlapGroup: 'rename',
      useWhen: 'Renaming a custom field\'s label.',
      needs: ['M10.A03'],
      entity: 'customFields',
      input: z.object({ id: z.string(), label: z.string().min(1).max(80) }),
      guard: (f, i, ctx) => assertLabelFree(ctx.store, f.entity, i.label, f.id),
      apply: (_f, i) => ({ label: i.label.trim() }),
    }),

    patchAction({
      id: 'M10.A05', name: 'Update field help text',
      description: 'Change the guidance text shown under a custom field.',
      synonyms: ['change field description', 'edit field hint', 'update tooltip for field'],
      needs: ['M10.A03'],
      entity: 'customFields',
      input: z.object({ id: z.string(), helpText: z.string().max(300) }),
      apply: (_f, i) => ({ helpText: i.helpText }),
    }),

    patchAction({
      id: 'M10.A06', name: 'Set field validation rules',
      description: 'Set min/max (numeric range for number fields, length for text fields) and a regex pattern (text fields). Pass null to clear a rule. Existing values are not rewritten.',
      synonyms: ['add field validation', 'limit number range', 'require pattern', 'set max length for field'],
      needs: ['M10.A03'],
      entity: 'customFields',
      input: z.object({
        id: z.string(),
        min: z.number().nullable().optional(), max: z.number().nullable().optional(), pattern: z.string().max(200).nullable().optional(),
      }),
      guard: (f, i) => {
        if (i.min === undefined && i.max === undefined && i.pattern === undefined) throw new ActionError('VALIDATION', 'Provide min, max or pattern');
        if (f.type !== 'number' && f.type !== 'text') throw new ActionError('GUARD_FAILED', `Validation rules apply to number and text fields, not ${f.type}`);
        if (i.pattern != null && f.type !== 'text') throw new ActionError('GUARD_FAILED', 'A pattern only applies to text fields');
        const min = i.min === undefined ? f.validation?.min ?? null : i.min;
        const max = i.max === undefined ? f.validation?.max ?? null : i.max;
        if (min !== null && max !== null && min > max) throw new ActionError('VALIDATION', `min (${min}) cannot exceed max (${max})`);
        if (i.pattern) { try { new RegExp(i.pattern); } catch { throw new ActionError('VALIDATION', `Invalid regular expression: ${i.pattern}`); } }
      },
      apply: (f, i) => {
        const cur = f.validation ?? { min: null, max: null, pattern: null };
        const next = {
          min: i.min === undefined ? cur.min : i.min,
          max: i.max === undefined ? cur.max : i.max,
          pattern: i.pattern === undefined ? cur.pattern : i.pattern,
        };
        return { validation: next.min === null && next.max === null && next.pattern === null ? null : next };
      },
    }),

    patchAction({
      id: 'M10.A07', name: 'Add dropdown option',
      description: 'Add a new selectable option to a dropdown field. The stored value is derived from the label unless given.',
      synonyms: ['new choice for dropdown', 'add picklist value', 'extend options', 'add option to field'],
      needs: ['M10.A03'],
      entity: 'customFields',
      input: z.object({ id: z.string(), label: z.string().min(1).max(60), value: z.string().regex(/^[a-z0-9_]{1,60}$/).optional() }),
      guard: (f, i) => {
        requireDropdown(f);
        const value = i.value ?? slugify(i.label);
        if (!value) throw new ActionError('VALIDATION', 'Option label has no usable characters');
        const existing = f.options.find((o) => o.value === value || sameText(o.label, i.label));
        if (existing) {
          throw new ActionError('CONFLICT', existing.retired ? `Option "${existing.label}" exists but is retired` : `Option "${existing.label}" already exists`, { value: existing.value });
        }
      },
      apply: (f, i) => ({ options: [...f.options, { value: i.value ?? slugify(i.label), label: i.label.trim(), retired: false }] }),
    }),

    patchAction({
      id: 'M10.A08', name: 'Retire dropdown option',
      description: 'Retire an option so it can no longer be chosen. Values already stored keep it. The last live option cannot be retired.',
      synonyms: ['remove dropdown choice', 'hide option', 'disable picklist value', 'deprecate option'],
      needs: ['M10.A02'],
      entity: 'customFields',
      risk: 'destructive',
      input: z.object({ id: z.string(), value: z.string().describe('the option value (not label)') }),
      guard: (f, i) => {
        requireDropdown(f);
        const opt = f.options.find((o) => o.value === i.value);
        if (!opt) throw new ActionError('NOT_FOUND', `Option "${i.value}" not found on ${f.label}`, { options: f.options.map((o) => o.value) });
        if (opt.retired) throw new ActionError('CONFLICT', `Option "${i.value}" is already retired`);
        if (f.options.filter((o) => !o.retired).length <= 1) throw new ActionError('GUARD_FAILED', 'Cannot retire the last live option');
      },
      apply: (f, i) => ({ options: f.options.map((o) => (o.value === i.value ? { ...o, retired: true } : o)) }),
    }),

    customAction({
      id: 'M10.A09', name: 'Set record field value', kind: 'patch', risk: 'write', entity: 'customFieldValues',
      description: 'Set (or clear with null) a custom field\'s value on one record. Checks the value against the field\'s type, validation rules and live dropdown options; dates are YYYY-MM-DD. The record must be of the field\'s record type.',
      synonyms: ['fill in custom field', 'update property on contact', 'set budget on contact', 'save field value'],
      useWhen: 'Writing a custom field value. To define the field itself use Create custom field.',
      needs: ['M10.A03'],
      input: z.object({
        fieldId: z.string(), recordId: z.string(),
        value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
      }),
      output: ENTITIES.customFieldValues.schema,
      handler: (input, ctx) => {
        const { store } = ctx;
        const field = store.c('customFields').require(input.fieldId);
        assertFieldLive(field);
        assertRecordEntity(store, field.entity);
        const rec = store.c(field.entity).require(input.recordId) as unknown as { archived?: boolean };
        if (rec.archived) throw new ActionError('GUARD_FAILED', `${field.entity} ${input.recordId} is archived`);
        checkValue(field, input.value);
        const existing = store.c('customFieldValues').find((v) => v.fieldId === field.id && v.recordId === input.recordId)[0];
        if (existing) return store.c('customFieldValues').update(existing.id, { value: input.value }).after as EntityTypes['customFieldValues'];
        return store.c('customFieldValues').insert({ fieldId: field.id, entity: field.entity, recordId: input.recordId, value: input.value });
      },
    }),

    archiveAction({
      id: 'M10.A10', name: 'Archive custom field',
      description: 'Archive a custom field definition so it can no longer be set or listed. Values already stored are kept.',
      synonyms: ['remove custom field', 'retire property', 'hide field', 'delete custom field'],
      overlapGroup: 'archive',
      useWhen: 'The thing to archive is a custom field definition.',
      entity: 'customFields',
    }),
  ],
});
