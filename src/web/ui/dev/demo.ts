import frameUrl from '../../../../tests/fixtures/bilibili-frame-01.png';
import type { Calibration, ColorCluster, DetectedNote, Hand, NoteInput, RhythmResult, ScoreDraft, ScoreResult, VisionResult } from '../../../core/contracts.ts';
import { prepareScore, renderDraft } from '../../../core/notation/index.ts';
import { detectKeyboard } from '../../../core/vision/keyboard.ts';
import type { FromAnalysis, ToAnalysis } from '../../protocol.ts';
import type { AnalysisPort, Emit } from '../session.ts';
import type { Preview } from '../state.ts';
import midiUrl from './demo.mid?url';
import pieceJson from './demo-piece.json?raw';
import demoXml from './demo.musicxml?raw';

interface Piece {
  score: { tempo: number; time: string; fifths: number; mode: 'major' | 'minor'; pickupQuarters: number; measures: number };
  notes: [number, number, number, Hand, number][];
}

const LABEL = '【钢琴】演示曲（F♯ 大调）_哔哩哔哩_bilibili';
const TICK_MS = 100;
const LEAD_S = 1;
const LEARN_S = 2;
const FPS = 59.94;
const SPEED = 412;
const CLUSTERS: ColorCluster[] = [
  { id: 0, lab: [0.86, 0.01, 0.16], rgb: [245, 200, 66], count: 0, meanPitch: 48, hand: 'L' },
  { id: 1, lab: [0.66, -0.04, -0.16], rgb: [70, 150, 245], count: 0, meanPitch: 70, hand: 'R' },
];

async function loadFrame(): Promise<{ full: ImageData; preview: Preview }> {
  const bmp = await createImageBitmap(await (await fetch(frameUrl)).blob());
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.drawImage(bmp, 0, 0);
  const full = ctx.getImageData(0, 0, bmp.width, bmp.height);
  const w = 640;
  const h = Math.round((bmp.height * w) / bmp.width);
  const p = new OffscreenCanvas(w, h);
  const pctx = p.getContext('2d');
  if (!pctx) throw new Error('2D canvas unavailable');
  pctx.imageSmoothingQuality = 'high';
  pctx.drawImage(bmp, 0, 0, w, h);
  return { full, preview: { width: w, height: h, data: pctx.getImageData(0, 0, w, h).data } };
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c] as string);
}

export function createDemoPort(emit: Emit): AnalysisPort {
  const piece = JSON.parse(pieceJson) as Piece;
  const useEngine = new URLSearchParams(location.search).get('demo') === 'engine';
  const lastOffset = Math.max(...piece.notes.map((n) => n[2]));
  let cal: Calibration | null = null;
  let preview: Preview | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let videoTime = 0;
  let ticks = 0;
  let finished = false;
  let closed = false;
  let vision: VisionResult | null = null;
  let imported: { notes: NoteInput[]; rhythm?: RhythmResult } | null = null;
  let draft: { key: string; draft: ScoreDraft } | null = null;
  let keyIndex = new Map<number, number>();
  let midi: Promise<Uint8Array> | null = null;
  const warnings: string[] = [];
  const later = (ms: number, fn: () => void) => setTimeout(() => !closed && fn(), ms);
  const post = (m: FromAnalysis) => !closed && emit(m);

  const detected = (): DetectedNote[] =>
    piece.notes.map(([pitch, onset, offset, hand]) => ({
      pitch,
      onset: onset + LEAD_S,
      offset: offset + LEAD_S,
      onsetSigma: 0.004,
      offsetSigma: 0.008,
      hand,
      handConfidence: 0.98,
      cluster: hand === 'L' ? 0 : 1,
      confidence: 0.97,
      velocity: null,
      evidence: { bar: true, keys: true, audio: false },
      flags: [],
    }));

  const useCalibration = (c: Calibration) => {
    cal = c;
    keyIndex = new Map(c.keys.map((k, i) => [k.midi, i]));
  };

  const litAt = (t: number, c: Calibration): Uint8Array => {
    const lit = new Uint8Array(c.keys.length);
    for (const [pitch, onset, offset] of piece.notes) {
      if (onset > t) break;
      if (t >= offset) continue;
      const i = keyIndex.get(pitch);
      if (i !== undefined) lit[i] = 1;
    }
    return lit;
  };

  const tick = () => {
    if (!cal) return;
    ticks++;
    videoTime += TICK_MS / 1000;
    if (videoTime >= LEARN_S && videoTime - TICK_MS / 1000 < LEARN_S) post({ type: 'phase', phase: 'tracking' });
    const playing = videoTime - LEAD_S;
    post({
      type: 'live',
      state: {
        phase: videoTime < LEARN_S ? 'learning' : 'tracking',
        t: videoTime + 0.6,
        videoTime,
        lit: litAt(playing, cal),
        frames: Math.round(ticks * FPS * (TICK_MS / 1000)),
        fps: FPS + Math.sin(ticks) * 0.04,
        speed: videoTime < LEARN_S ? 0 : SPEED,
        calibration: cal,
        recalibrated: false,
        warnings: [...warnings],
      },
    });
    if (playing > lastOffset + 1) {
      post({ type: 'phase', phase: 'ended' });
      finish();
    }
  };

  const finish = () => {
    if (finished || !cal) return;
    finished = true;
    if (timer) clearInterval(timer);
    post({ type: 'phase', phase: 'analyzing' });
    const notes = detected();
    const seconds = Math.max(videoTime, lastOffset + LEAD_S);
    vision = {
      notes,
      clusters: CLUSTERS.map((c) => ({ ...c, count: notes.filter((n) => n.cluster === c.id).length })),
      colorScheme: 'hands',
      speed: SPEED,
      speedVaries: false,
      direction: 1,
      timeline: { frames: Math.round(seconds * FPS), uniqueFrames: Math.round(seconds * FPS), seconds, pausedSeconds: 0, seeks: 0, awaySeconds: 0, medianFps: FPS },
      calibration: cal,
      warnings: [...warnings],
    };
    later(500, () => {
      post({ type: 'vision', result: vision as VisionResult });
      post({ type: 'phase', phase: 'done' });
    });
  };

  const canned = async (title: string, note: string): Promise<ScoreResult> => {
    midi ??= fetch(midiUrl).then(async (r) => new Uint8Array(await r.arrayBuffer()));
    const bytes = await midi;
    const s = piece.score;
    const [beats, beatType] = s.time.split('/').map(Number) as [number, number];
    const t = escapeXml(title);
    return {
      model: {
        title,
        timeSignature: [beats, beatType],
        pickupTicks: 0,
        measures: s.measures,
        tempos: [{ tick: 0, bpm: s.tempo }],
        keys: [{ tick: 0, fifths: s.fifths, mode: s.mode }],
        notes: [],
        clefs: [],
        ottavas: [],
      },
      musicxml: demoXml.replace(/<movement-title>[^<]*<\/movement-title>/, `<movement-title>${t}</movement-title>`).replace(/<work-title>[^<]*<\/work-title>/, `<work-title>${t}</work-title>`),
      midi: bytes,
      midiRaw: bytes,
      summary: {
        tempo: s.tempo,
        timeSignature: [beats, beatType],
        keyFifths: s.fifths,
        mode: s.mode,
        pickupQuarters: s.pickupQuarters,
        measures: s.measures,
        notes: piece.notes.length,
        regime: 'quantised',
        quantizeErrorMs: 0,
      },
      alternatives: [
        { tempoScale: 1, timeSignature: [4, 4], score: 0.91 },
        { tempoScale: 2, timeSignature: [4, 4], score: 0.47 },
        { tempoScale: 1, timeSignature: [2, 4], score: 0.38 },
      ],
      warnings: [note],
    };
  };

  const engine = (msg: Extract<ToAnalysis, { type: 'score' }>, notes: NoteInput[], rhythm?: RhythmResult): ScoreResult => {
    const shift = msg.pitchShift ?? 0;
    const key = JSON.stringify([msg.options, shift]);
    if (draft?.key !== key) {
      const shifted = shift ? notes.map((n) => ({ ...n, pitch: n.pitch + shift })) : notes;
      const grid = rhythm && shift ? { ...rhythm, notes: rhythm.notes.map((n) => ({ ...n, pitch: n.pitch + shift })) } : rhythm;
      draft = { key, draft: prepareScore({ notes: shifted, rhythm: grid }, msg.options) };
    }
    return renderDraft(draft.draft, msg.arrange);
  };

  const score = async (msg: Extract<ToAnalysis, { type: 'score' }>) => {
    if (!vision && !imported) return post({ type: 'error', message: 'score: no vision result yet' });
    post({ type: 'phase', phase: 'scoring' });
    let result: ScoreResult;
    if (imported) {
      try {
        result = engine(msg, imported.notes, imported.rhythm);
      } catch (e) {
        return post({ type: 'error', message: `score: ${e instanceof Error ? e.message : String(e)}` });
      }
    } else if (useEngine && vision) {
      try {
        result = engine(msg, vision.notes);
      } catch (e) {
        result = await canned(msg.options.title, `演示：记谱引擎出错（${e instanceof Error ? e.message : String(e)}），下面是预置乐谱。`);
      }
    } else {
      result = await canned(msg.options.title, '演示：乐谱是预置的，修正不会改变谱面。网址改成 ?demo=engine 可以用真实的记谱引擎。');
    }
    later(150, () => {
      post({ type: 'score', result });
      post({ type: 'phase', phase: 'done' });
    });
  };

  post({ type: 'source', info: { kind: 'capture', label: LABEL, surface: 'browser' } });
  post({ type: 'phase', phase: 'calibrating' });
  loadFrame().then(
    ({ full, preview: p }) => {
      const r = detectKeyboard([{ width: full.width, height: full.height, data: full.data }]);
      if (!r.ok) return post({ type: 'error', message: `演示截图里没找到键盘：${r.reason}` });
      later(600, () => {
        useCalibration(r.calibration);
        preview = p;
        post({ type: 'calibration', calibration: r.calibration, preview: { ...p, data: p.data.slice() } });
        post({ type: 'phase', phase: 'learning' });
        timer = setInterval(tick, TICK_MS);
      });
    },
    (e: unknown) => post({ type: 'error', message: '演示截图加载失败', detail: String(e) }),
  );

  return {
    send(msg) {
      if (msg.type === 'stop') finish();
      else if (msg.type === 'score') void score(msg);
      else if (msg.type === 'start-notes') {
        if (timer) clearInterval(timer);
        finished = true;
        vision = null;
        draft = null;
        imported = { notes: msg.notes, rhythm: msg.rhythm };
        post({ type: 'source', info: msg.info });
        post({ type: 'notes', notes: msg.notes, hints: msg.hints });
        post({ type: 'phase', phase: 'done' });
      }
      else if (msg.type === 'set-calibration') {
        useCalibration(msg.calibration);
        warnings.push('演示：键盘标定已替换');
        post({ type: 'calibration', calibration: msg.calibration, preview: preview ? { ...preview, data: preview.data.slice() } : null });
      } else if (msg.type === 'cancel') {
        if (timer) clearInterval(timer);
      }
    },
    close() {
      closed = true;
      if (timer) clearInterval(timer);
    },
  };
}
