import type { ToRawMidi, ToScoreMidi } from '../contracts.ts';

export const toScoreMidi: ToScoreMidi = () => {
  throw new Error('midi writer not implemented');
};

export const toRawMidi: ToRawMidi = () => {
  throw new Error('midi writer not implemented');
};
