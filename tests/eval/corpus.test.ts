import { describe, expect, it } from 'vitest';
import { cacheKind } from '../../tools/eval/corpus.ts';
import { parentSet } from '../../tools/eval/report.ts';

describe('run set names', () => {
  it('give every variant its own set, whose parent is the plain run', () => {
    const plain = { every: 1, format: 'i420' as const };
    expect(cacheKind('corpus', plain)).toBe('corpus');
    expect(cacheKind('corpus-v2', { ...plain, maxSeconds: 20 })).toBe('corpus-v2-20s');
    expect(cacheKind('corpus', { ...plain, every: 2 })).toBe('corpus-every2');
    expect(cacheKind('avc-480p', { every: 1, format: 'rgba' })).toBe('avc-480p-rgba');
    expect(cacheKind('corpus-v3', { ...plain, learned: true })).toBe('corpus-v3-learned');
    for (const o of [{ ...plain, maxSeconds: 8 }, { ...plain, every: 2 }, { every: 1, format: 'rgba' as const }, { ...plain, learned: true }]) expect(parentSet(cacheKind('corpus', o))).toBe('corpus');
  });
});
