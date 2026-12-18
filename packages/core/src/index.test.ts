import { describe, expect, it } from 'vitest';
import { name } from './index.ts';

describe('core', () => {
  it('exports placeholder', () => {
    expect(name).toBe('@askai/core');
  });
});
