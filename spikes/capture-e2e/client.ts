import type { FromAnalysis, ToAnalysis } from '../../src/web/protocol.ts';

export interface AnalysisClient {
  readonly worker: Worker;
  send(msg: ToAnalysis): void;
  subscribe(fn: (msg: FromAnalysis) => void): () => void;
  terminate(): void;
}

export function connectAnalysis(worker: Worker): AnalysisClient {
  const listeners = new Set<(msg: FromAnalysis) => void>();
  const emit = (msg: FromAnalysis) => {
    for (const fn of listeners) fn(msg);
  };
  worker.addEventListener('message', (e: MessageEvent<FromAnalysis>) => emit(e.data));
  worker.addEventListener('error', (e: ErrorEvent) => {
    emit({ type: 'error', message: e.message || 'analysis worker failed', detail: e.filename ? `${e.filename}:${e.lineno}` : undefined });
  });
  return {
    worker,
    send: (msg) => worker.postMessage(msg, msg.type === 'start-capture' ? [msg.readable] : []),
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    terminate: () => worker.terminate(),
  };
}
