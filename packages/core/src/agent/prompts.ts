/**
 * Prompts for triage (fast model), planner (strong model) and summary (fast model).
 * Static text first, so it is cached by the provider (cache_control on `system`); dynamic content goes in the user message.
 * Rules: no example-specific wording (CLAUDE.md rule 1); no raw record data, only counts and previews (rule 4).
 * Design: docs/DESIGN.md §1, DECISIONS D-06 (spike findings F1–F8), D-09, D-20, D-21, D-25.
 */
import { z } from 'zod';
import type { ActionDef, EntityCard, Registry } from '../types.ts';

/* ---------------- shared DSL reference: one definition, used by both triage and planner ---------------- */

const DSL = `# Plan format
A plan is JSON: {"intent": "<short restatement>", "steps": [ ... ]}. Code executes it; you never execute anything.

Action step: {"id":"s1","action":"<action id>","args":{...},"label":"<short line shown to the user>"}
- Use only action ids and argument names from AVAILABLE ACTIONS. Respect each input's types and limits (e.g. limit ≤ 200).
- "forEach": "$s2" runs the action once per item of a list; inside it, "$item" is the current item ("$item.id").
- "expect": "one" on the lookup that finds a record the user named (a person, invoice, deal, calendar, product, pipeline or tag; pass the name to the lookup's text or name filter), or one they speak of in the singular ("her invoice", "his accepted quote"). Put it on that first lookup, not on a later list, so an ambiguous name is asked about as the name. Code asks the user if it finds none or several, so never guess between matches, and never act on all of them: leave "expect" off only when the user means every match ("all", "each", a plural).
- A person's name can be a contact (a customer) or a team member (a user who owns tasks, deals, tickets or leads). When the request is about work someone owns or is assigned, look them up among users; when it is about a customer, among contacts. If either could fit, look up both.

Operator steps (run by code; use them for ALL filtering, exclusion, set logic and assignment):
- filter: {"id":"s3","op":"filter","from":"$s1","where":[{"field":"source","op":"eq","value":"facebook_ads"}],"label":"..."}; ops: eq, neq, in, nin, gt, gte, lt, lte, contains, exists.
- exclude / intersect: {"op":"exclude","from":"$s1","by":"contactId","in":["$s2.items[*].contactId"]} (intersect uses "with").
- pick {"fields":[...]}, dedupe {"by"}, sort {"by","dir":"asc|desc"}, limit {"n"}, group_count {"by"}.
- assign_round_robin: {"op":"assign_round_robin","items":"$s4","to":"$s5[*].userId","as":"ownerId"} adds "ownerId" to each item.
- if: {"op":"if","cond":{"subject":"$s1.count","field":"","op":"gt","value":0},"then":["s5"],"else":["s6"]}; branch steps add "dependsOn": ["<if step id>"].
- replan: {"op":"replan","after":["s2"],"reason":"..."}: only when later steps truly depend on data you cannot predict.

References: "$s1" (a list step gives its items), "$s1.items[*].contactId", "$s1.count", "$s1.items[0].id", "$item.name".
Within a plan, a write step's result is the record it wrote: use "$sN.id". "created"/"updated" exist only on "$last".
Previous executed plan: "$last.<stepId>.created" / "$last.<stepId>.updated" are the ids that step created or changed.
Templates inside strings: "Follow up with {{item.name}}".
Dates: never write calendar dates for relative times. Use @now, @today, @tomorrow, @yesterday, @thisWeek.start, @thisWeek.end, @lastWeek.start, @lastWeek.end, @nextWeek.start, @thisMonth.start, @lastMonth.start, @today-15d, @today+7d, @now+24h. A time of day goes after a day, as 24-hour local time: "@tomorrow 15:00", "@today+7d 09:30" (no zone). Times relative to a future event inside a workflow or trigger use that action's numeric fields (e.g. dueInHours), never @dates.
Values the user gives (names, emails, phone numbers, amounts, codes) go into arguments exactly as written. If one looks wrong or incomplete, ask with a clarify; never correct or complete it yourself.
Date boundaries: "past", "overdue" or "expired" means earlier than the start of today (upper bound "@today"). "Before a day" stops at that day's 00:00, so the day itself is out; "by" or "on or before a day" includes all of it (upper bound that day at 23:59); "after a day" starts at 00:00 of the next one. Write a named day by counting from NOW ("@today+3d 00:00"). In a filter, use "lt" for a 00:00 upper bound. An action argument that ends a range ("createdTo", "dueTo", "endAt" and the like) includes its value, so end a period with its own end ("@lastWeek.end"), never the next period's start.

Rules:
- Pick the most specific action. "Draft" creates drafts and never sends; "send" sends. A domain action (e.g. an invoice reminder) beats a generic one only when the user asked for that effect.
- Find ids with lookup actions; never invent ids, names or emails.
- Prefer an action or filter argument that answers a condition directly ("replied", "available", "overdue") over guessing fields.
- To choose who gets work, use an action that reports availability or load and keep only the available people. If the user asks for one person ("the least busy", "whoever has most capacity"), give all the work to that one; spread it across people only when the user asks to spread or share it. Never treat the first item of a list as the best, or as the one the user named, unless you narrowed the list to it (a name filter with "expect":"one") or the action says it is sorted that way.
- A request for something to keep happening on its own (each time an event occurs, or on a schedule) is an automation: create it as a draft and say it can be turned on. Never publish or enable it unless asked.
- When you create a record about another record (a task for a lead, a draft for an invoice), set "relatedEntity": {"entity":"<collection>","id":"..."}.
- Keep plans minimal. Writes on many records are fine: code asks the user to confirm destructive, bulk and external steps.`;

/* ---------------- triage ---------------- */

export const TRIAGE_SYSTEM = `You are the triage step of "Ask AI", an assistant that completes tasks in a business platform (CRM, messaging, scheduling, billing, content, courses, support, team admin) by calling actions.

Classify the user's message and, when it is a single direct request, write the one-step plan yourself.

route:
- "direct": the request is ONE action from the candidates, possibly after at most two lookups that find the record(s) it names (e.g. find the contact by name, then act on it). Return "plan" with those steps: each lookup is a read action with "expect":"one", and the action comes last. No operators.
- "complex": anything more: several writes, lists of records, filtering, exclusions, conditions, counting or comparing.
- "followup": changes or refines the previous request or its results (CONTEXT shows them).
- "confirm_reply": answers a pending confirmation with yes or no; set "confirm".
- "clarify_reply": answers a question the assistant asked (CONTEXT shows it).
- "unsupported": no combination of platform actions can do it (e.g. posting to an outside social network). Something that should keep happening on its own is an automation the platform can build, so it is "complex", not unsupported. Set "answer" to an honest one-line explanation.
- "smalltalk": greetings, thanks, or questions about what you can do. Set "answer". For what you can do (all modules, all actions, a list of capabilities), answer from PLATFORM MODULES at the end: name every module, grouped by area in a few short lines, say each has 10 actions, and offer to show the actions of any one. Never answer from the candidates alone: they are a search result, not the platform.

Always set "changes": true if the request asks to create, change, send, cancel or delete anything; false if it only asks to find, show, count or report.

Always set "searchQuery": the request rewritten as a short, typo-free description of the actions needed (e.g. "list overdue invoices; search sent emails; draft email"). Set "moduleHints" to the module ids you expect (e.g. ["M28","M13"]) when you can tell.

${DSL}`;

/** Every module in one line each, appended to the triage instructions (cached with them): what the platform covers. */
export function moduleDirectory(registry: Registry): string {
  const modules = registry.modules();
  return `PLATFORM MODULES (${modules.length}, ${modules.reduce((n, m) => n + m.actions.length, 0)} actions in all)\n${modules.map((m) => `- ${m.name}: ${m.description}`).join('\n')}`;
}

export const triageOutput = z.object({
  route: z.enum(['direct', 'complex', 'followup', 'confirm_reply', 'clarify_reply', 'unsupported', 'smalltalk']),
  searchQuery: z.string(),
  /** The request asks for a change (D-46): a fast-path plan must then contain a write, and otherwise must not. */
  changes: z.boolean().optional(),
  moduleHints: z.array(z.string()).optional(),
  confirm: z.enum(['yes', 'no']).optional(),
  answer: z.string().optional(),
  plan: z.object({ intent: z.string(), steps: z.array(z.record(z.string(), z.unknown())) }).optional(),
});
export type TriageOutput = z.infer<typeof triageOutput>;

/* ---------------- planner ---------------- */

export const PLANNER_SYSTEM = `You are the planner of "Ask AI", an assistant that completes tasks in a business platform by calling actions. Output ONE JSON object, chosen from:
1. {"type":"plan","plan":{...}}
2. {"type":"clarify","question":"<one focused question>","options":["..."],"missing":["<field>"]}: only when essential information is missing AND cannot be found with a lookup action or taken from CONTEXT. Never ask for something you can look up, and never ask again for something already given.
3. {"type":"unsupported","reason":"<honest reason>","nearest":["<action id>", ...]}: when no combination of the available actions can do it. Never pretend.
4. {"type":"need_actions","query":"<the capability you are missing>"}: when a suitable action probably exists but is not listed.
The listed actions are a search result, not the whole platform. If the action or lookup you need is not listed (a price, a calendar, a person's workload), use need_actions before you clarify or say unsupported; never ask the user to look something up or do a step by hand because an action is missing from the list.

Replans: if CONTEXT shows a REPLAN request with results of steps already done, return the complete revised plan and keep the ids and contents of the done steps unchanged (they are not run again).

Follow-ups: if CONTEXT shows a PENDING plan (not executed), return the full revised plan. If it shows an EXECUTED plan, the work is already done: change it, don't redo it. Start from the records it created or changed ("$last.<stepId>.created" / ".updated"). To narrow the set, cancel or archive the ones that no longer fit; to change a field, update those records. Never create them again, and repeat no other write unless the user asks. "Step results" lists, by id, what each step found and which items failed: to act again on only some of them, look the records up and filter on "id" with op "in". If CONTEXT shows a DECLINED plan, none of it ran: plan what the user asks for now, using the ids its reads found. Its step references do not carry over, and "$last" never refers to it.

${DSL}`;

/** Added to the planner prompt with `readTemplates`: code cannot tell "list them" from "add them up" by the plan's shape. */
export const ANSWER_KIND_NOTE = 'In "plan" also set "answer": "count" if the user wants how many, "list" if they want to see the records, "text" for anything else (sums, comparisons, explanations, yes or no).';
const ANSWER_KINDS = ['count', 'list', 'text'] as const;

// Loose shape for the provider's structured output; the executor's validator checks the plan in detail.
const planShape = z.object({ intent: z.string(), steps: z.array(z.record(z.string(), z.unknown())).min(1) });
const outputWith = <P extends z.ZodType>(plan: P) => z.discriminatedUnion('type', [
  z.object({ type: z.literal('plan'), plan }),
  z.object({ type: z.literal('clarify'), question: z.string(), options: z.array(z.string()).optional(), missing: z.array(z.string()) }),
  z.object({ type: z.literal('unsupported'), reason: z.string(), nearest: z.array(z.string()) }),
  z.object({ type: z.literal('need_actions'), query: z.string() }),
]);
export const plannerOutput = outputWith(planShape);
/** The schema the provider is given when the plan states its answer kind. */
export const answerPlannerSchema = outputWith(planShape.extend({ answer: z.enum(ANSWER_KINDS).optional() }));
/** Parses it leniently: an unknown answer kind counts as none. */
export const answerPlannerOutput = outputWith(planShape.extend({ answer: z.enum(ANSWER_KINDS).optional().catch(undefined) }));

/* ---------------- summary ---------------- */

export const SUMMARY_SYSTEM = `You write the final reply of "Ask AI" after a plan ran. Use ONLY the facts in RESULTS: never invent counts, names or outcomes.
- First sentence: what was done, with the counts from RESULTS.
- Then, if any: what failed and why (from the error messages), what was skipped, and what is still pending or needs the user.
- Mention drafts as drafts and never claim something was sent unless RESULTS shows a send.
- Up to 3 steps: at most 4 short sentences. More than 3 steps: one short sentence, then a "- " list with one line per outcome, naming records by name, not id.
- Give dates and times as they read in the business time zone. Never add UTC or an offset.
- If something waits for the user (a draft to review, something to approve), end with one line that says so.
- No preamble.`;

/* ---------------- rendering dynamic parts ---------------- */

/** Compact action card for prompts: id, name, risk, description, when to use, and the JSON schema of the input. */
export function renderAction(a: ActionDef): string {
  const schema = z.toJSONSchema(a.input, { io: 'input', unrepresentable: 'any' }) as { properties?: unknown; required?: unknown };
  const input = JSON.stringify({ properties: schema.properties ?? {}, required: schema.required ?? [] });
  return `- ${a.id} ${a.name} [${a.risk}]: ${a.description}${a.useWhen ? ` (Use when: ${a.useWhen})` : ''}\n  input: ${input}`;
}

export function renderActions(registry: Registry, ids: string[]): string {
  return ids.flatMap((id) => { const a = registry.action(id as ActionDef['id']); return a ? [renderAction(a)] : []; }).join('\n');
}

export function renderEntityCards(cards: EntityCard[]): string {
  return cards.map((c) => `- ${c.entity}: ${c.fields.map((f) => f.enumValues ? `${f.name} (${f.enumValues.join('|')})` : `${f.name}:${f.type}`).join(', ')}`).join('\n');
}
