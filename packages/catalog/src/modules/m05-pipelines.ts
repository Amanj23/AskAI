/**
 * M05 Pipelines. Catalog: "Configure the stages and rules for sales pipelines."
 * Stages are embedded in the pipeline record; stage ids are `stg_<pipeline-slug>_<n>`, unique within the pipeline (a removed stage had no deals, so reuse is harmless).
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction, contains,
} from '../factories/index.ts';
import { sameText, slugify } from './_shared-a.ts';

type Pipeline = EntityTypes['pipelines'];
type Stage = Pipeline['stages'][number];
const MAX_STAGES = 20;
const prob = z.number().min(0).max(100).describe('win probability, percent');

const renumber = (stages: Stage[]): Stage[] => stages.map((s, i) => ({ ...s, order: i }));
const sorted = (p: Pipeline): Stage[] => [...p.stages].sort((a, b) => a.order - b.order);

/** Next stage id: one past the highest numeric suffix in use, so it never collides with an existing stage. */
function nextStageId(p: Pipeline): string {
  const prefix = `stg_${slugify(p.name).slice(0, 5) || 'pipe'}`;
  const max = p.stages.reduce((m, s) => Math.max(m, Number(/_(\d+)$/.exec(s.id)?.[1] ?? 0)), 0);
  return `${prefix}_${max + 1}`;
}

function assertStageNameFree(p: Pipeline, name: string, exceptId?: string): void {
  if (p.stages.some((s) => s.id !== exceptId && sameText(s.name, name))) {
    throw new ActionError('CONFLICT', `Pipeline ${p.name} already has a stage named "${name}"`);
  }
}

function requireStage(p: Pipeline, stageId: string): Stage {
  const s = p.stages.find((x) => x.id === stageId);
  if (!s) throw new ActionError('NOT_FOUND', `Stage ${stageId} not found in pipeline ${p.id}`, { pipelineId: p.id, stageId });
  return s;
}

export default defineModule({
  id: 'M05',
  key: 'pipelines',
  name: 'Pipelines',
  description: 'Configure the stages and rules for sales pipelines.',
  entity: 'pipelines',
  actions: [
    createAction({
      id: 'M05.A01', name: 'Create pipeline',
      description: 'Create a sales pipeline with an ordered list of stages. Win probabilities default to an even ramp up to 90% if omitted. Stage names must be unique within the pipeline.',
      synonyms: ['add a pipeline', 'set up a sales funnel board', 'new deal pipeline', 'define stages'],
      overlapGroup: 'create',
      useWhen: 'The thing being created is a sales pipeline with deal stages (not a website funnel or a workflow).',
      entity: 'pipelines',
      input: z.object({
        name: z.string().min(1).max(100),
        stages: z.array(z.object({ name: z.string().min(1).max(60), winProbability: prob.optional() })).min(1).max(MAX_STAGES),
      }),
      validate: (input, ctx) => {
        if (ctx.store.c('pipelines').find((p) => !p.archived && sameText(p.name, input.name)).length > 0) {
          throw new ActionError('CONFLICT', `A pipeline named "${input.name}" already exists`);
        }
        const names = input.stages.map((s) => s.name.trim().toLowerCase());
        if (new Set(names).size !== names.length) throw new ActionError('VALIDATION', 'Stage names must be unique');
      },
      build: (input, ctx) => {
        const prefix = `stg_${slugify(input.name).slice(0, 5) || 'pipe'}`;
        const n = input.stages.length;
        // Embedded ids only need to be unique within the pipeline; include the pipeline's future id for global uniqueness.
        const pid = ctx.store.c('pipelines').nextId();
        return {
          name: input.name.trim(),
          archived: false,
          stages: input.stages.map((s, i) => ({
            id: `${prefix}_${pid.slice(-4)}_${i + 1}`, name: s.name.trim(), order: i,
            winProbability: s.winProbability ?? (n === 1 ? 50 : Math.round((90 * i) / (n - 1))),
          })),
        };
      },
    }),

    getAction({
      id: 'M05.A02', name: 'Get pipeline configuration',
      description: 'Fetch one pipeline with its ordered stages, stage ids and win probabilities.',
      synonyms: ['show pipeline stages', 'pipeline setup', 'what stages does this pipeline have'],
      overlapGroup: 'get',
      useWhen: 'You need stage ids for a pipeline you already identified. To discover pipelines use List pipelines.',
      entity: 'pipelines',
    }),

    searchAction({
      id: 'M05.A03', name: 'List pipelines',
      description: 'List sales pipelines (with their stages), optionally filtered by name. Archived pipelines are hidden unless includeArchived is set.',
      synonyms: ['show all pipelines', 'what pipelines exist', 'sales funnels', 'available pipelines'],
      overlapGroup: 'search',
      useWhen: 'You need a pipeline id or want to see the stages available for deals.',
      entity: 'pipelines',
      textFields: ['name'],
      filters: { nameContains: contains('name', z.string()) },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M05.A04', name: 'Rename pipeline',
      description: 'Change a pipeline\'s name. Names must stay unique among active pipelines.',
      synonyms: ['change pipeline name', 'call this pipeline', 'retitle pipeline'],
      overlapGroup: 'rename',
      useWhen: 'Renaming the whole pipeline. To rename one stage use Rename pipeline stage.',
      entity: 'pipelines',
      input: z.object({ id: z.string(), name: z.string().min(1).max(100) }),
      guard: (p, i, ctx) => {
        if (ctx.store.c('pipelines').find((x) => x.id !== p.id && !x.archived && sameText(x.name, i.name)).length > 0) {
          throw new ActionError('CONFLICT', `A pipeline named "${i.name}" already exists`);
        }
      },
      apply: (_p, i) => ({ name: i.name.trim() }),
    }),

    customAction({
      id: 'M05.A05', name: 'Archive pipeline', kind: 'transition', risk: 'destructive', entity: 'pipelines',
      description: 'Archive a pipeline so no new deals can use it. Refused while it still has open opportunities; move or close them first.',
      synonyms: ['retire pipeline', 'close down pipeline', 'delete pipeline', 'remove sales funnel'],
      overlapGroup: 'archive',
      useWhen: 'The thing to archive is a sales pipeline.',
      input: z.object({ id: z.string() }),
      output: ENTITIES.pipelines.schema,
      handler: (input, ctx) => {
        const p = ctx.store.c('pipelines').require(input.id);
        if (p.archived) throw new ActionError('CONFLICT', `Pipeline ${p.id} is already archived`);
        const open = ctx.store.c('opportunities').count((o) => o.pipelineId === p.id && o.status === 'open');
        if (open > 0) throw new ActionError('GUARD_FAILED', `Pipeline ${p.name} still has ${open} open opportunities`, { openOpportunities: open });
        return ctx.store.c('pipelines').update(p.id, { archived: true }).after as Pipeline;
      },
    }),

    patchAction({
      id: 'M05.A06', name: 'Add pipeline stage',
      description: 'Add a stage to a pipeline at the end, or at a 0-based position. Win probability defaults to 0.',
      synonyms: ['new stage', 'insert a stage', 'add column to pipeline', 'extend the pipeline'],
      entity: 'pipelines',
      input: z.object({
        id: z.string().describe('pipelines id'),
        name: z.string().min(1).max(60),
        position: z.number().int().min(0).optional().describe('0-based index; default last'),
        winProbability: prob.optional(),
      }),
      guard: (p, i) => {
        if (p.stages.length >= MAX_STAGES) throw new ActionError('GUARD_FAILED', `A pipeline can have at most ${MAX_STAGES} stages`);
        assertStageNameFree(p, i.name);
        if (i.position !== undefined && i.position > p.stages.length) throw new ActionError('VALIDATION', `Position must be 0-${p.stages.length}`);
      },
      apply: (p, i) => {
        const stage: Stage = { id: nextStageId(p), name: i.name.trim(), order: 0, winProbability: i.winProbability ?? 0 };
        const list = sorted(p);
        list.splice(i.position ?? list.length, 0, stage);
        return { stages: renumber(list) };
      },
    }),

    patchAction({
      id: 'M05.A07', name: 'Rename pipeline stage',
      description: 'Rename one stage of a pipeline. Deals in the stage keep their place.',
      synonyms: ['change stage name', 'relabel stage', 'call this stage'],
      overlapGroup: 'rename',
      useWhen: 'Renaming a single stage. To rename the whole pipeline use Rename pipeline.',
      needs: ['M05.A02'],
      entity: 'pipelines',
      input: z.object({ id: z.string().describe('pipelines id'), stageId: z.string(), name: z.string().min(1).max(60) }),
      guard: (p, i) => { requireStage(p, i.stageId); assertStageNameFree(p, i.name, i.stageId); },
      apply: (p, i) => ({ stages: p.stages.map((s) => (s.id === i.stageId ? { ...s, name: i.name.trim() } : s)) }),
    }),

    patchAction({
      id: 'M05.A08', name: 'Reorder pipeline stages',
      description: 'Set the order of a pipeline\'s stages by giving ALL stage ids in the new order.',
      synonyms: ['rearrange stages', 'change stage order', 'move stage up', 'resequence pipeline'],
      overlapGroup: 'reorder',
      useWhen: 'Changing the order of stages inside a pipeline.',
      needs: ['M05.A02'],
      entity: 'pipelines',
      input: z.object({ id: z.string(), stageIds: z.array(z.string()).min(1).describe('every stage id exactly once, in the new order') }),
      guard: (p, i) => {
        const have = new Set(p.stages.map((s) => s.id));
        const got = new Set(i.stageIds);
        if (got.size !== i.stageIds.length || got.size !== have.size || [...got].some((x) => !have.has(x))) {
          throw new ActionError('VALIDATION', 'stageIds must list every stage of the pipeline exactly once', { expected: [...have] });
        }
      },
      apply: (p, i) => ({ stages: i.stageIds.map((sid, idx) => ({ ...p.stages.find((s) => s.id === sid)!, order: idx })) }),
    }),

    patchAction({
      id: 'M05.A09', name: 'Remove empty pipeline stage',
      description: 'Delete a stage that has no opportunities (open or closed). Refused if any deal is in it or it is the only stage.',
      synonyms: ['delete stage', 'drop unused stage', 'remove column from pipeline'],
      needs: ['M05.A02'],
      entity: 'pipelines',
      risk: 'destructive',
      input: z.object({ id: z.string(), stageId: z.string() }),
      guard: (p, i, ctx) => {
        requireStage(p, i.stageId);
        if (p.stages.length <= 1) throw new ActionError('GUARD_FAILED', 'A pipeline needs at least one stage');
        const n = ctx.store.c('opportunities').count((o) => o.pipelineId === p.id && o.stageId === i.stageId);
        if (n > 0) throw new ActionError('GUARD_FAILED', `Stage still holds ${n} opportunities; move them first`, { opportunities: n });
      },
      apply: (p, i) => ({ stages: renumber(sorted(p).filter((s) => s.id !== i.stageId)) }),
    }),

    patchAction({
      id: 'M05.A10', name: 'Set stage win probability',
      description: 'Set the win probability (0-100 percent) of one pipeline stage, used for forecasting.',
      synonyms: ['change stage probability', 'set chance of winning for stage', 'forecast weight', 'update stage percent'],
      needs: ['M05.A02'],
      entity: 'pipelines',
      input: z.object({ id: z.string(), stageId: z.string(), winProbability: prob }),
      guard: (p, i) => { requireStage(p, i.stageId); },
      apply: (p, i) => ({ stages: p.stages.map((s) => (s.id === i.stageId ? { ...s, winProbability: i.winProbability } : s)) }),
    }),
  ],
});
