import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// onnxruntime's wasm threads need cross-origin isolation
const isolated = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };

// 85 MB that no page loads
const EVAL_ONLY = ['vendor/transkun', 'vendor/onnxruntime/ort-wasm-simd-threaded.jsep.mjs', 'vendor/onnxruntime/ort-wasm-simd-threaded.jsep.wasm'];

function leaveOut(files: string[]): Plugin {
  let out = '';
  return {
    name: 'leave-out',
    apply: 'build',
    configResolved: (c) => void (out = resolve(c.root, c.build.outDir)),
    closeBundle: () => files.forEach((f) => rmSync(resolve(out, f), { recursive: true, force: true })),
  };
}

export default defineConfig({
  plugins: [react(), leaveOut(EVAL_ONLY)],
  base: './',
  server: { headers: isolated },
  preview: { headers: isolated },
  worker: { format: 'es' },
  // or the dev server reloads the page when the first worker starts
  optimizeDeps: { entries: ['index.html', 'src/web/worker/analysis.worker.ts', 'src/web/render/render.worker.ts'] },
  // without the extern condition the bundler emits a second copy of the wasm
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', 'development|production'] },
  build: { target: 'es2022', rolldownOptions: { checks: { bundlerTimings: false } } },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
