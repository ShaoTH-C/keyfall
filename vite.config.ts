import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// onnxruntime's wasm threads need cross-origin isolation
const isolated = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };

export default defineConfig({
  plugins: [react()],
  base: './',
  server: { headers: isolated },
  preview: { headers: isolated },
  worker: { format: 'es' },
  // without the extern condition the bundler emits a second copy of the wasm
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', 'development|production'] },
  build: { target: 'es2022', rolldownOptions: { checks: { bundlerTimings: false } } },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
  },
});
