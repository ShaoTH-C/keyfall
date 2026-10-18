// node tests/web/capture/audio-e2e.ts [outDir] [video] [port] [ffmpeg]
// node tests/web/capture/audio-e2e.ts --compare <dump.json> [video] [ffmpeg]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunStats } from '../../../src/web/worker/host.ts';

interface Dump {
  stats: RunStats | null;
  loudness: { t0: number; dt: number; db: number[] } | null;
  analysedS: number;
  problems: string[];
}

const compare = process.argv[2] === '--compare';
const outDir = compare ? '' : (process.argv[2] ?? '_scratch/marks/web-audio/dist');
const dumpPath = compare ? process.argv[3] : path.join(path.dirname(outDir), 'loudness.json');
const video = (compare ? process.argv[4] : process.argv[3]) ?? fileURLToPath(new URL('../../media/real/bili-BV1zvcXzAEqe.mp4', import.meta.url));
const port = Number(process.argv[4] ?? 4195);
const ffmpeg = process.env.KEYFALL_FFMPEG ?? (compare ? process.argv[5] : process.argv[5]);

async function runBrowser(): Promise<Dump> {
  if (!fs.existsSync(path.join(outDir, 'index.html'))) throw new Error(`no build in ${outDir}; run vite build --outDir ${outDir} first`);
  const { chromium } = await import('playwright');
  const { preview } = await import('vite');
  const server = await preview({ configFile: false, root: process.cwd(), base: './', build: { outDir }, preview: { port, strictPort: true, open: false }, logLevel: 'error' });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const dump: Dump = { stats: null, loudness: null, analysedS: 0, problems: [] };
  try {
    const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    const app = await ctx.newPage();
    app.on('pageerror', (e) => dump.problems.push(`pageerror ${e.message}`));
    app.on('console', (m) => {
      if (m.type() === 'error') dump.problems.push(`console.error ${m.text()}`);
    });
    await app.goto(`http://localhost:${port}/`);
    const t0 = Date.now();
    await app.locator('input[type=file][accept^="video"]').setInputFiles(video);
    await app.locator('.analysis').waitFor({ timeout: 15000 });
    await app.waitForSelector('.page svg, .score-col .notice.danger, .error-view, .empty-view', { timeout: 30 * 60_000 });
    dump.analysedS = (Date.now() - t0) / 1000;
    await app.waitForTimeout(1000);
    for (const w of app.workers()) {
      const got = await w
        .evaluate(() => {
          const h = (self as unknown as { keyfallHost?: { stats(): unknown; loudness(): { t0: number; dt: number; db: Float32Array } | null } }).keyfallHost;
          if (!h) return null;
          const l = h.loudness();
          return { stats: h.stats(), loudness: l ? { t0: l.t0, dt: l.dt, db: Array.from(l.db) } : null };
        })
        .catch(() => null);
      if (got) {
        dump.stats = got.stats as RunStats;
        dump.loudness = got.loudness;
        break;
      }
    }
    await ctx.close();
  } finally {
    await browser.close();
    await server.close();
  }
  return dump;
}

if (!fs.existsSync(video)) {
  console.log(`skip: ${video} not found`);
  process.exit(0);
}
let dump: Dump;
if (compare) dump = JSON.parse(fs.readFileSync(dumpPath, 'utf8')) as Dump;
else {
  dump = await runBrowser();
  fs.writeFileSync(dumpPath, JSON.stringify(dump));
  console.log(`results after ${dump.analysedS.toFixed(0)} s; ${dump.problems.length ? `problems:\n${dump.problems.join('\n')}` : 'no console errors'}; dump ${dumpPath}`);
}
const stats = dump.stats;
console.log('audio stats:', JSON.stringify(stats?.audio), `frames ${stats?.frames} pushed ${stats?.pushed} firstT ${stats?.firstT} lastT ${stats?.lastT} codec ${stats?.codec}`);
const l = dump.loudness;
if (!l) {
  console.log('no loudness');
  process.exit(1);
}
const { t0: lt0, dt, db } = l;
const finite = db.filter((v) => Number.isFinite(v)).length;
const span = (stats?.lastT ?? 0) - (stats?.firstT ?? 0);
console.log(`loudness: ${db.length} bins of ${dt} s from ${lt0.toFixed(2)} s = ${(db.length * dt).toFixed(1)} s against ${span.toFixed(1)} s of frames; ${finite} bins with a value (${((100 * finite) / db.length).toFixed(1)} %)`);

function windowDb(from: number, to: number): { db: number; n: number; of: number } {
  const j0 = Math.max(0, Math.round((from - lt0) / dt));
  const j1 = Math.min(db.length, Math.round((to - lt0) / dt));
  let p = 0;
  let n = 0;
  for (let j = j0; j < j1; j++) {
    if (!Number.isFinite(db[j])) continue;
    p += 10 ** (db[j] / 10);
    n++;
  }
  return { db: n ? 10 * Math.log10(p / n) : NaN, n, of: Math.max(0, j1 - j0) };
}

if (!compare) {
  const WIN = 10;
  const end = lt0 + db.length * dt;
  const rows: { at: number; db: number; n: number; of: number }[] = [];
  for (let s = Math.floor(lt0); s < end; s += WIN) rows.push({ at: s, ...windowDb(s, s + WIN) });
  console.log(rows.map((r) => `${String(r.at).padStart(4)} s: ${r.db.toFixed(1).padStart(6)} dB (${r.n}/${r.of})`).join('\n'));
  const heard = rows.filter((r) => r.n > 0);
  if (heard.length) {
    const intro = heard[0];
    const loudest = heard.reduce((a, r) => (r.db > a.db ? r : a));
    const quietest = heard.reduce((a, r) => (r.db < a.db ? r : a));
    console.log(`intro (${intro.at}-${intro.at + WIN} s) ${intro.db.toFixed(1)} dB; loudest window ${loudest.at}-${loudest.at + WIN} s at ${loudest.db.toFixed(1)} dB (${(loudest.db - intro.db).toFixed(1)} dB above the intro); quietest ${quietest.at}-${quietest.at + WIN} s at ${quietest.db.toFixed(1)} dB`);
  }
}

if (ffmpeg) {
  const r = spawnSync(ffmpeg, ['-nostats', '-v', 'error', '-i', video, '-vn', '-af', 'asetnsamples=n=44100:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const ref: { t: number; db: number }[] = [];
  let t = NaN;
  for (const line of (r.stdout ?? '').split(/\r?\n/)) {
    const m = /pts_time:([\d.]+)/.exec(line);
    if (m) t = Number(m[1]);
    const v = /RMS_level=(-?[\d.]+|-inf)/.exec(line);
    if (v && Number.isFinite(t)) ref.push({ t, db: v[1] === '-inf' ? -Infinity : Number(v[1]) });
  }
  if (!ref.length) console.log(`ffmpeg gave no levels (status ${r.status}): ${(r.stderr ?? '').slice(0, 400)}`);
  else {
    const diffs: number[] = [];
    const ours: number[] = [];
    const theirs: number[] = [];
    for (const x of ref) {
      const w = windowDb(x.t, x.t + 1);
      if (w.n < 45 || !Number.isFinite(x.db)) continue;
      diffs.push(w.db - x.db);
      ours.push(w.db);
      theirs.push(x.db);
    }
    diffs.sort((a, b) => a - b);
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    const mo = mean(ours);
    const mt = mean(theirs);
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (let i = 0; i < ours.length; i++) {
      sxy += (ours[i] - mo) * (theirs[i] - mt);
      sxx += (ours[i] - mo) ** 2;
      syy += (theirs[i] - mt) ** 2;
    }
    const q = (p: number) => diffs[Math.min(diffs.length - 1, Math.floor(p * diffs.length))];
    console.log(`ffmpeg astats per second: ${ref.length} s, ${diffs.length} compared; ours minus ffmpeg dB: median ${q(0.5).toFixed(2)}, p05 ${q(0.05).toFixed(2)}, p95 ${q(0.95).toFixed(2)}, min ${diffs[0].toFixed(2)}, max ${diffs[diffs.length - 1].toFixed(2)}; correlation ${(sxy / Math.sqrt(sxx * syy)).toFixed(4)}`);
  }
} else console.log('no ffmpeg given: per-second check skipped');
