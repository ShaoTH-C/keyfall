// KEYFALL_FFMPEG=... node spikes/capture-e2e/run.ts [--real-worker] [--real-session] [--real-media] [--only-session] [--full]
import { BAND, defaultScenarios, runE2E, sessionScenarios, summarize } from './driver.ts';

const args = new Set(process.argv.slice(2));
const sc = defaultScenarios();
if (args.has('--real-media')) {
  const plan = { calibrateAt: 10, band: BAND, skipEvery: 0, probes: [], probeEvery: 0 };
  sc.files.push(
    { name: 'bili-1080p30-first-60s', video: 'real/bili-BV1zvcXzAEqe.mp4', plan, maxSeconds: 60 },
    { name: 'yt-1080p60-first-60s', video: 'real/yt-kzVKNVEeu7k.mp4', plan, maxSeconds: 60 },
  );
}
const only = args.has('--only-session');
const report = await runE2E({
  capture: only ? [] : sc.capture,
  files: only ? [] : sc.files,
  realWorker: args.has('--real-worker') ? { video: 'corpus/bili-A.mp4', maxSeconds: 10 } : null,
  session: args.has('--real-session') || only ? sessionScenarios() : [],
  log: (m) => process.stderr.write(`${m}\n`),
});
process.stdout.write(`${JSON.stringify(args.has('--full') ? report : summarize(report), null, 1)}\n`);
