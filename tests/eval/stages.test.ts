import { describe, expect, it } from 'vitest';
import { loadImpl, probeStages } from '../../tools/eval/stages.ts';

describe('loadImpl', () => {
  it('loads what imports, probes every stage and fingerprints the code it loaded', async () => {
    const impl = await loadImpl();
    expect(impl.code.vision).toMatch(/^[0-9a-f]{8}(>[0-9a-f]{8})?$/);
    expect(impl.code.score).toMatch(/^[0-9a-f]{8}(>[0-9a-f]{8})?$/);
    const stages = probeStages(impl);
    for (const s of Object.values(stages)) expect(['real', 'stub', 'error']).toContain(s.state);
    if (!impl.createSession) expect(stages.session.state).toBe('error');
  });
});
