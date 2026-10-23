// 25EF-02.pdf: Burgmüller Op. 100 No. 2, Mutopia Project (25EF-02-a4.pdf),
// typeset by Bas Wassink from the Collection Litolff, public domain
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HealthInfo, JobCreated, JobResult, JobStatus } from '../../src/web/omr/api.ts';
import { call, python, sleep, startHelper, type Helper } from './lib.ts';

const APP = { Origin: 'http://localhost:5188' };

describe.skipIf(!python || !process.env.KEYFALL_OMR_REAL)('copisteria through the helper (KEYFALL_OMR_REAL)', () => {
  let h: Helper;
  beforeAll(async () => {
    h = await startHelper(['--port', '0']);
  }, 30000);
  afterAll(() => h?.stop());

  it('reads the Mutopia page with its check reading', async () => {
    const body = fs.readFileSync(path.join(import.meta.dirname, 'fixtures/25EF-02.pdf'));
    const job = await call<JobCreated>(h.port, 'POST', '/jobs?check=1', { headers: { ...APP, 'Content-Type': 'application/pdf' }, body });
    expect(job.body).toMatchObject({ pages: 1, kinds: ['vector'] });
    let s: JobStatus;
    do {
      await sleep(500);
      s = (await call<JobStatus>(h.port, 'GET', `/jobs/${job.body.id}`, { headers: APP })).body;
    } while (s.state === 'queued' || s.state === 'running');
    expect(s.error).toBeNull();
    expect(s.state).toBe('done');
    const res = (await call<JobResult>(h.port, 'GET', `/jobs/${job.body.id}/result`, { headers: APP })).body;
    expect(res.pages).toEqual([{ page: 1, kind: 'vector', measures: 33, notes: expect.any(Number), seconds: expect.any(Number), skipped: false }]);
    expect(res.pages[0].notes).toBeGreaterThan(270);
    expect(res.pages[0].notes).toBeLessThan(296);
    expect(res.warnings.filter((w) => !w.includes('GPU'))).toEqual([]);
    for (const xml of [res.musicxml, res.check ?? '']) {
      expect(xml.match(/<measure /g)).toHaveLength(33);
      expect(xml).toContain('<print new-page="yes" page-number="1" />');
      expect(xml).toContain('<software>copisteria</software>');
    }
    const health = (await call<HealthInfo>(h.port, 'GET', '/health')).body;
    expect(health).toMatchObject({ version: '1.3.4', commit: 'fbc5ab6', detector: '28m', check: '2m', busy: false });
    expect(['cpu', 'cuda']).toContain(health.device);
  }, 600000);

  it('stops inside the detector pass on DELETE', async () => {
    const body = fs.readFileSync(path.join(import.meta.dirname, 'fixtures/25EF-02.pdf'));
    const job = await call<JobCreated>(h.port, 'POST', '/jobs', { headers: { ...APP, 'Content-Type': 'application/pdf' }, body });
    const status = () => call<JobStatus>(h.port, 'GET', `/jobs/${job.body.id}`, { headers: APP }).then((r) => r.body);
    let s = await status();
    while (s.state === 'queued' || (s.state === 'running' && s.stage !== 'detect')) {
      await sleep(20);
      s = await status();
    }
    expect(s).toMatchObject({ state: 'running', stage: 'detect' });
    const t = Date.now();
    await call(h.port, 'DELETE', `/jobs/${job.body.id}`, { headers: APP });
    while (s.state === 'running') {
      await sleep(20);
      s = await status();
    }
    expect(s.state).toBe('cancelled');
    expect(Date.now() - t).toBeLessThan(5000);
  }, 120000);
});
