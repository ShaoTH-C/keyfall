import type { AnalysisSession, LiveState, VisionConfig } from '../../src/core/contracts.ts';
import type { FrameView } from '../../src/core/frame.ts';
import { buildScore } from '../../src/core/notation/index.ts';
import { createSession } from '../../src/core/vision/session.ts';
import { openVideoFile } from '../../src/web/decode/file.ts';
import type { FromAnalysis, ToAnalysis } from '../../src/web/protocol.ts';
import { createAnalysisHost } from '../../src/web/worker/host.ts';
import type { SessionPlan, WorkerReport } from './api.ts';

let plan: SessionPlan = { ignoreFirst: 0 };

function black(view: FrameView): boolean {
  const p = view.planes[0];
  const rgb = view.format !== 'I420' && view.format !== 'NV12';
  for (let j = 0; j < 8; j++) {
    for (let i = 0; i < 8; i++) {
      const x = Math.floor(((i + 0.5) * view.width) / 8);
      const y = Math.floor(((j + 0.5) * view.height) / 8);
      const v = rgb ? p.data[p.offset + y * p.stride + x * 4 + 1] : p.data[p.offset + y * p.stride + x];
      if (v > (rgb ? 4 : 20)) return false;
    }
  }
  return true;
}

function session(config: Partial<VisionConfig>): AnalysisSession {
  const s = createSession(config);
  if (!plan.ignoreFirst && !plan.skipBlackStart) return s;
  const skip = plan.ignoreFirst;
  let t0 = NaN;
  let started = !plan.skipBlackStart;
  let blacks = 0;
  return {
    config: s.config,
    wants(t) {
      if (Number.isNaN(t0)) t0 = t;
      return t - t0 >= skip && s.wants(t);
    },
    wantedRect: (w, h) => s.wantedRect(w, h),
    push(view, t): LiveState {
      if (!started && black(view)) {
        blacks++;
        if (plan.skipBlackStart !== 'log') {
          return { phase: 'calibrating', t, videoTime: 0, lit: new Uint8Array(0), frames: 0, fps: 0, speed: 0, calibration: null, recalibrated: false, warnings: [] };
        }
      } else {
        started = true;
      }
      return s.push(view, t);
    },
    calibration: () => s.calibration(),
    memoryBytes: () => s.memoryBytes(),
    finish(opts) {
      const r = s.finish(opts);
      return blacks ? { ...r, warnings: [...r.warnings, `${blacks} black frames at the start${plan.skipBlackStart === 'log' ? '' : ', skipped'}`] } : r;
    },
  };
}

const host = createAnalysisHost({
  post(msg: FromAnalysis, transfer: Transferable[] = []) {
    self.postMessage(msg, { transfer });
    if (msg.type === 'vision' || msg.type === 'error') {
      const report: WorkerReport = { type: 'worker-report', log: null, host: host.stats() };
      self.postMessage(report);
    }
  },
  createSession: session,
  buildScore,
  openFile: (file) => openVideoFile(file),
});

self.addEventListener('message', (e: MessageEvent<ToAnalysis | { type: 'session-plan'; plan: SessionPlan }>) => {
  const msg = e.data;
  if (msg.type === 'session-plan') {
    plan = msg.plan;
    return;
  }
  void host.handle(msg);
});
