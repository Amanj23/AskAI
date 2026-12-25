import { describe, expect, it } from 'vitest';
import type { StepResult, TriageRoute } from '@askai/core';
import { composerHeight, recordContent, rowText, textBlocks, waitingText } from './format.ts';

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

describe('rowText', () => {
  it('leads with the name and leaves out ids and timestamps', () => {
    expect(rowText({ id: 'con_1', createdAt: '2026-09-29T02:11:00.000Z', updatedAt: '2026-09-29T02:11:00.000Z', firstName: 'Colin', lastName: 'Franecki', email: 'colin@x.test', ownerId: 'usr_1' }))
      .toBe('Colin Franecki, colin@x.test');
  });

  it('puts identifying fields first', () => {
    expect(rowText({ status: 'sent', total: 80000, number: 'Q-2010' })).toBe('Q-2010, sent, 80000');
  });

  it('falls back to the id when nothing else is readable', () => {
    expect(rowText({ id: 'tsk_1', createdAt: '2026-12-17T04:30:00.000Z' })).toBe('tsk_1');
  });
});

describe('composerHeight', () => {
  it('fits the text until the limit, then scrolls', () => {
    expect(composerHeight(120, 300)).toEqual({ height: 120, scroll: false });
    expect(composerHeight(450, 300)).toEqual({ height: 300, scroll: true });
  });
});
