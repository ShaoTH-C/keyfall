import type { BuildNotes, CreateLiveKeyTracker } from '../types.ts';

export const buildNotes: BuildNotes = () => ({ notes: [], clusters: [], colorScheme: 'single', warnings: ['note builder not implemented'] });

export const createLiveKeyTracker: CreateLiveKeyTracker = (calibration) => {
  const lit = new Uint8Array(calibration.keys.length);
  return { update: () => lit };
};
