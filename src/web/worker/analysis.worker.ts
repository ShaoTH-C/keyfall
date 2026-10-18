import { prepareScore, renderDraft } from '../../core/notation/index.ts';
import { createSession } from '../../core/vision/session.ts';
import { openVideoFile } from '../decode/file.ts';
import type { FromAnalysis, ToAnalysis } from '../protocol.ts';
import { createAnalysisHost } from './host.ts';

const host = createAnalysisHost({
  post: (msg: FromAnalysis, transfer: Transferable[] = []) => self.postMessage(msg, { transfer }),
  createSession,
  prepareScore,
  renderDraft,
  openFile: (file) => openVideoFile(file),
});

self.addEventListener('message', (e: MessageEvent<ToAnalysis>) => {
  void host.handle(e.data);
});
