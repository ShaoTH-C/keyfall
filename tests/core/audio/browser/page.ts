import type { Command, Reply } from './worker.ts';

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<number, (r: Reply) => void>();
let next = 0;
worker.onmessage = (e: MessageEvent<{ id: number; reply?: Reply; progress?: string }>) => {
  if (e.data.progress) console.log(e.data.progress);
  if (e.data.reply) {
    waiting.get(e.data.id)?.(e.data.reply);
    waiting.delete(e.data.id);
  }
};
worker.onerror = (e) => console.error(`worker: ${e.message}`);

Object.assign(globalThis, {
  harness: (cmd: Command) =>
    new Promise<Reply>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      worker.postMessage({ id, cmd });
    }),
  pageIsolated: crossOriginIsolated,
});
