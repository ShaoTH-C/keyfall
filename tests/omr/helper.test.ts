import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HealthInfo, HelperError, JobCreated, JobResult, JobStatus } from '../../src/web/omr/api.ts';
import { call, helperPy, pdf, png1, python, sleep, startHelper, type Helper } from './lib.ts';

const APP = 'http://localhost:5188';
const pdfHeaders = { 'Content-Type': 'application/pdf', Origin: APP };

describe.skipIf(!python)('OMR helper over HTTP (fake engine; KEYFALL_OMR_PYTHON)', () => {
  let h: Helper;
  beforeAll(async () => {
    h = await startHelper(['--fake', '--port', '0']);
  });
  afterAll(() => h?.stop());

  const post = (body: Buffer, query = '', headers: Record<string, string> = pdfHeaders) =>
    call<JobCreated & HelperError>(h.port, 'POST', `/jobs${query}`, { headers, body });
  const status = (id: string) => call<JobStatus>(h.port, 'GET', `/jobs/${id}`, { headers: { Origin: APP } }).then((r) => r.body);
  const until = async (id: string, done: (s: JobStatus) => boolean, seen: JobStatus[] = []) => {
    for (let i = 0; i < 400; i++) {
      const s = await status(id);
      seen.push(s);
      if (done(s)) return s;
      await sleep(25);
    }
    throw new Error(`job ${id} never got there: ${JSON.stringify(seen.at(-1))}`);
  };
  const finished = (s: JobStatus) => ['done', 'failed', 'cancelled'].includes(s.state);
  const result = (id: string) => call<JobResult & HelperError>(h.port, 'GET', `/jobs/${id}/result`, { headers: { Origin: APP } });

  it('reports itself on /health in the shape of HealthInfo', async () => {
    const r = await call<HealthInfo>(h.port, 'GET', '/health');
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['api', 'busy', 'check', 'commit', 'detector', 'device', 'engine', 'maxBytes', 'maxPages', 'version']);
    expect(r.body).toMatchObject({ api: 1, engine: 'copisteria', detector: '28m', check: '2m', device: 'cpu', busy: false, maxPages: 60, maxBytes: 100 * 2 ** 20 });
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('answers a preflight from the app with CORS and private-network headers', async () => {
    const r = await call(h.port, 'OPTIONS', '/jobs', {
      headers: { Origin: APP, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type', 'Access-Control-Request-Private-Network': 'true' },
    });
    expect(r.status).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBe(APP);
    expect(r.headers['access-control-allow-methods']).toBe('GET, POST, DELETE');
    expect(r.headers['access-control-allow-headers']).toBe('Content-Type');
    expect(r.headers['access-control-allow-private-network']).toBe('true');
    expect(r.headers.vary).toBe('Origin');
    for (const origin of ['http://127.0.0.1:4173', 'http://[::1]:5188', 'https://localhost']) {
      const plain = await call(h.port, 'GET', '/health', { headers: { Origin: origin } });
      expect(plain.headers['access-control-allow-origin']).toBe(origin);
    }
  });

  it('refuses other origins and foreign Host headers before reading anything', async () => {
    for (const method of ['GET', 'OPTIONS']) {
      const r = await call<HelperError>(h.port, method, '/health', { headers: { Origin: 'https://evil.example' } });
      expect(r.status).toBe(403);
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
      expect(r.body.error).toBe('origin https://evil.example is not allowed: start the helper with --allow-origin https://evil.example');
    }
    const null_ = await call<HelperError>(h.port, 'GET', '/health', { headers: { Origin: 'null' } });
    expect(null_.body.error).toBe('origin null is not allowed');
    const evil = await post(pdf(1), '', { 'Content-Type': 'application/pdf', Origin: 'http://localhost.evil.example' });
    expect(evil.status).toBe(403);
    for (const host of ['evil.example', `evil.example:${h.port}`, '127.0.0.1', `localhost:${h.port + 1}`]) {
      const r = await call<HelperError>(h.port, 'GET', '/health', { headers: { Host: host } });
      expect(r.status, host).toBe(403);
      expect(r.body.error).toBe('unexpected Host header');
    }
    expect((await call(h.port, 'GET', '/health', { headers: { Host: `localhost:${h.port}` } })).status).toBe(200);
  });

  it('takes only PDF, PNG and JPEG, with a length, up to maxBytes', async () => {
    const text = await post(Buffer.from('hello'), '', { 'Content-Type': 'text/plain', Origin: APP });
    expect(text.status).toBe(415);
    expect(text.body.error).toBe('send a PDF, PNG or JPEG file');
    const big = await call<HelperError>(h.port, 'POST', '/jobs', { headers: { ...pdfHeaders, 'Content-Length': String(100 * 2 ** 20 + 1) } });
    expect(big.status).toBe(413);
    expect(big.body.error).toBe('the file is larger than 100 MB');
    const fake = await post(Buffer.from('%PNG not really'), '', { 'Content-Type': 'image/png', Origin: APP });
    expect(fake.status).toBe(422);
    expect(fake.body.error).toBe('the image could not be opened (damaged, or not a PNG or JPEG)');
    const notPdf = await post(Buffer.from('hello'), '');
    expect(notPdf.status).toBe(422);
    expect(notPdf.body.error).toBe('the PDF could not be opened (damaged, or not a PDF)');
    const locked = await post(pdf(1, undefined, '/Encrypt 9 0 R '));
    expect(locked.status).toBe(422);
    expect(locked.body.error).toBe('the PDF is password-protected');
  });

  it('checks the page range and the page limit', async () => {
    expect((await post(pdf(61))).body.error).toBe('61 pages is more than 60 at a time: choose a page range');
    expect((await post(pdf(3), '?pages=4')).body.error).toBe('the file has only 3 pages');
    for (const bad of ['0', '3-2', 'x', '1-']) {
      const r = await post(pdf(3), `?pages=${bad}`);
      expect(r.status, bad).toBe(400);
      expect(r.body.error).toBe('pages must look like 3 or 2-5');
    }
    const some = await post(pdf(70, { kinds: { '11': 'scan' } }), '?pages=10-12');
    expect(some.status).toBe(202);
    expect(some.body).toMatchObject({ pages: 3, kinds: ['vector', 'scan', 'vector'] });
    const s = await until(some.body.id, finished);
    expect(s.state).toBe('done');
    expect((await result(some.body.id)).body.pages.map((p) => p.page)).toEqual([10, 11, 12]);
  });

  it('reads two pages with progress, joins them and returns the check reading', async () => {
    const r = await post(pdf(2, { delay: 0.12 }), '?check=1');
    expect(r.status).toBe(202);
    expect(Object.keys(r.body).sort()).toEqual(['id', 'kinds', 'pages']);
    expect(r.body).toMatchObject({ pages: 2, kinds: ['vector', 'vector'] });
    expect(r.body.id).toMatch(/^[0-9a-f]{12}$/);
    const seen: JobStatus[] = [];
    const last = await until(r.body.id, finished, seen);
    expect(last).toMatchObject({ state: 'done', page: 2, pages: 2, done: 2, eta: 0, error: null, stage: null });
    expect(Object.keys(last).sort()).toEqual(['done', 'elapsed', 'error', 'eta', 'page', 'pages', 'stage', 'state', 'warnings']);
    const running = seen.filter((s) => s.state === 'running');
    expect(running.some((s) => s.page === 1 && s.done === 0)).toBe(true);
    expect(running.some((s) => s.page === 2 && s.done === 1)).toBe(true);
    expect(new Set(running.map((s) => s.stage))).toEqual(new Set(['render', 'detect', 'read', 'write', 'check']));
    expect(running.filter((s) => s.done === 0).every((s) => s.eta === null)).toBe(true);
    const later = running.filter((s) => s.done === 1);
    expect(later.every((s) => typeof s.eta === 'number' && s.eta >= 0 && s.eta < 2)).toBe(true);
    expect(last.elapsed).toBeGreaterThan(1);

    const res = await result(r.body.id);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['check', 'musicxml', 'pages', 'warnings']);
    const marks = (xml: string) => [...xml.matchAll(/<print new-page="yes" page-number="(\d+)" \/>/g)].map((m) => m[1]);
    expect(marks(res.body.musicxml)).toEqual(['1', '2']);
    expect(marks(res.body.check ?? '')).toEqual(['1', '2']);
    expect([...res.body.musicxml.matchAll(/<measure number="(\d+)"/g)].map((m) => Number(m[1]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(res.body.musicxml).toContain('<software>copisteria</software>');
    expect(res.body.musicxml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise')).toBe(true);
    expect(res.body.check).not.toBe(res.body.musicxml);
    expect(res.body.pages).toEqual([
      { page: 1, kind: 'vector', measures: 4, notes: 20, seconds: expect.any(Number), skipped: false },
      { page: 2, kind: 'vector', measures: 4, notes: 20, seconds: expect.any(Number), skipped: false },
    ]);
    expect(res.body.warnings).toEqual([]);
  });

  it('leaves the check reading out unless asked', async () => {
    const r = await post(pdf(1, { delay: 0 }));
    await until(r.body.id, finished);
    expect((await result(r.body.id)).body.check).toBeNull();
  });

  it('skips a page without music with a warning, and fails when no page has any', async () => {
    const r = await post(pdf(3, { delay: 0, empty: [2] }), '?check=1');
    const s = await until(r.body.id, finished);
    expect(s.state).toBe('done');
    expect(s.warnings).toEqual(['page 2: no music found']);
    const res = (await result(r.body.id)).body;
    expect(res.pages.map((p) => [p.page, p.skipped, p.measures])).toEqual([[1, false, 4], [2, true, 0], [3, false, 4]]);
    expect([...res.musicxml.matchAll(/page-number="(\d+)"/g)].map((m) => m[1])).toEqual(['1', '3']);
    expect([...(res.check ?? '').matchAll(/page-number="(\d+)"/g)].map((m) => m[1])).toEqual(['1', '3']);
    expect(res.warnings).toEqual(['page 2: no music found']);

    const none = await post(pdf(2, { delay: 0, empty: [1, 2] }));
    const f = await until(none.body.id, finished);
    expect(f).toMatchObject({ state: 'failed', error: 'no music found on any page' });
    expect(f.warnings).toEqual(['page 1: no music found', 'page 2: no music found']);
    const nr = await result(none.body.id);
    expect(nr.status).toBe(409);
    expect(nr.body.error).toBe('the job is failed, not done');
  });

  it('keeps going past a page the engine cannot read, and fails cleanly when the engine cannot load', async () => {
    const r = await post(pdf(2, { delay: 0, fail: [1] }));
    const s = await until(r.body.id, finished);
    expect(s.state).toBe('done');
    expect(s.warnings).toEqual(['page 1 could not be read (RuntimeError: the fake engine was told to fail on this page)']);
    expect((await result(r.body.id)).body.pages[0]).toMatchObject({ page: 1, skipped: true, measures: 0 });
    const broken = await post(pdf(1, { broken: true }));
    expect(await until(broken.body.id, finished)).toMatchObject({ state: 'failed', error: 'the fake engine was told not to load' });
  });

  it('reads a PNG or a JPEG as one image page', async () => {
    const r = await post(png1, '', { 'Content-Type': 'image/png', Origin: APP });
    expect(r.body).toMatchObject({ pages: 1, kinds: ['image'] });
    expect((await until(r.body.id, finished)).state).toBe('done');
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const j = await post(jpeg, '', { 'Content-Type': 'image/jpeg', Origin: APP });
    expect(j.body).toMatchObject({ pages: 1, kinds: ['image'] });
    expect((await until(j.body.id, finished)).state).toBe('done');
    const misnamed = await post(png1, '', { 'Content-Type': 'image/jpeg', Origin: APP });
    expect(misnamed.status).toBe(422);
    expect(misnamed.body.error).toBe('the image could not be opened (damaged, or not a PNG or JPEG)');
  });

  it('turns away a second file while busy, and cancels on DELETE', async () => {
    const r = await post(pdf(3, { delay: 0.3 }));
    await until(r.body.id, (s) => s.state === 'running' && s.stage !== null);
    expect((await call<HealthInfo>(h.port, 'GET', '/health')).body.busy).toBe(true);
    const second = await post(pdf(1));
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('the helper is busy with another file');
    const early = await result(r.body.id);
    expect(early.status).toBe(409);
    expect(early.body.error).toBe('the job is running, not done');

    const del = await call<JobStatus>(h.port, 'DELETE', `/jobs/${r.body.id}`, { headers: { Origin: APP } });
    expect(del.status).toBe(202);
    expect(del.headers['access-control-allow-origin']).toBe(APP);
    expect((await call<HealthInfo>(h.port, 'GET', '/health')).body.busy).toBe(false);
    const t = Date.now();
    const s = await until(r.body.id, finished);
    expect(s.state).toBe('cancelled');
    expect(s.done).toBeLessThan(3);
    expect(Date.now() - t).toBeLessThan(1500);

    const next = await post(pdf(1, { delay: 0 }));
    expect(next.status).toBe(202);
    expect((await until(next.body.id, finished)).state).toBe('done');
    expect((await call(h.port, 'DELETE', `/jobs/${next.body.id}`)).status).toBe(202);
    expect((await call(h.port, 'GET', `/jobs/${next.body.id}`)).status).toBe(404);
  });

  it('drops a file waiting behind a cancelled one at once', async () => {
    const r = await post(pdf(1, { delay: 1 }));
    await until(r.body.id, (s) => s.stage === 'detect');
    await call(h.port, 'DELETE', `/jobs/${r.body.id}`, { headers: { Origin: APP } });
    const q = await post(pdf(1, { delay: 0 }));
    expect(q.status).toBe(202);
    expect((await status(q.body.id)).state).toBe('queued');
    const del = await call<JobStatus>(h.port, 'DELETE', `/jobs/${q.body.id}`, { headers: { Origin: APP } });
    expect(del.body).toMatchObject({ state: 'cancelled', page: 0, done: 0 });
    expect((await until(r.body.id, finished)).state).toBe('cancelled');
    expect((await status(q.body.id)).state).toBe('cancelled');
    expect((await result(q.body.id)).body.error).toBe('the job is cancelled, not done');
    const next = await post(pdf(1, { delay: 0 }));
    expect((await until(next.body.id, finished)).state).toBe('done');
  });

  it('answers unknown jobs and paths with 404', async () => {
    expect((await call(h.port, 'GET', '/jobs/0123456789ab')).status).toBe(404);
    expect((await call(h.port, 'GET', '/nope')).status).toBe(404);
    expect((await call(h.port, 'POST', '/nope', { headers: pdfHeaders, body: pdf(1) })).status).toBe(404);
  });
});

describe.skipIf(!python)('joining page readings (tools/omr/score.py)', () => {
  const code = 'import json, sys\nsys.path.insert(0, sys.argv[1])\nfrom score import join\nxml, w = join([tuple(p) for p in json.load(sys.stdin)])\nprint(json.dumps({"xml": xml, "warnings": w}))';
  const join = (pages: [number, string][]) => {
    const r = spawnSync(python, ['-I', '-c', code, path.dirname(helperPy)], { input: JSON.stringify(pages), encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout) as { xml: string; warnings: string[] };
  };
  const page = (...parts: string[][]) => `<score-partwise version="4.0"><part-list>${parts.map((_, k) => `<score-part id="P${k + 1}"/>`).join('')}</part-list>${
    parts.map((ms, k) => `<part id="P${k + 1}">${ms.map((m) => `<measure ${m}><note><pitch><step>C</step><octave>4</octave></pitch></note></measure>`).join('')}</part>`).join('')}</score-partwise>`;
  const numbers = (xml: string, part: string) => [...(xml.split(`<part id="${part}">`)[1] ?? '').split('</part>')[0].matchAll(/<measure number="(\d+)"/g)].map((m) => m[1]);

  it('keeps a leading pickup at 0, numbers on across pages and marks each page start with its page in the file', () => {
    const { xml, warnings } = join([[1, page(['number="0" implicit="yes"', 'number="1"', 'number="2"'])], [3, page(['number="1"', 'number="2"'])]]);
    expect(warnings).toEqual([]);
    expect(numbers(xml, 'P1')).toEqual(['0', '1', '2', '3', '4']);
    expect(xml).toMatch(/<measure number="0" implicit="yes">\s*<print new-page="yes" page-number="1" \/>/);
    expect(xml).toMatch(/<measure number="3">\s*<print new-page="yes" page-number="3" \/>/);
  });

  it('pads a part a later page lacks and leaves out parts the first page lacks', () => {
    const padded = join([[1, page(['number="1"', 'number="2"'], ['number="1"', 'number="2"'])], [2, page(['number="1"', 'number="2"', 'number="3"'])]]);
    expect(numbers(padded.xml, 'P1')).toEqual(['1', '2', '3', '4', '5']);
    expect(numbers(padded.xml, 'P2')).toEqual(['1', '2', '3', '4', '5']);
    expect(padded.xml).toMatch(/<measure number="3">\s*<print new-page="yes" page-number="2" \/>\s*<\/measure>/);
    const extra = join([[1, page(['number="1"'])], [2, page(['number="1"'], ['number="1"'])]]);
    expect(extra.warnings).toEqual(['page 2 has 2 parts and the first page 1: the extra parts were left out']);
    expect(extra.xml).not.toContain('<part id="P2">');
    const onlyExtra = join([[1, page(['number="1"', 'number="2"'])], [2, page([], ['number="1"'])], [3, page(['number="1"'])]]);
    expect(onlyExtra.warnings).toEqual(['page 2 has 2 parts and the first page 1: the extra parts were left out']);
    expect(numbers(onlyExtra.xml, 'P1')).toEqual(['1', '2', '3']);
    expect([...onlyExtra.xml.matchAll(/page-number="(\d+)"/g)].map((m) => m[1])).toEqual(['1', '3']);
  });
});

describe.skipIf(!python)('OMR helper start-up and batch mode (fake engine)', () => {
  it('serves an extra origin given with --allow-origin, and only that one', async () => {
    const h = await startHelper(['--fake', '--port', '0', '--allow-origin', 'https://example.github.io/']);
    try {
      const ok = await call(h.port, 'OPTIONS', '/jobs', { headers: { Origin: 'https://example.github.io', 'Access-Control-Request-Method': 'POST' } });
      expect(ok.status).toBe(204);
      expect(ok.headers['access-control-allow-origin']).toBe('https://example.github.io');
      expect((await call(h.port, 'GET', '/health', { headers: { Origin: 'https://other.github.io' } })).status).toBe(403);
    } finally {
      await h.stop();
    }
  });

  it('stops a job cancelled while the models load, and loads them for the next file', async () => {
    const h = await startHelper(['--fake', '--port', '0']);
    const wait = async (id: string, done: (s: JobStatus) => boolean) => {
      for (;;) {
        const s = (await call<JobStatus>(h.port, 'GET', `/jobs/${id}`)).body;
        if (done(s)) return s;
        await sleep(25);
      }
    };
    const post = (script: object) => call<JobCreated>(h.port, 'POST', '/jobs', { headers: { 'Content-Type': 'application/pdf' }, body: pdf(1, script) });
    try {
      const a = await post({ load: 5, delay: 0 });
      expect(await wait(a.body.id, (s) => s.state !== 'queued')).toMatchObject({ state: 'running', page: 0, stage: null });
      const t = Date.now();
      expect((await call<JobStatus>(h.port, 'DELETE', `/jobs/${a.body.id}`)).body).toMatchObject({ state: 'running', page: 0 });
      expect(await wait(a.body.id, (s) => s.state !== 'running')).toMatchObject({ state: 'cancelled', page: 0, done: 0 });
      expect(Date.now() - t).toBeLessThan(1000);
      const b = await post({ load: 1, delay: 0 });
      expect(await wait(b.body.id, (s) => s.state !== 'queued')).toMatchObject({ state: 'running', page: 0, stage: null });
      expect(await wait(b.body.id, (s) => s.state !== 'running')).toMatchObject({ state: 'done', done: 1 });
    } finally {
      await h.stop();
    }
  });

  it('says so and exits 0 when a helper already holds the port', async () => {
    const first = await startHelper(['--fake', '--port', '0']);
    try {
      const second = spawnSync(python, ['-I', helperPy, '--fake', '--port', String(first.port)], { encoding: 'utf8', timeout: 15000 });
      expect(second.status).toBe(0);
      expect(second.stdout).toContain(`the helper is already running on http://127.0.0.1:${first.port}`);
    } finally {
      await first.stop();
    }
  });

  it('writes each case, its check reading, page timings and a summary in --batch', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-omr-batch-'));
    try {
      fs.writeFileSync(path.join(dir, 'two.pdf'), pdf(3, { delay: 0, empty: [3] }));
      fs.writeFileSync(path.join(dir, 'one.png'), png1);
      fs.writeFileSync(path.join(dir, 'm.json'), JSON.stringify({
        cases: [
          { id: 'two', file: path.join(dir, 'two.pdf'), pages: '1-3', licence: 'ignored' },
          { id: 'one', file: path.join(dir, 'one.png'), check: false },
          { id: 'num', file: path.join(dir, 'two.pdf'), pages: 2 },
          { id: 'odd-pages', file: path.join(dir, 'two.pdf'), pages: [1, 2] },
          { id: 'gone', file: path.join(dir, 'missing.pdf') },
        ],
      }));
      const out = path.join(dir, 'out');
      const run = spawnSync(python, ['-I', helperPy, '--fake', '--batch', path.join(dir, 'm.json'), '--out', out], { encoding: 'utf8', timeout: 30000 });
      expect(run.status).toBe(1);
      expect(fs.readdirSync(out).sort()).toEqual(['gone.json', 'num.check.musicxml', 'num.json', 'num.musicxml', 'odd-pages.json', 'one.json', 'one.musicxml',
        'summary.json', 'two.check.musicxml', 'two.json', 'two.musicxml']);
      const two = JSON.parse(fs.readFileSync(path.join(out, 'two.json'), 'utf8'));
      expect(two).toMatchObject({ id: 'two', state: 'done', error: null, check: '2m', device: 'cpu', warnings: ['page 3: no music found'] });
      expect(two.pages.map((p: { page: number; skipped: boolean }) => [p.page, p.skipped])).toEqual([[1, false], [2, false], [3, true]]);
      expect(Object.keys(two.pages[0].stages).sort()).toEqual(['check', 'detect', 'read', 'render', 'write']);
      expect(JSON.parse(fs.readFileSync(path.join(out, 'one.json'), 'utf8'))).toMatchObject({ state: 'done', check: null });
      expect(JSON.parse(fs.readFileSync(path.join(out, 'num.json'), 'utf8')).pages.map((p: { page: number }) => p.page)).toEqual([2]);
      expect(JSON.parse(fs.readFileSync(path.join(out, 'odd-pages.json'), 'utf8'))).toMatchObject({ state: 'failed', error: 'pages must look like 3 or 2-5' });
      expect(JSON.parse(fs.readFileSync(path.join(out, 'gone.json'), 'utf8')).state).toBe('failed');
      const sum = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
      expect(sum).toMatchObject({ cases: 5, failed: ['odd-pages', 'gone'], pages: 5, skipped: 1, engine: { detector: '28m', check: '2m', device: 'cpu' } });
      expect(sum.warm_seconds_per_page.n).toBe(3);
      expect(fs.readFileSync(path.join(out, 'two.musicxml'), 'utf8').match(/new-page="yes"/g)).toHaveLength(2);

      const again = spawnSync(python, ['-I', helperPy, '--fake', '--batch', path.join(dir, 'm.json'), '--out', out], { encoding: 'utf8', timeout: 30000 });
      expect(again.stdout).toContain('two: kept from an earlier run');

      fs.writeFileSync(path.join(dir, 'dup.json'), JSON.stringify([{ id: 'a', file: 'a.pdf' }, { id: 'a', file: 'b.pdf' }]));
      const dup = spawnSync(python, ['-I', helperPy, '--fake', '--batch', path.join(dir, 'dup.json'), '--out', path.join(dir, 'dup')], { encoding: 'utf8', timeout: 30000 });
      expect(dup.status).toBe(1);
      expect(dup.stdout).toContain('case 2 of the manifest needs a "file" and an "id" of its own');
      expect(fs.existsSync(path.join(dir, 'dup'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
