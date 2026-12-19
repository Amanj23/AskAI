# Module authoring guide (C2.3)

Every module file follows this guide. **The reference module is `packages/catalog/src/modules/m06-tasks.ts` (+ its test). Copy its shape.**

## Files
- `packages/catalog/src/modules/mNN-<key>.ts`: `export default defineModule({...})`, exactly 10 actions, in catalog order A01..A10.
- `packages/catalog/src/modules/mNN-<key>.test.ts`: tests for every guard, derived filter, custom handler and cross-record effect in the module. Generic CRUD behaviour is already covered by the factory tests and the C2.5 smoke test; don't re-test it.
- Names: action `name` is **exactly** the catalog PDF wording (`/mnt/user-data/uploads/cc775f03-ask-ai-50-modules-500-actions.pdf`). Module `name` and `description` also come from the PDF.

## Building blocks (`../factories/index.ts`)
`getAction`, `searchAction` (+ filters `eq`, `inList`, `gte`, `lte`, `contains`, `derived`), `createAction`, `patchAction` (`kind: 'link'|'unlink'` for assign/link actions), `transitionAction`, `archiveAction`, `customAction`, plus helpers `assertRef`, `emitExternal`. Shared logic from `@askai/core`: `matchAll` / `matchCond` / `getPath` (filter evaluation) and `resolveSymbolicDate` / `resolveDatesDeep` (dates). Settings: `../config.ts`.

Use a factory whenever it fits. Use `customAction` for compute, simulate, derived data, or multi-record changes.

## Every action must have
1. **`description`**: 1–2 sentences on what it does and when to use it. This is what the planner reads.
2. **`synonyms`**: 3–5 natural phrasings a user might say. Don't copy the brief's example sentences.
3. **Typed input**: Zod, ids as `z.string()`, dates as ISO strings, money as integer minor units (paise or cents) plus currency where relevant, enums for closed sets, sensible `.max()`s. Add `.describe()` where the meaning isn't obvious.
4. **`refs`** for every id input (existence check), and **guards** for every business rule. Throw `ActionError` with the right code: `NOT_FOUND`, `VALIDATION`, `CONFLICT`, `INVALID_TRANSITION`, `GUARD_FAILED`. Guards run before any write, so a failed call leaves the store unchanged.
5. **Risk tag (DECISIONS D-12):**
   - `read`: no state change.
   - `external`: visible outside the business or moves money. Examples: send, schedule outbound, publish, launch or resume a campaign, issue an invoice, send a quote, invite a user, publish a listing, execute a refund, record a payment, enable a trigger, publish a workflow.
   - `destructive`: removes or irreversibly ends internal data. Examples: archive, delete, void, cancel, revoke, deactivate, merge, remove, disqualify, unpublish, retire.
   - `write`: everything else.
6. **`overlapGroup` + `useWhen`** when the name collides with other modules. Groups: `search`, `get`, `create`, `send`, `draft`, `schedule`, `cancel`, `archive`, `delete`, `assign_owner`, `publish`, `unpublish`, `merge`, `rename`, `reorder`, `tag`, `status`. `useWhen` is one line: when to choose this one over its look-alikes.
7. **`needs`**: lookup actions usually required to fill the inputs (e.g. Assign owner → `M48.A03 List users`).
8. **External effects** go through `emitExternal(ctx, channel, payload)` and update the record's status (e.g. email `sent`, with `sentAt`). There is no real network.
9. **Dates and time** come only from `ctx.clock`. Never `new Date()` or `Date.now()`. Seeded data only: no `Math.random()`.
10. **Business definitions live in code** (D-09). Document the definition in `description`.

## Cross-module contracts (planner and eval scenarios depend on these, so match them exactly)

| Action | Contract |
|---|---|
| `M01.A03 Search contacts` | filters: `query` (name/email/phone text), `ownerId`, `companyId`, `cities`, `tagIds` (derived via tagAssignments) |
| `M03.A03 Search leads` | `customAction` (or search plus enrichment). Filters: `createdFrom`, `createdTo`, `sources[]`, `statuses[]`, `ownerIds[]`, `campaignId`, `minScore`, **`replied: boolean`** = the lead's contact has an inbound message (SMS or email, or conversation `lastInboundAt`) **after the lead's `createdAt`**. Items are the lead record **plus** `contactName`, `contactEmail`, `lastInboundAt` (or null). Supports `limit` (≤200) and `offset`; returns `{items,total}` |
| `M03.A05 Assign lead owner` | input `{ leadId, ownerId }`; owner must be active |
| `M11.A10 List unanswered conversations` | open conversations whose latest message is inbound with no outbound after it; optional `ownerId`, `olderThanHours` |
| `M13.A01 Draft email` | input `{ contactId, subject, body, purpose?, relatedEntity?, templateId? }`; creates status `draft`; **never** sends |
| `M13.A07 Search email messages` | filters: `contactIds[]`, `direction`, `statuses[]`, `purpose`, `relatedEntityIds[]`, `sentFrom`, `sentTo` |
| `M16.A01 Create workflow` | `steps`: typed discriminated union `{type:'create_task'|'send_email'|'send_sms'|'wait'|'add_tag', ...}` with relative times as numbers (`dueInHours`, `delayHours`), never dates (spike F1). Creates a `draft` workflow |
| `M17.A01 Create event trigger` | `eventType` enum (e.g. `lead.created`, `form.submitted`, `appointment.booked`, `invoice.overdue`, `contact.tag_added`, `payment.failed`); optional `conditions` (FilterCond[]); optional `workflowId`; created **disabled** |
| `M21.A03 Search appointments` | filters: `contactIds[]`, `statuses[]`, `hostId`, `calendarId`, `startFrom`, `startTo` |
| `M28.A10 List overdue invoices` | `customAction`. Issued invoices with balance > 0 and `dueDate` < now. Input `minDaysOverdue` (inclusive, ≥), `contactId?`. Items: invoice fields + `daysOverdue` (whole days, business zone), `balanceMinor`, `paymentState: 'unpaid'|'partially_paid'` |
| `M28.A08 Send invoice reminder` | external; writes an outbound `emailMessages` record with `purpose:'invoice_reminder'`, `relatedEntity` = the invoice, status `sent`, and an outbox item |
| `M48.A03 List users` | filters: `role`, `status`, `teamId` |
| `M49.A03 List teams` | filter `name` (case-insensitive contains) |
| `M49.A09 Get team workload` | input `{ teamId }`; items `{ userId, name, role, status, openTasks, capacity, available }` where `available = status==='active' && openTasks < CATALOG_CONFIG.teamCapacityOpenTasks` |
| Smart lists (M09) and reports (M50) | evaluate stored rules with `matchAll(record, rules, ctx.clock)` from core, so symbolic dates in saved rules resolve at evaluation time |

## Allowed and not allowed
- **Allowed:** create or modify files only under `packages/catalog/src/modules/` for **your assigned modules**. Small private helpers go inside your module file or in `packages/catalog/src/modules/_shared-<your-range>.ts`.
- **Not allowed:** editing `factories/`, `config.ts`, `@askai/core`, `@askai/store`, docs, CLAUDE.md, other agents' modules, or the registry; adding dependencies; running `git commit` (the lead commits after review).
- **If the store schema can't represent something,** model it with what exists (embedded fields, existing collections) and **list it in your report** under "store changes I'd recommend". Don't edit the store.

## Checklist before you report
- [ ] 10 actions per module, exact PDF names, ids `MNN.A01..A10`
- [ ] Every id input has `refs` or an explicit existence check; every rule throws the right `ActionError` code before writing
- [ ] Risk tags per the rules above; overlap groups and `useWhen` on colliding names
- [ ] Cross-module contracts in the table matched exactly
- [ ] `npx vitest run packages/catalog/src/modules/mNN-*` passes for each of your modules
- [ ] `pnpm --filter @askai/catalog typecheck` passes, and `npx eslint packages/catalog/src/modules/<your files>` is clean
- [ ] Report: per module, any action you couldn't implement meaningfully, judgment calls on risk tags, and recommended store changes
