/**
 * M14 Message Templates. Catalog: "Manage reusable email and SMS content."
 * `versions` holds the full history (current version included); `variables` are the declared {{placeholders}}.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, archiveAction, customAction, assertRef, eq, inList, contains,
} from '../factories/index.ts';
import { contactVariables, extractVariables, insertIdem, renderText, segmentSms, upd } from './_shared-b.ts';

const channel = z.enum(['sms', 'email']);
const varName = z.string().regex(/^[\w.]+$/, 'letters, digits, _ and . only').max(60);
const nameField = z.string().min(1).max(120);
const textBody = z.string().min(1).max(20000);

export default defineModule({
  id: 'M14',
  key: 'message_templates',
  name: 'Message Templates',
  description: 'Manage reusable email and SMS content.',
  entity: 'messageTemplates',
  actions: [
    createAction({
      id: 'M14.A01', name: 'Create message template',
      description: 'Create a reusable SMS or email template with {{variable}} placeholders. Email templates need a subject; SMS templates must not have one. Variables are detected from the text unless you declare them (declared list must cover every placeholder used).',
      synonyms: ['new template', 'save a message as template', 'add email template', 'make an SMS template'],
      overlapGroup: 'create',
      useWhen: 'Creating reusable message content. To message a contact directly use Send SMS / Send email.',
      entity: 'messageTemplates',
      input: z.object({
        name: nameField,
        channel,
        subject: z.string().min(1).max(300).optional().describe('required for email, not allowed for sms'),
        body: textBody,
        variables: z.array(varName).max(50).optional().describe('declared placeholders; default = those found in subject/body'),
      }),
      validate: (i, ctx) => {
        if (i.channel === 'email' && !i.subject) throw new ActionError('VALIDATION', 'Email templates need a subject');
        if (i.channel === 'sms' && i.subject) throw new ActionError('VALIDATION', 'SMS templates have no subject');
        const used = extractVariables(i.subject, i.body);
        const missing = i.variables ? used.filter((v) => !i.variables!.includes(v)) : [];
        if (missing.length) throw new ActionError('VALIDATION', `Declared variables do not cover placeholders used: ${missing.join(', ')}`, { missing });
        const dup = ctx.store.c('messageTemplates').find((t) => !t.archived && t.channel === i.channel && t.name.toLowerCase() === i.name.toLowerCase());
        if (dup[0]) throw new ActionError('CONFLICT', `An active ${i.channel} template named "${dup[0].name}" already exists (${dup[0].id})`, { id: dup[0].id });
      },
      build: (i, ctx) => {
        const at = ctx.clock.now().toISOString();
        const subject = i.channel === 'email' ? i.subject ?? null : null;
        return {
          name: i.name, channel: i.channel, subject, body: i.body,
          variables: [...new Set([...(i.variables ?? []), ...extractVariables(subject, i.body)])],
          version: 1, versions: [{ version: 1, subject, body: i.body, at }], archived: false,
        };
      },
    }),

    getAction({
      id: 'M14.A02', name: 'Get template',
      description: 'Fetch one message template by id with its channel, subject, body, declared variables and full version history.',
      synonyms: ['show template', 'open template', 'template details'],
      overlapGroup: 'get',
      useWhen: 'You have a template id. To find one by name use Search templates.',
      entity: 'messageTemplates',
    }),

    searchAction({
      id: 'M14.A03', name: 'Search templates',
      description: 'Find message templates by name/body text, channel or exact-ish name. Archived templates are excluded unless includeArchived is true.',
      synonyms: ['list templates', 'find email template', 'which SMS templates exist', 'template lookup'],
      overlapGroup: 'search',
      useWhen: 'Looking for reusable message templates, usually to get a templateId for a campaign, workflow step or draft.',
      entity: 'messageTemplates',
      textFields: ['name', 'body', 'subject'],
      filters: {
        channel: eq('channel', channel),
        name: contains('name', z.string()),
        names: inList('name', z.array(z.string())),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M14.A04', name: 'Update template content',
      description: 'Change a template\'s body (and subject for email). Saves a new version, keeps the old ones restorable and adds any newly used placeholders to the variables list.',
      synonyms: ['edit template', 'rewrite template body', 'change the email wording', 'modify template text'],
      needs: ['M14.A03'],
      entity: 'messageTemplates',
      input: z.object({ id: z.string(), body: textBody, subject: z.string().min(1).max(300).optional().describe('email only') }),
      guard: (t, i) => {
        if (t.channel === 'sms' && i.subject) throw new ActionError('VALIDATION', 'SMS templates have no subject');
        const subject = t.channel === 'email' ? i.subject ?? t.subject : null;
        if (subject === t.subject && i.body === t.body) throw new ActionError('CONFLICT', `Template ${t.id} already has this content`);
      },
      apply: (t, i, ctx) => {
        const subject = t.channel === 'email' ? i.subject ?? t.subject : null;
        const version = t.version + 1;
        return {
          subject, body: i.body, version,
          versions: [...t.versions, { version, subject, body: i.body, at: ctx.clock.now().toISOString() }],
          variables: [...new Set([...t.variables, ...extractVariables(subject, i.body)])],
        };
      },
    }),

    archiveAction({
      id: 'M14.A05', name: 'Archive template',
      description: 'Archive a template so it no longer appears in searches or can be used for new messages. Existing messages are unaffected.',
      synonyms: ['retire template', 'remove template', 'hide template'],
      overlapGroup: 'archive',
      useWhen: 'The record is a message template. For other records use that module\'s archive action.',
      entity: 'messageTemplates',
    }),

    customAction({
      id: 'M14.A06', name: 'Duplicate template',
      description: 'Copy a template (current content and variables) into a new template at version 1. Name defaults to "<name> (copy)".',
      synonyms: ['clone template', 'copy template', 'make a variant of this template'],
      overlapGroup: 'create',
      useWhen: 'Starting from an existing template. To make one from scratch use Create message template.',
      needs: ['M14.A03'],
      entity: 'messageTemplates',
      risk: 'write',
      input: z.object({ id: z.string(), name: nameField.optional() }),
      output: z.object({ id: z.string() }).passthrough(),
      handler: (i, ctx) => {
        const src = assertRef(ctx.store, 'messageTemplates', i.id);
        const name = i.name ?? `${src.name} (copy)`;
        const clash = ctx.store.c('messageTemplates').find((t) => !t.archived && t.channel === src.channel && t.name.toLowerCase() === name.toLowerCase());
        if (clash[0]) throw new ActionError('CONFLICT', `An active ${src.channel} template named "${clash[0].name}" already exists`, { id: clash[0].id });
        const at = ctx.clock.now().toISOString();
        return insertIdem(ctx, 'messageTemplates', () => ({
          name, channel: src.channel, subject: src.subject, body: src.body, variables: [...src.variables],
          version: 1, versions: [{ version: 1, subject: src.subject, body: src.body, at }], archived: false,
        })).record;
      },
    }),

    patchAction({
      id: 'M14.A07', name: 'Define template variables',
      description: 'Set the declared variable list of a template. The list must include every {{placeholder}} the subject/body uses; extra names are allowed.',
      synonyms: ['set merge fields', 'declare placeholders', 'edit template variables'],
      needs: ['M14.A03'],
      entity: 'messageTemplates',
      input: z.object({ id: z.string(), variables: z.array(varName).max(50) }),
      guard: (t, i) => {
        const missing = extractVariables(t.subject, t.body).filter((v) => !i.variables.includes(v));
        if (missing.length) throw new ActionError('VALIDATION', `Variables must include every placeholder used; missing: ${missing.join(', ')}`, { missing });
      },
      apply: (_t, i) => ({ variables: [...new Set(i.variables)] }),
    }),

    customAction({
      id: 'M14.A08', name: 'Validate template variables',
      description: 'Check a template\'s placeholders against its declared variables: lists undeclared (used but not declared), unused (declared but not used) and, if you pass the names your data will supply, which variables would be missing at send time.',
      synonyms: ['check merge fields', 'lint template', 'are all placeholders defined', 'verify template variables'],
      needs: ['M14.A03'],
      entity: 'messageTemplates',
      risk: 'read',
      input: z.object({ id: z.string(), provided: z.array(z.string()).optional().describe('variable names the sender will supply') }),
      output: z.object({
        valid: z.boolean(), used: z.array(z.string()), declared: z.array(z.string()), undeclared: z.array(z.string()),
        unused: z.array(z.string()), missingAtSend: z.array(z.string()),
      }),
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'messageTemplates', i.id);
        const used = extractVariables(t.subject, t.body);
        const undeclared = used.filter((v) => !t.variables.includes(v));
        const missingAtSend = i.provided ? used.filter((v) => !i.provided!.includes(v)) : [];
        return {
          valid: undeclared.length === 0 && missingAtSend.length === 0, used, declared: t.variables, undeclared,
          unused: t.variables.filter((v) => !used.includes(v)), missingAtSend,
        };
      },
    }),

    customAction({
      id: 'M14.A09', name: 'Render template with sample data',
      description: 'Fill a template\'s {{variables}} with the given sample data (and, if contactId is given, that contact\'s contact.firstName, contact.lastName, contact.name, contact.email, contact.phone, contact.city). Variables with no value stay as placeholders and are listed in missingVariables. Nothing is saved or sent. For SMS also returns segmentation.',
      synonyms: ['preview template', 'test render', 'fill in template', 'see template with real values'],
      needs: ['M14.A03'],
      entity: 'messageTemplates',
      risk: 'read',
      input: z.object({
        id: z.string(),
        data: z.record(z.string(), z.string()).default({}),
        contactId: z.string().optional().describe('contacts id supplying contact.* variables'),
      }),
      output: z.object({
        subject: z.string().nullable(), body: z.string(), missingVariables: z.array(z.string()), complete: z.boolean(),
        sms: z.object({ encoding: z.string(), segments: z.number() }).nullable(),
      }),
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'messageTemplates', i.id);
        const fromContact = i.contactId ? contactVariables(assertRef(ctx.store, 'contacts', i.contactId)) : {};
        const data = { ...fromContact, ...i.data };
        const body = renderText(t.body, data);
        const subject = t.subject === null ? null : renderText(t.subject, data);
        const missing = [...new Set([...(subject?.missing ?? []), ...body.missing])];
        const seg = t.channel === 'sms' ? segmentSms(body.text) : null;
        return {
          subject: subject?.text ?? null, body: body.text, missingVariables: missing, complete: missing.length === 0,
          sms: seg ? { encoding: seg.encoding, segments: seg.segments } : null,
        };
      },
    }),

    customAction({
      id: 'M14.A10', name: 'Restore template version',
      description: 'Make an earlier version\'s subject and body current again. History is preserved: the restored content is saved as a new version number.',
      synonyms: ['roll back template', 'revert template to version', 'undo template edit', 'go back to the old wording'],
      needs: ['M14.A02'],
      entity: 'messageTemplates',
      risk: 'write',
      input: z.object({ id: z.string(), version: z.number().int().positive() }),
      output: z.object({ id: z.string(), version: z.number() }).passthrough(),
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'messageTemplates', i.id);
        if (t.archived) throw new ActionError('GUARD_FAILED', `Template ${t.id} is archived`);
        const old = t.versions.find((v) => v.version === i.version);
        if (!old) throw new ActionError('NOT_FOUND', `Template ${t.id} has no version ${i.version}`, { available: t.versions.map((v) => v.version) });
        if (i.version === t.version) throw new ActionError('CONFLICT', `Version ${i.version} is already the current version`);
        const version = t.version + 1;
        return upd(ctx, 'messageTemplates', t.id, {
          subject: old.subject, body: old.body, version,
          versions: [...t.versions, { version, subject: old.subject, body: old.body, at: ctx.clock.now().toISOString() }],
          variables: [...new Set([...t.variables, ...extractVariables(old.subject, old.body)])],
        });
      },
    }),
  ],
});
