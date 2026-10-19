import { prepareScore, renderDraft } from '../../core/notation/index.ts';
import { createHandPrior } from '../../core/notation/pitch/ml/hands.ts';
import type { RollSegmenter, VisionConfig } from '../../core/contracts.ts';
import { createSegmenter } from '../../core/vision/ml/index.ts';
import { createSession } from '../../core/vision/session.ts';
import { openAudioFile, openVideoFile } from '../decode/file.ts';
import type { FromAnalysis, ToAnalysis } from '../protocol.ts';
import { createAnalysisHost } from './host.ts';
import type { AnalysisHost } from './host.ts';

function withLearned(config: Partial<VisionConfig>) {
  if (!config.learned) return createSession(config);
  const loading = createSegmenter(config.learned);
  loading.catch(() => {});
  const segmenter: RollSegmenter = async (input) => (await loading)(input);
  return createSession({ ...config, segmenter });
}

const host = createAnalysisHost({
  post: (msg: FromAnalysis, transfer: Transferable[] = []) => self.postMessage(msg, { transfer }),
  createSession: withLearned,
  prepareScore,
  renderDraft,
  openFile: (file) => openVideoFile(file),
  openAudio: (file) => openAudioFile(file),
  handPrior: (urls) => createHandPrior(urls),
});
// read by tests/web/capture/audio-e2e.ts
(self as unknown as { keyfallHost: AnalysisHost }).keyfallHost = host;

self.addEventListener('message', (e: MessageEvent<ToAnalysis>) => {
  void host.handle(e.data);
});
