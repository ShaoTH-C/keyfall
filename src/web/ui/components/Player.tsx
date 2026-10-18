import type { ScoreModel } from '../../../core/contracts.ts';

export function Player(props: { model: ScoreModel | null; title: string; busy?: boolean }) {
  if (!props.model) return null;
  return null;
}
