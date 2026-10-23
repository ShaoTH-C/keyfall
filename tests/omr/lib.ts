import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

export const python = process.env.KEYFALL_OMR_PYTHON ?? '';
export const helperPy = path.join(import.meta.dirname, '../../tools/omr/helper.py');

export function pdf(pages: number, script?: object, trailer = ''): Buffer {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ')}] /Count ${pages} >>`];
  for (let i = 0; i < pages; i++) objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>');
  let out = `%PDF-1.4\n${script ? `%fake ${JSON.stringify(script)}\n` : ''}`;
  const at: number[] = [];
  objs.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export const png1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABc3UBGAAAAABJRU5ErkJggg==', 'base64');

export interface Helper {
  proc: ChildProcess;
  port: number;
  base: string;
  out: string[];
  stop: () => Promise<void>;
}

export function startHelper(args: string[], ready = /listening on http:\/\/127\.0\.0\.1:(\d+)/): Promise<Helper> {
  const proc = spawn(python, ['-I', helperPy, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const out: string[] = [];
  const stop = () => new Promise<void>((res) => {
    if (proc.exitCode !== null || proc.signalCode !== null) return res();
    proc.once('exit', () => res());
    proc.kill();
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`helper did not start: ${out.join('')}`)), 15000);
    const take = (chunk: Buffer) => {
      out.push(chunk.toString());
      const m = ready.exec(out.join(''));
      if (m) {
        clearTimeout(timer);
        const port = Number(m[1]);
        resolve({ proc, port, base: `http://127.0.0.1:${port}`, out, stop });
      }
    };
    proc.stdout.on('data', take);
    proc.stderr.on('data', take);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`helper exited with ${code}: ${out.join('')}`));
    });
  });
}

export interface Reply<T> {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: T;
}

// fetch would not let a test set Host
export function call<T = Record<string, unknown>>(port: number, method: string, url: string, opts: { headers?: Record<string, string>; body?: Uint8Array } = {}): Promise<Reply<T>> {
  return new Promise((resolve, reject) => {
    const headers = { ...opts.headers };
    if (opts.body) headers['Content-Length'] ??= String(opts.body.length);
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: (text ? JSON.parse(text) : null) as T });
      });
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
