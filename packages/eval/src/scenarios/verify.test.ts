import { describe, expect, it } from 'vitest';
import { scenarioSchema } from './schema.ts';
import { verifyScenario } from './verify.ts';

const removePost = (user: string) => scenarioSchema.parse({
  id: 'fixture', category: 'direct', modules: ['M43'], notes: 'Remove a reported community post.',
  turns: [{ user, expect: { outcome: 'plan' }, oracle: [{ action: 'M43.A10', args: { id: 'cpo_0039' } }] }],
  assertions: [{ collection: 'communityPosts', where: [{ field: 'updatedAt', op: 'eq', value: '@now' }], count: { eq: 1 } }],
});

describe('eval:verify discoverability', () => {
  it('rejects a scenario whose oracle needs an id no read action lists', async () => {
    const r = await verifyScenario(removePost('get rid of that reported post'));
    expect(r.ok).toBe(false);
    expect(r.lines.join('\n')).toContain('uses cpo_0039, but no read action lists communityPosts');
  });
  it('does not count a get by id as a way to find a record', async () => {
    const r = await verifyScenario(scenarioSchema.parse({
      id: 'fixture', category: 'direct', modules: ['M43'], notes: 'Add a channel to a community.',
      turns: [{ user: 'add a wins channel to Acme Insiders', expect: { outcome: 'plan' }, oracle: [{ action: 'M43.A04', args: { communityId: 'com_0001', name: 'wins' } }] }],
      assertions: [{ collection: 'communityChannels', where: [{ field: 'name', op: 'eq', value: 'wins' }], count: { eq: 1 } }],
    }));
    expect(r.lines.join('\n')).toContain('uses com_0001, but no read action lists communities');
  });
  it('accepts the same id when the user typed it', async () => {
    expect((await verifyScenario(removePost('get rid of post cpo_0039'))).ok).toBe(true);
  });
});

describe('eval:verify module list', () => {
  it('rejects a scenario whose modules list misses an oracle action\'s module', async () => {
    const s = removePost('get rid of post cpo_0039');
    const r = await verifyScenario({ ...s, modules: ['M01'] });
    expect(r.ok).toBe(false);
    expect(r.lines.join('\n')).toContain('oracle action M43.A10 is in M43, which "modules" does not list');
  });
});
