import { describe, expect, it } from 'vitest';
import type { StepResult, TriageRoute } from '@askai/core';
import { recordContent, textBlocks, waitingText } from './format.ts';

describe('waitingText', () => {
  it('says something before triage has answered', () => {
    expect(waitingText(undefined)).toBe('Reading your request…');
  });
  it('has its own line for every route, none of them empty', () => {
    const routes: TriageRoute[] = ['direct', 'complex', 'followup', 'confirm_reply', 'clarify_reply', 'unsupported', 'smalltalk'];
    const lines = routes.map(waitingText);
    expect(lines.every((l) => l.trim().length > 0)).toBe(true);
    expect(new Set(lines).size).toBe(routes.length);
    expect(lines).not.toContain(waitingText(undefined));
  });
});

describe('textBlocks', () => {
  it('keeps plain text as one paragraph', () => {
    expect(textBlocks('Task created.')).toEqual([{ kind: 'p', parts: [{ text: 'Task created.', bold: false }] }]);
  });

  it('splits paragraphs, bullet and numbered lists, and bold runs', () => {
    const blocks = textBlocks('Done:\n- **Brightpath** created\n* deal opened\n\n1. first\n2) second\nWaiting for you.');
    expect(blocks.map((b) => b.kind)).toEqual(['p', 'ul', 'ol', 'p']);
    expect(blocks[1]).toEqual({ kind: 'ul', items: [[{ text: 'Brightpath', bold: true }, { text: ' created', bold: false }], [{ text: 'deal opened', bold: false }]] });
    expect(blocks[2]).toMatchObject({ kind: 'ol', items: [[{ text: 'first' }], [{ text: 'second' }]] });
  });

  it('does not read a bold run at the start of a line as a bullet', () => {
    expect(textBlocks('**Note:** draft only')[0]).toMatchObject({ kind: 'p' });
  });
});

describe('recordContent', () => {
  const record = (data: unknown): StepResult => ({
    stepId: 's1', status: 'done', attempts: 1, ms: 1,
    handle: { stepId: 's1', kind: 'record', count: 1, ids: ['eml_1'], preview: [], data },
  });

  it('gives the subject and full body of a single record', () => {
    expect(recordContent(record({ id: 'eml_1', subject: 'Welcome', body: 'Hi Dana' }))).toEqual({ title: 'Welcome', body: 'Hi Dana' });
    expect(recordContent(record({ id: 'nte_1', body: 'Prefers calls' }))).toEqual({ body: 'Prefers calls' });
    expect(recordContent(record({ id: 'rev_1', comment: 'Slow service', responseText: 'Sorry, Kelley' }))).toEqual({ body: 'Sorry, Kelley' });
  });

  it('gives nothing for records without a body, lists, or no data', () => {
    expect(recordContent(record({ id: 'con_1', name: 'Dana' }))).toBeUndefined();
    expect(recordContent(record({ id: 'rev_2', comment: 'Great', responseText: null }))).toBeUndefined();
    expect(recordContent({ ...record({ body: 'x' }), handle: { stepId: 's1', kind: 'list', count: 1, ids: [], preview: [], data: [{ body: 'x' }] } })).toBeUndefined();
    expect(recordContent(record(undefined))).toBeUndefined();
  });
});
