// needs npm run vendor first, media must be inside the repo
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { build } from 'vite';
import type { Command, Reply } from './worker.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '4197' },
    media: { type: 'string' },
    force: { type: 'string' },
    out: { type: 'string' },
    parity: { type: 'string' },
    segment: { type: 'string', default: '20' },
    overlap: { type: 'boolean' },
  },
});
const page = 'tests/core/audio/browser/index.html';
const dist = mkdtempSync(join(tmpdir(), 'keyfall-transkun-'));
await build({ root, configFile: resolve(root, 'vite.config.ts'), publicDir: false, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true, rolldownOptions: { input: resolve(root, page) } } });

const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.mp4': 'video/mp4' };
const under = (dir: string, path: string) => {
  const f = resolve(dir, path);
  const r = relative(dir, f);
  return r.startsWith('..') || isAbsolute(r) ? null : f;
};
const server = http.createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).slice(1);
  const file = [dist, join(root, 'public'), root].map((d) => under(d, path)).find((f) => f && existsSync(f) && statSync(f).isFile());
  const head = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
  if (!file) {
    res.writeHead(404, head).end();
    return;
  }
  res.writeHead(200, { ...head, 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Content-Length': statSync(file).size });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).pipe(res);
});
await new Promise<void>((r) => server.listen(Number(values.port), '127.0.0.1', r));

const repoPath = (file: string) => relative(root, resolve(file)).replaceAll('\\', '/');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
const problems: string[] = [];
try {
  const tab = await browser.newPage();
  tab.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
    else console.log(`  ${m.text()}`);
  });
  tab.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await tab.goto(`http://127.0.0.1:${values.port}/${page}`);
  await tab.waitForFunction(() => 'harness' in globalThis);
  const call = (cmd: Command) => tab.evaluate((c) => (globalThis as unknown as { harness: (c: Command) => Promise<Reply> }).harness(c), cmd);
  const pageIsolated = await tab.evaluate(() => (globalThis as unknown as { pageIsolated: boolean }).pageIsolated);
  console.log(JSON.stringify({ step: 'probe', pageIsolated, ...(await call({ type: 'probe' })) }));
  for (const file of values.media?.split(',') ?? []) {
    const r = await call({ type: 'transcribe', media: '/' + repoPath(file), force: values.force as 'webgpu' | 'wasm' | undefined });
    const { notes, pedal, soft, ...rest } = r as Reply & { notes?: unknown[]; pedal?: unknown[]; soft?: unknown[] };
    console.log(JSON.stringify({ step: 'transcribe', file: basename(file), ...rest, notes: notes?.length, pedal: pedal?.length, soft: soft?.length }));
    if (values.out && notes) {
      mkdirSync(values.out, { recursive: true });
      writeFileSync(resolve(values.out, basename(file).replace(/\.[^.]+$/, '.tk.json')), JSON.stringify({ media: repoPath(file), ...rest, notes, pedal, soft }));
    }
  }
  if (values.parity) console.log(JSON.stringify({ step: 'parity', file: basename(values.parity), ...(await call({ type: 'parity', media: '/' + repoPath(values.parity), segment: Number(values.segment) })) }));
  if (values.overlap) console.log(JSON.stringify({ step: 'overlap', ...(await call({ type: 'overlap' })) }));
} finally {
  await browser.close();
  server.close();
  rmSync(dist, { recursive: true, force: true });
}
console.log(JSON.stringify({ step: 'console', problems }));
