import { install } from './harness.ts';

install(() => new Worker(new URL('./fake.worker.ts', import.meta.url), { type: 'module', name: 'keyfall-fake-analysis' }), { reports: true });
