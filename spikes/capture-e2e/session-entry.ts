import { install } from './harness.ts';

install(() => new Worker(new URL('./session.worker.ts', import.meta.url), { type: 'module', name: 'keyfall-session-analysis' }), { reports: true });
