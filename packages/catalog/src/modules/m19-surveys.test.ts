import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m19-surveys.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const questions = [
  { text: 'How satisfied are you?', type: 'rating' },
  { text: 'What went wrong?', type: 'text' },
  { text: 'Would you recommend us?', type: 'nps' },
  { text: 'Pick features', type: 'multi_choice', options: ['Speed', 'Price', 'Support'] },
];
const published = async (): Promise<{ id: string }> => {
  const s = await run('M19.A01', { name: 'Pub survey', questions });
  await run('M19.A06', { id: s.id, questionId: 'q1', rules: [{ ifAnswer: '5', goToQuestionId: 'q3' }] });
  return run('M19.A07', { id: s.id });
};

describe('M19 Surveys', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create survey', 'Get survey definition', 'List surveys', 'Add survey question', 'Update survey question',
      'Set question branching rules', 'Publish survey', 'Close survey', 'Submit simulated survey response', 'Get survey response summary',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M19.A01': 'write', 'M19.A03': 'read', 'M19.A07': 'external', 'M19.A08': 'destructive', 'M19.A09': 'write', 'M19.A10': 'read' });
  });

  it('create normalizes options by type and validates choices', async () => {
    const s = await run('M19.A01', { name: 'S', questions });
    expect(s.questions.map((q: { id: string; order: number; options: string[] }) => [q.id, q.order, q.options.length])).toEqual([['q1', 0, 5], ['q2', 1, 0], ['q3', 2, 11], ['q4', 3, 3]]);
    expect(s.questions[2].options[0]).toBe('0');
    await expect(run('M19.A01', { name: 'x', questions: [{ text: 'c', type: 'single_choice', options: ['only'] }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M19.A01', { name: 'x', questions: [{ text: 't', type: 'text', options: ['a'] }] })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('questions can be added/updated only while draft', async () => {
    const s = await run('M19.A01', { name: 'Edit', questions });
    const added = await run('M19.A04', { id: s.id, question: { text: 'Why?', type: 'text' }, position: 1 });
    expect(added.questions.map((q: { text: string; order: number }) => [q.text, q.order])[1]).toEqual(['Why?', 1]);
    expect(new Set(added.questions.map((q: { id: string }) => q.id)).size).toBe(5);
    const upd = await run('M19.A05', { id: s.id, questionId: 'q4', options: ['A', 'B'] });
    expect(upd.questions.find((q: { id: string }) => q.id === 'q4').options).toEqual(['A', 'B']);
    await expect(run('M19.A05', { id: s.id, questionId: 'q9', text: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await run('M19.A07', { id: s.id });
    await expect(run('M19.A04', { id: s.id, question: { text: 'Late', type: 'text' } })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M19.A05', { id: s.id, questionId: 'q1', text: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M19.A06', { id: s.id, questionId: 'q1', rules: [] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('branching rules: options, forward-only targets, no text questions, no duplicates', async () => {
    const s = await run('M19.A01', { name: 'Branch', questions });
    await expect(run('M19.A06', { id: s.id, questionId: 'q1', rules: [{ ifAnswer: '9', goToQuestionId: 'q3' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M19.A06', { id: s.id, questionId: 'q3', rules: [{ ifAnswer: '10', goToQuestionId: 'q1' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M19.A06', { id: s.id, questionId: 'q1', rules: [{ ifAnswer: '1', goToQuestionId: 'q9' }] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M19.A06', { id: s.id, questionId: 'q2', rules: [{ ifAnswer: 'x', goToQuestionId: 'q3' }] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M19.A06', { id: s.id, questionId: 'q1', rules: [{ ifAnswer: '1', goToQuestionId: 'q3' }, { ifAnswer: '1', goToQuestionId: 'q4' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    const ok = await run('M19.A06', { id: s.id, questionId: 'q1', rules: [{ ifAnswer: '1', goToQuestionId: 'q3' }] });
    expect(ok.questions[0].branching).toEqual([{ ifAnswer: '1', goToQuestionId: 'q3' }]);
    // changing a question's options clears its now-stale rules
    const changed = await run('M19.A05', { id: s.id, questionId: 'q1', type: 'nps' });
    expect(changed.questions[0].branching).toEqual([]);
  });

  it('publish needs questions; close only from published and cannot be undone', async () => {
    const empty = await run('M19.A01', { name: 'Empty' });
    await expect(run('M19.A07', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M19.A08', { id: empty.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const p = await published();
    expect(await run('M19.A08', { id: p.id })).toMatchObject({ status: 'closed' });
    await expect(run('M19.A07', { id: p.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(run('M19.A08', { id: p.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('responses: only published surveys, valid options, and branching skips are enforced', async () => {
    const draft = await run('M19.A01', { name: 'D', questions });
    await expect(run('M19.A09', { id: draft.id, answers: [{ questionId: 'q1', answer: '3' }] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const p = await published();
    await expect(run('M19.A09', { id: p.id, answers: [{ questionId: 'q1', answer: '7' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M19.A09', { id: p.id, answers: [{ questionId: 'q9', answer: 'x' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M19.A09', { id: p.id, answers: [{ questionId: 'q4', answer: 'Speed|Magic' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    // answering 5 on q1 jumps to q3, so q2 is skipped
    await expect(run('M19.A09', { id: p.id, answers: [{ questionId: 'q1', answer: '5' }, { questionId: 'q2', answer: 'n/a' }] })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('skipped') });
    const ok = await run('M19.A09', { id: p.id, answers: [{ questionId: 'q1', answer: '5' }, { questionId: 'q3', answer: '10' }, { questionId: 'q4', answer: 'Speed|Price' }] });
    expect(ok).toMatchObject({ surveyId: p.id, contactId: null, submittedAt: store.clock.now().toISOString() });
    // a low rating follows the default path, so q2 is answerable
    expect((await run('M19.A09', { id: p.id, answers: [{ questionId: 'q1', answer: '2' }, { questionId: 'q2', answer: 'slow' }] })).id).toBeTruthy();
    await run('M19.A08', { id: p.id });
    await expect(run('M19.A09', { id: p.id, answers: [{ questionId: 'q1', answer: '3' }] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('summary computes averages, NPS score, option counts and text samples', async () => {
    const s = await run('M19.A01', { name: 'Sum', questions: [{ text: 'rate', type: 'rating' }, { text: 'nps', type: 'nps' }, { text: 'feat', type: 'single_choice', options: ['A', 'B'] }, { text: 'say', type: 'text' }] });
    await run('M19.A07', { id: s.id });
    const submit = (a: [string, string][]) => run('M19.A09', { id: s.id, answers: a.map(([questionId, answer]) => ({ questionId, answer })) });
    await submit([['q1', '5'], ['q2', '10'], ['q3', 'A'], ['q4', 'great']]);
    await submit([['q1', '3'], ['q2', '9'], ['q3', 'A']]);
    await submit([['q1', '1'], ['q2', '3'], ['q3', 'B']]);
    await submit([['q2', '7']]);
    const sum = await run('M19.A10', { id: s.id });
    expect(sum.responseCount).toBe(4);
    const [q1, q2, q3, q4] = sum.questions;
    expect(q1).toMatchObject({ answered: 3, average: 3 });
    expect(q2).toMatchObject({ answered: 4, average: 7.25, npsScore: 25 }); // promoters 2, detractors 1 of 4
    expect(q3.counts).toEqual({ A: 2, B: 1 });
    expect(q4).toMatchObject({ answered: 1, samples: ['great'] });
    const empty = await run('M19.A01', { name: 'None', questions });
    expect(await run('M19.A10', { id: empty.id })).toMatchObject({ responseCount: 0 });
  });
});
