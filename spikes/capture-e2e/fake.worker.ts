import type { Rect } from '../../src/core/frame.ts';
import { openVideoFile } from '../../src/web/decode/file.ts';
import type { FromAnalysis, ToAnalysis } from '../../src/web/protocol.ts';
import { createAnalysisHost } from '../../src/web/worker/host.ts';
import { createFakeSession, emptyLog } from '../../tests/web/capture/fake-session.ts';
import type { FakeSessionOptions } from '../../tests/web/capture/fake-session.ts';
import type { Box, FakePlan, WorkerReport } from './api.ts';

let plan: FakePlan = { calibrateAt: 0, band: null, skipEvery: 0, probes: [], probeEvery: 0 };
let log = emptyLog();

// +1 px for an odd origin
function bandRect(b: Box, w: number, h: number): Rect {
  return { x: Math.floor(b.x * w) + 1, y: Math.floor(b.y * h) + 1, w: b.w * w - 1, h: b.h * h - 1 };
}

function sessionOptions(p: FakePlan): FakeSessionOptions {
  const band = p.band;
  return {
    calibrateAt: p.calibrateAt,
    rect: band ? (w, h, i) => (i < p.calibrateAt ? null : bandRect(band, w, h)) : undefined,
    wants: p.skipEvery ? (_t, i) => i % p.skipEvery !== p.skipEvery - 1 : undefined,
    probes: p.probes,
    probeEvery: p.probeEvery,
  };
}

const host = createAnalysisHost({
  post(msg: FromAnalysis, transfer: Transferable[] = []) {
    self.postMessage(msg, { transfer });
    if (msg.type === 'vision' || msg.type === 'error') {
      const report: WorkerReport = { type: 'worker-report', log, host: host.stats() };
      self.postMessage(report);
    }
  },
  createSession: (config) => createFakeSession(config, sessionOptions(plan), log),
  buildScore: () => {
    throw new Error('the fake worker does not build scores');
  },
  openFile: (file) => openVideoFile(file, { hardwareAcceleration: plan.hardwareAcceleration }),
});

self.addEventListener('message', (e: MessageEvent<ToAnalysis | { type: 'fake-plan'; plan: FakePlan }>) => {
  const msg = e.data;
  if (msg.type === 'fake-plan') {
    plan = msg.plan;
    log = emptyLog();
    return;
  }
  void host.handle(msg);
});
