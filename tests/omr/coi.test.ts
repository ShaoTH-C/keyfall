import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pdf, python, startHelper, type Helper } from './lib.ts';

const page = (helper: string) => `<!doctype html><meta charset="utf-8"><title>coi</title><script type="module">
const out = { isolated: crossOriginIsolated, stages: [] };
try {
  out.health = await (await fetch('${helper}/health')).json();
  const file = await (await fetch('/two.pdf')).blob();
  const job = await (await fetch('${helper}/jobs?check=1', { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file })).json();
  for (;;) {
    const s = await (await fetch('${helper}/jobs/' + job.id)).json();
    out.stages.push(s.page + ':' + s.state);
    if (s.state !== 'queued' && s.state !== 'running') { out.state = s.state; break; }
    await new Promise((r) => setTimeout(r, 50));
  }
  const res = await (await fetch('${helper}/jobs/' + job.id + '/result')).json();
  out.marks = (res.musicxml.match(/new-page="yes"/g) || []).length;
  out.check = typeof res.check === 'string';
} catch (e) { out.error = String(e); }
window.done = out;
</script>`;

interface Done {
  isolated: boolean;
  health?: { api: number };
  state?: string;
  stages: string[];
  marks?: number;
  check?: boolean;
  error?: string;
}

describe.skipIf(!python)('the helper from a cross-origin isolated page (headless Chrome)', () => {
  let h: Helper;
  let server: http.Server;
  let browser: Browser;
  const coep = { value: 'require-corp' };

  beforeAll(async () => {
    h = await startHelper(['--fake', '--port', '0']);
    server = http.createServer((req, res) => {
      const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': coep.value };
      if (req.url === '/two.pdf') {
        res.writeHead(200, { ...headers, 'Content-Type': 'application/pdf' }).end(pdf(2, { delay: 0.05 }));
      } else {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(page(h.base));
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  }, 60000);

  afterAll(async () => {
    server?.closeAllConnections();
    await Promise.all([browser?.close(), h?.stop(), new Promise((r) => server?.close(r))]);
  }, 30000);

  for (const policy of ['require-corp', 'credentialless']) {
    it(`fetches /health and runs a job under COEP ${policy}`, async () => {
      coep.value = policy;
      const tab = await browser.newPage();
      const errors: string[] = [];
      tab.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      await tab.goto(`http://localhost:${(server.address() as AddressInfo).port}/`);
      const handle = await tab.waitForFunction(() => (window as unknown as { done?: unknown }).done, null, { polling: 100, timeout: 20000 });
      const done = (await handle.jsonValue()) as Done;
      await tab.close();
      expect(done.error).toBeUndefined();
      expect(done.isolated).toBe(true);
      expect(done.health?.api).toBe(1);
      expect(done.state).toBe('done');
      expect(done.stages).toContain('2:running');
      expect(done.marks).toBe(2);
      expect(done.check).toBe(true);
      expect(errors).toEqual([]);
    }, 30000);
  }
});
