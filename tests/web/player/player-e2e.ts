import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { Page } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:4181/';
const out = process.argv[3] ?? fileURLToPath(new URL('../../../_scratch/player/', import.meta.url));
fs.mkdirSync(out, { recursive: true });

const problems: string[] = [];
const report: Record<string, unknown> = {};

function watch(page: Page, label: string): void {
  page.on('pageerror', (e) => problems.push(`${label}: pageerror ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${label}: console.${m.type()} ${m.text()}`);
  });
}

const TAP = `(() => {
  const connect = AudioNode.prototype.connect;
  const REC = "class R extends AudioWorkletProcessor { process(i) { const c = i[0] && i[0][0]; if (c) this.port.postMessage({ f: currentFrame, d: c.slice(0) }); return true; } } registerProcessor('kf-rec', R);";
  const rec = { chunks: [], on: false, rate: 0 };
  window.__kfRec = rec;
  // when sources start and when gains ramp to 0 (the 20 ms fades), in context time
  const log = { starts: [], fades: [], targets: [] };
  window.__kfLog = log;
  const target = AudioParam.prototype.setTargetAtTime;
  AudioParam.prototype.setTargetAtTime = function (v, ...rest) {
    if (v !== 0) log.targets.push(v);
    return target.call(this, v, ...rest);
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when = 0, ...rest) {
    this.__kf = { t: Math.max(when, this.context.currentTime), cancelled: false };
    log.starts.push(this.__kf);
    return start.call(this, when, ...rest);
  };
  // a source stopped before its start never sounds: not an attack
  const stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.stop = function (when = 0) {
    if (this.__kf && Math.max(when, this.context.currentTime) < this.__kf.t) this.__kf.cancelled = true;
    return stop.call(this, when);
  };
  const ramp = AudioParam.prototype.linearRampToValueAtTime;
  AudioParam.prototype.linearRampToValueAtTime = function (v, t) {
    if (v === 0) log.fades.push(t);
    return ramp.call(this, v, t);
  };
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest instanceof AudioDestinationNode && !this.__tapped) {
      this.__tapped = true;
      const ctx = this.context;
      const src = this;
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      connect.call(src, an);
      window.__kfTap = an;
      window.__kfCtx = ctx;
      rec.rate = ctx.sampleRate;
      const url = URL.createObjectURL(new Blob([REC], { type: 'application/javascript' }));
      ctx.audioWorklet.addModule(url).then(() => {
        const node = new AudioWorkletNode(ctx, 'kf-rec');
        window.__kfRecNode = node;
        node.port.onmessage = (e) => { if (rec.on) rec.chunks.push(e.data); };
        connect.call(src, node);
        const mute = ctx.createGain();
        mute.gain.value = 0;
        connect.call(node, mute);
        connect.call(mute, ctx.destination);
        rec.ready = true;
      });
    }
    return connect.call(this, dest, ...rest);
  };
  window.__kfPeak = () => {
    const an = window.__kfTap;
    if (!an) return -1;
    const buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(buf);
    let p = 0;
    for (const v of buf) p = Math.max(p, Math.abs(v));
    return p;
  };
  // clicks are steps; the third difference turns a step of h into ~3h and a 2 kHz sine of amplitude a into ~0.018a
  const d3 = (y, i) => y[i] - 3 * y[i - 1] + 3 * y[i - 2] - y[i - 3];
  const d3max = (y) => {
    let m = 0;
    for (let i = 3; i < y.length; i++) m = Math.max(m, Math.abs(d3(y, i)));
    return m;
  };
  // a single 0.5 sample straight into the recorder at a known context time, to check the time alignment
  window.__kfImpulse = (delay) => {
    const ctx = window.__kfCtx;
    const node = window.__kfRecNode;
    if (!ctx || !node) return -1;
    const b = ctx.createBuffer(1, 1, ctx.sampleRate);
    b.getChannelData(0)[0] = 0.5;
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.connect(node);
    const t = Math.ceil((ctx.currentTime + delay) * ctx.sampleRate) / ctx.sampleRate;
    s.start(t);
    return t;
  };
  window.__kfAnalyze = (threshold, impulseAt) => {
    const sr = rec.rate || 48000;
    const first = rec.chunks[0].f;
    const last = rec.chunks[rec.chunks.length - 1];
    const x = new Float32Array(last.f + last.d.length - first);
    let got = 0;
    const gaps = [];
    let expect = first;
    for (const c of rec.chunks) {
      if (c.f !== expect) gaps.push({ at: Math.round((expect / sr) * 1000) / 1000, frames: c.f - expect });
      x.set(c.d, c.f - first);
      got += c.d.length;
      expect = c.f + c.d.length;
    }
    let impulse = null;
    if (impulseAt > 0) {
      let best = -1;
      let bi = -1;
      for (let i = Math.max(3, Math.round((impulseAt - 0.2) * sr) - first); i < Math.min(x.length, Math.round((impulseAt + 0.2) * sr) - first); i++) {
        const v = Math.abs(d3(x, i));
        if (v > best) { best = v; bi = i; }
      }
      // |d3| of an impulse at k peaks at k + 1 (and k + 2)
      impulse = { scheduled: impulseAt, offsetMs: Math.round((((bi - 1 + first) / sr) - impulseAt) * 1e5) / 100, d3: Math.round(best * 1000) / 1000 };
    }
    let peak = 0;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    const spikes = [];
    for (let i = 3; i < x.length; i++) {
      const v = Math.abs(d3(x, i));
      if (v > threshold) {
        spikes.push({ t: Math.round(((first + i) / sr) * 1000) / 1000, v: Math.round(v * 1e4) / 1e4 });
        i += Math.round(0.01 * sr);
      }
    }
    // controls: 440 Hz at 0.1 cut at a crest, and the same with a 20 ms linear fade
    const sine = (fade) => {
      const y = new Float32Array(sr);
      const stop = Math.round(sr / 2 + sr / 1760);
      const f = Math.round(0.02 * sr);
      for (let i = 0; i < y.length; i++) {
        const g = i < stop ? 1 : fade && i < stop + f ? 1 - (i - stop) / f : 0;
        y[i] = 0.1 * g * Math.sin((2 * Math.PI * 440 * i) / sr);
      }
      return y;
    };
    // fade windows (ramp end - 23 ms .. end + 10 ms) that no attack (start - 2 ms .. start + 60 ms) overlaps
    const idx = (t) => Math.round(t * sr) - first;
    const span = (a, b) => {
      let m = 0;
      let lv = 0;
      for (let i = Math.max(3, idx(a)); i < Math.min(x.length, idx(b)); i++) {
        m = Math.max(m, Math.abs(d3(x, i)));
        lv = Math.max(lv, Math.abs(x[i]));
      }
      return { d3: m, level: lv };
    };
    const ends = [...new Set(log.fades.map((t) => Math.round(t * 1000)))].map((ms) => ms / 1000).sort((a, b) => a - b);
    const played = log.starts.filter((s) => !s.cancelled && !(impulseAt > 0 && Math.abs(s.t - impulseAt) < 1e-6)).map((s) => s.t);
    const hit = (a, b) => played.some((s) => s - 0.002 < b && s + 0.06 > a);
    const windows = ends.filter((e) => e - 0.023 >= first / sr && e + 0.01 <= (first + x.length) / sr);
    // a repeated or missing quantum in the recording is a step of its own
    const broken = (a, b) => gaps.some((g) => g.at > a - 0.005 && g.at < b + 0.005);
    const clean = windows.filter((e) => !hit(e - 0.043, e + 0.01) && !broken(e - 0.043, e + 0.01));
    const fades = clean.map((e) => ({ end: Math.round(e * 1000) / 1000, before: span(e - 0.043, e - 0.023), fade: span(e - 0.023, e + 0.01) }));
    const attacks = played.filter((s) => s >= first / sr && s + 0.06 <= (first + x.length) / sr).map((s) => span(s - 0.002, s + 0.06).d3);
    return {
      startTime: first / sr,
      seconds: x.length / sr,
      missingFrames: x.length - got,
      gaps: gaps.slice(0, 10),
      impulse,
      rate: sr,
      peak,
      d3max: d3max(x),
      spikes,
      control: { hardStop: d3max(sine(false)), fade20ms: d3max(sine(true)) },
      fadeWindows: { all: windows.length, clean: clean.length, worstFadeD3: Math.max(0, ...fades.map((f) => f.fade.d3)), worstBeforeD3: Math.max(0, ...fades.map((f) => f.before.d3)), list: fades },
      attackD3: { count: attacks.length, max: Math.max(0, ...attacks), cancelledStarts: log.starts.filter((s) => s.cancelled).length },
    };
  };
})();`;

async function toResults(page: Page, query: string): Promise<void> {
  await page.goto(`${base}${query}`);
  await page.getByRole('button', { name: '没有视频？看一遍演示' }).click();
  await page.getByText('88 键 A0–C8').first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(2500);
  await page.getByRole('button', { name: '停止并出谱' }).first().click();
  await page.locator('.page svg').first().waitFor({ timeout: 60000 });
  await page.locator('.player').waitFor({ timeout: 15000 });
  const wf = page.getByRole('button', { name: '瀑布流' });
  if ((await wf.getAttribute('aria-pressed')) !== 'true') await wf.click();
  await page.locator('.player').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
}

const t = (page: Page) => page.locator('.player-stage').evaluate((el) => Number((el as HTMLElement).dataset.t));
const texts = async (page: Page) => ({
  time: await page.locator('.player-time').textContent(),
  bar: await page.locator('.player-bar').textContent(),
});

const ctxTime = (page: Page) => page.evaluate(() => (window as unknown as { __kfCtx?: AudioContext }).__kfCtx?.currentTime ?? -1);

async function peakOver(page: Page, ms: number): Promise<number> {
  let peak = 0;
  for (let i = 0; i < ms / 50; i++) {
    peak = Math.max(peak, await page.evaluate(() => (window as unknown as { __kfPeak: () => number }).__kfPeak()));
    await page.waitForTimeout(50);
  }
  return peak;
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' });
  await ctx.addInitScript(TAP);

  {
    const page = await ctx.newPage();
    watch(page, 'demo');
    await page.emulateMedia({ colorScheme: 'light' });
    await toResults(page, '?demo');
    report.cannedMessage = await page.locator('.player-msg').textContent().catch(() => null);
    report.cannedPlayDisabled = await page.locator('.player-play').isDisabled();
    await page.locator('.player').screenshot({ path: `${out}player-empty-light.png` });
    await page.close();
  }

  const page = await ctx.newPage();
  watch(page, 'engine');
  const ops: { op: string; t: number }[] = [];
  const mark = async (op: string) => {
    ops.push({ op, t: await ctxTime(page) });
  };
  await page.emulateMedia({ colorScheme: 'light' });
  await toResults(page, '?demo=engine');
  await page.locator('.player').screenshot({ path: `${out}player-light.png` });
  report.idle = await texts(page);

  const fetched: string[] = [];
  page.on('requestfinished', (r) => {
    if (r.url().includes('/vendor/soundfont/')) fetched.push(r.url());
  });
  await page.evaluate(() => ((window as unknown as { __kfRec: { on: boolean } }).__kfRec.on = true));
  const t0 = Date.now();
  await page.locator('.player-play').click();
  await page.locator('.player[data-sound="on"], .player[data-sound="silent"]').waitFor({ timeout: 20000 });
  report.sound = await page.locator('.player').getAttribute('data-sound');
  report.loadMs = Number(await page.locator('.player').getAttribute('data-load-ms'));
  report.loadBytes = Number(await page.locator('.player').getAttribute('data-load-bytes'));
  report.loadFiles = Number(await page.locator('.player').getAttribute('data-load-files'));
  report.clickToSoundMs = Date.now() - t0;
  report.ctxState = await page.evaluate(() => (window as unknown as { __kfCtx?: AudioContext }).__kfCtx?.state ?? 'none');
  const impulseAt = await page.evaluate(() => (window as unknown as { __kfImpulse: (d: number) => number }).__kfImpulse(0.3));
  report.latency = await page.evaluate(() => {
    const c = (window as unknown as { __kfCtx: AudioContext }).__kfCtx;
    return { base: c.baseLatency, output: c.outputLatency, sampleRate: c.sampleRate };
  });
  await mark('play');
  const c0 = await page.evaluate(() => [(window as unknown as { __kfCtx: AudioContext }).__kfCtx.currentTime, performance.now()]);
  await page.waitForTimeout(2000);
  const c1 = await page.evaluate(() => [(window as unknown as { __kfCtx: AudioContext }).__kfCtx.currentTime, performance.now()]);
  report.audioClockRate = Math.round(((c1[0] - c0[0]) / ((c1[1] - c0[1]) / 1000)) * 1000) / 1000;
  const a = await t(page);
  report.peakFirst2s = await peakOver(page, 2000);
  const b = await t(page);
  report.advance2s = Math.round((b - a) * 1000) / 1000;
  report.voicesPlaying = Number(await page.locator('.player-stage').getAttribute('data-voices'));
  report.playing = await texts(page);
  report.playLabel = await page.locator('.player-play').textContent();
  await page.locator('.player').screenshot({ path: `${out}player-playing-light.png` });

  const seek = page.locator('.player-seek');
  const box = await seek.boundingBox();
  if (!box) throw new Error('no seek bar');
  const duration = await seek.evaluate((el) => Number((el as HTMLInputElement).max));
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
  await mark('seek-click');
  await page.waitForTimeout(150);
  const afterClick = await t(page);
  report.seekClick = { duration: Math.round(duration * 100) / 100, at: afterClick, fraction: Math.round((afterClick / duration) * 1000) / 1000 };
  report.stillPlayingAfterSeek = (await page.locator('.player-play').textContent())?.includes('暂停');
  report.peakAfterSeek = await peakOver(page, 1000);

  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
  await page.mouse.down();
  await mark('drag-down');
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height / 2, { steps: 5 });
  const mid = await t(page);
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await mark('drag-up');
  await page.waitForTimeout(200);
  report.drag = { mid: Math.round((mid / duration) * 1000) / 1000, end: Math.round(((await t(page)) / duration) * 1000) / 1000 };

  await page.locator('.player-speed select').first().selectOption('0.5');
  await mark('speed-0.5');
  const s0 = await t(page);
  await page.waitForTimeout(2000);
  const s1 = await t(page);
  report.advance2sAtHalf = Math.round((s1 - s0) * 1000) / 1000;
  report.peakAtHalf = await peakOver(page, 600);
  await page.locator('.player-speed select').first().selectOption('1.5');
  await mark('speed-1.5');
  await page.waitForTimeout(150);
  report.frames = await page.evaluate(
    () =>
      new Promise((done) => {
        const gaps: number[] = [];
        let long = 0;
        const po = new PerformanceObserver((l) => (long += l.getEntries().length));
        try {
          po.observe({ type: 'longtask', buffered: false });
        } catch {
          long = -1;
        }
        const pos = () => Number((document.querySelector('.player-stage') as HTMLElement).dataset.t);
        const ac = (window as unknown as { __kfCtx: AudioContext }).__kfCtx;
        let last = performance.now();
        const begin = { at: last, t: pos(), ctx: ac.currentTime, lat: ac.outputLatency };
        const end = last + 2000;
        const step = (now: number) => {
          gaps.push(now - last);
          last = now;
          if (now < end) requestAnimationFrame(step);
          else {
            po.disconnect();
            gaps.sort((x, y) => x - y);
            const q = (f: number) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(f * gaps.length))] * 10) / 10;
            const rate = (pos() - begin.t) / ((now - begin.at) / 1000);
            const heard = ac.currentTime - ac.outputLatency - (begin.ctx - begin.lat);
            done({
              frames: gaps.length,
              median: q(0.5),
              p95: q(0.95),
              max: q(1),
              longTasks: long,
              rateAt1_5: Math.round(rate * 1000) / 1000,
              rateVsHeardClock: Math.round(((pos() - begin.t) / heard) * 1000) / 1000,
              outputLatency: [begin.lat, ac.outputLatency],
            });
          }
        };
        requestAnimationFrame(step);
      }),
  );
  await page.locator('.player-speed select').first().selectOption('1');
  await mark('speed-1');

  await page.locator('.player-stage').focus();
  const k0 = await t(page);
  await page.keyboard.press('ArrowRight');
  await mark('arrow-right');
  await page.waitForTimeout(100);
  report.arrowRight = Math.round(((await t(page)) - k0) * 100) / 100;
  await page.keyboard.press('Space');
  await mark('space-pause');
  await page.waitForTimeout(300);
  report.afterSpace = (await page.locator('.player-play').textContent())?.trim();
  const p0 = await t(page);
  await page.waitForTimeout(800);
  report.pausedDrift = Math.round(((await t(page)) - p0) * 1000) / 1000;
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await page.waitForTimeout(200);
  report.heldSpace = (await page.locator('.player-play').textContent())?.trim();
  await page.keyboard.press('Space');
  await page.waitForTimeout(200);

  await page.locator('.player-jump input').fill('10');
  await page.locator('.player-jump button').click();
  await page.waitForTimeout(200);
  report.jump10 = await texts(page);

  await page.getByRole('button', { name: '回到开头' }).click();
  await page.waitForTimeout(200);
  report.afterStop = await texts(page);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(300);
  await page.locator('.player-jump input').fill('5');
  await page.locator('.player-jump button').click();
  await page.locator('.player-play').click();
  await mark('play-bar-5');
  await page.waitForTimeout(1200);
  await page.locator('.player').screenshot({ path: `${out}player-dark.png` });

  const x0 = await t(page);
  const bar0 = await page.locator('.player-bar').textContent();
  await page.getByRole('tab', { name: '修正' }).click();
  const doubled = page.getByRole('button', { name: '×2' });
  if (await doubled.isVisible().catch(() => false)) {
    const xt = Date.now();
    await doubled.click();
    await mark('score-x2');
    await page.waitForFunction(() => !document.querySelector('.pages.busy'), undefined, { timeout: 30000 });
    await page.waitForTimeout(500);
    const x1 = await t(page);
    report.scoreChange = {
      before: x0,
      after: x1,
      wallSeconds: (Date.now() - xt) / 1000,
      playing: (await page.locator('.player-play').textContent())?.includes('暂停'),
      barBefore: bar0,
      barAfter: await page.locator('.player-bar').textContent(),
    };
    await page.locator('.player-play').click();
    await mark('pause');
    await page.getByRole('button', { name: '÷2' }).click();
    await mark('score-half');
    report.playDisabledWhileBusy = await page.locator('.player-play').isDisabled();
    await page.waitForFunction(() => !document.querySelector('.pages.busy'), undefined, { timeout: 30000 });
    await page.waitForTimeout(300);
    report.playEnabledAfter = !(await page.locator('.player-play').isDisabled());
  } else {
    report.scoreChange = 'no ×2 button';
    await page.locator('.player-play').click();
    await mark('pause');
  }
  await page.waitForTimeout(300);
  const audio = (await page.evaluate(
    ([th, at]) => (window as unknown as { __kfAnalyze: (th: number, at: number) => unknown }).__kfAnalyze(th, at),
    [0.02, impulseAt] as const,
  )) as {
    spikes: { t: number; v: number }[];
  } & Record<string, unknown>;
  const near = (t: number) => ops.reduce((best, o) => (Math.abs(o.t - t) < Math.abs(best.t - t) ? o : best), ops[0]);
  const gaps = (audio as unknown as { gaps: { at: number }[] }).gaps;
  const impulse = (audio as unknown as { impulse: { scheduled: number } | null }).impulse;
  const kinds = audio.spikes.map((sp) => {
    const kind = impulse && Math.abs(sp.t - impulse.scheduled) < 0.003 ? 'impulse' : gaps.some((g) => Math.abs(g.at - sp.t) < 0.006) ? 'recorder' : 'audio';
    return { ...sp, kind, op: near(sp.t).op, dt: Math.round((sp.t - near(sp.t).t) * 1000) / 1000 };
  });
  report.audio = {
    ...audio,
    spikes: kinds,
    audioSpikesNearOps: kinds.filter((k) => k.kind === 'audio' && Math.abs(k.dt) < 0.05).length,
    audioSpikes: kinds.filter((k) => k.kind === 'audio').length,
  };
  report.ops = ops.map((o) => `${o.op}@${o.t.toFixed(3)}`);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(300);
  await page.locator('.player').screenshot({ path: `${out}player-paused-light.png` });
  await page.screenshot({ path: `${out}results-page-light.png`, fullPage: true });

  report.soundfontRequests = fetched.length;
  report.soundfontUnique = new Set(fetched).size;
  await page.close();

  {
    const sp = await ctx.newPage();
    watch(sp, 'simplified');
    await sp.emulateMedia({ colorScheme: 'light' });
    await toResults(sp, '?demo=engine');
    const stage = sp.locator('.player-stage');
    const before = Number(await stage.getAttribute('data-notes'));
    await sp.getByRole('tab', { name: '简化' }).click();
    await sp.getByRole('radiogroup', { name: '目标难度' }).getByRole('radio', { name: '入门' }).click();
    const versions = sp.getByRole('radiogroup', { name: '播放哪一版' });
    await versions.waitFor({ timeout: 30000 });
    await sp.waitForFunction(() => !document.querySelector('.pages.busy'), undefined, { timeout: 30000 });
    await sp.waitForTimeout(300);
    const simple = { notes: Number(await stage.getAttribute('data-notes')), ghosts: Number(await stage.getAttribute('data-ghosts')) };
    const legend = await sp.locator('.player-legend').textContent();
    await sp.locator('.player').scrollIntoViewIfNeeded();
    await sp.locator('.player-jump input').fill('3');
    await sp.locator('.player-jump button').click();
    await sp.waitForTimeout(200);
    await sp.locator('.player').screenshot({ path: `${out}player-simplified-light.png` });
    await versions.getByRole('radio', { name: '原版' }).click();
    await sp.waitForTimeout(200);
    const orig = { notes: Number(await stage.getAttribute('data-notes')), ghosts: Number(await stage.getAttribute('data-ghosts')) };
    const o0 = await t(sp);
    await sp.locator('.player-play').click();
    await sp.locator('.player[data-sound="on"], .player[data-sound="silent"]').waitFor({ timeout: 20000 });
    await sp.waitForTimeout(1000);
    const o1 = await t(sp);
    await sp.locator('.player').screenshot({ path: `${out}player-original-light.png` });
    await versions.getByRole('radio', { name: '简化版' }).click();
    await sp.waitForTimeout(300);
    const o2 = await t(sp);
    const stillPlaying = (await sp.locator('.player-play').textContent())?.includes('暂停');
    await sp.locator('.player-play').click();
    report.simplified = { unsimplifiedNotes: before, simple, orig, legend, originalAdvanced: Math.round((o1 - o0) * 100) / 100, positionKeptOnSwitch: o2 >= o1, stillPlaying };
    await sp.close();
  }

  {
    const fp = await ctx.newPage();
    // pageerror only, the 404s log console errors
    fp.on('pageerror', (e) => problems.push(`samples-fail: pageerror ${e.message}`));
    await fp.emulateMedia({ colorScheme: 'light' });
    await fp.route('**/vendor/soundfont/**', (r) => r.fulfill({ status: 404, body: '' }));
    await toResults(fp, '?demo=engine');
    await fp.locator('.player-play').click();
    await fp.locator('.player[data-sound="silent"]').waitFor({ timeout: 20000 });
    const message = (await fp.locator('.player-sound.warn').textContent())?.trim();
    await fp.locator('.player-play').click();
    await fp.unroute('**/vendor/soundfont/**');
    await fp.route('**/vendor/soundfont/**', async (r) => {
      await new Promise((d) => setTimeout(d, 800));
      await r.continue();
    });
    await fp.locator('.player-play').click();
    await fp.locator('.player[data-sound="loading"]').waitFor({ timeout: 5000 });
    await fp.locator('.volume-pop input').evaluate((el) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(el, '0.2');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await fp.locator('.player[data-sound="on"]').waitFor({ timeout: 20000 });
    const targets = await fp.evaluate(() => (window as unknown as { __kfLog: { targets: number[] } }).__kfLog.targets);
    report.samplesFail = {
      message,
      retried: (await fp.locator('.player').getAttribute('data-sound')) === 'on',
      volumeKept: targets.some((v) => Math.abs(v - 3 * 0.2 * 0.2) < 1e-6),
    };
    await fp.locator('.player-play').click();
    await fp.close();
  }

  const narrow = await ctx.newPage();
  watch(narrow, 'narrow');
  await narrow.setViewportSize({ width: 820, height: 900 });
  await narrow.emulateMedia({ colorScheme: 'dark' });
  await toResults(narrow, '?demo=engine');
  await narrow.locator('.player').screenshot({ path: `${out}player-narrow-dark.png` });
  await narrow.close();
  await ctx.close();
} finally {
  await browser.close();
}
console.log(JSON.stringify(report, null, 2));
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no console errors');
