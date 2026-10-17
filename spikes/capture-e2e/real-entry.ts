import { install } from './harness.ts';

install(() => new Worker(new URL('../../src/web/worker/analysis.worker.ts', import.meta.url), { type: 'module', name: 'keyfall-analysis' }), { reports: false });
