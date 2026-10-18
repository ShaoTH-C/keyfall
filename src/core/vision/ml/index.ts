import type { Calibration } from '../../contracts.ts';
import type { NoteBuildOutput, RollImage, RollSegmenter } from '../types.ts';
import { BIN_SEC, OUT_STRIDE, resampleRoll, rollStats } from './features.ts';
import { buildFromSegments, decodeSegments, keyEdges, seamCheck } from './mask-notes.ts';
import { loadModel, predictRoll, type ModelSource, type RollModel } from './runner.ts';

export { BIN_SEC, OUT_STRIDE, resampleRoll, rollStats } from './features.ts';
export { decodeSegments, buildFromSegments, keyEdges, seamCheck, DECODE } from './mask-notes.ts';
export { loadModel, predictRoll } from './runner.ts';
export type { ModelSource, RollModel } from './runner.ts';

export interface SegmenterOptions extends ModelSource {
  chunk?: number;
}

export async function segmentRoll(model: RollModel, image: RollImage, calibration: Calibration, chunk?: number): Promise<NoteBuildOutput> {
  if (image.nKeys !== calibration.keys.length) throw new Error(`roll image has ${image.nKeys} keys, calibration ${calibration.keys.length}`);
  const img = resampleRoll(image, BIN_SEC);
  const stats = rollStats(img);
  const black = calibration.keys.map((k) => (k.black ? 1 : 0));
  const { prob, n } = await predictRoll(model, img, stats, black, chunk);
  const segs = decodeSegments(prob, n, img.nKeys, keyEdges(img, n, OUT_STRIDE), seamCheck(img, OUT_STRIDE));
  return buildFromSegments(segs, prob, n, img, stats, calibration, BIN_SEC * OUT_STRIDE);
}

export async function createSegmenter(opts: SegmenterOptions): Promise<RollSegmenter> {
  const model = await loadModel(opts);
  return ({ calibration, image }) => segmentRoll(model, image, calibration, opts.chunk);
}
