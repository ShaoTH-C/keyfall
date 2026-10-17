import type { DetectedNote, NoteFlag } from '../../contracts.ts';
import type { BuildNotes, CreateLiveKeyTracker } from '../types.ts';
import { clusterColours } from './colors.ts';
import { fuse } from './fuse.ts';
import { analyzeKeyLight } from './keylight.ts';
import { liveKeyTracker } from './live.ts';

export const buildNotes: BuildNotes = ({ calibration, keys, roll }) => {
  if (keys.nKeys !== calibration.keys.length) throw new Error(`key series has ${keys.nKeys} keys, calibration ${calibration.keys.length}`);
  const kl = analyzeKeyLight(calibration, keys);
  const { candidates, info } = fuse(calibration, keys, kl, roll);
  const colours = clusterColours(
    candidates.map((c) => ({
      pitch: calibration.keys[c.key].midi,
      black: calibration.keys[c.key].black,
      onset: c.onset,
      bar: c.bar && !c.colourSplit ? c.bar.lab : null,
      key: c.keyColour,
    })),
  );
  const notes: DetectedNote[] = candidates.map((c, i) => ({
    pitch: calibration.keys[c.key].midi,
    onset: c.onset,
    offset: c.offset,
    onsetSigma: c.onsetSigma,
    offsetSigma: c.offsetSigma,
    hand: colours.hand[i],
    handConfidence: colours.handConfidence[i],
    cluster: colours.cluster[i],
    confidence: Math.max(0, Math.min(1, c.confidence)),
    velocity: null,
    evidence: { bar: !!c.bar, keys: c.keys, audio: false },
    flags: [...new Set<NoteFlag>(c.flags)],
  }));
  notes.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);

  const warnings: string[] = [];
  const nBars = roll.bars.length;
  if (!nBars) warnings.push('no waterfall bars: notes come from key lighting only');
  else if (!info.hasLight) warnings.push('keys do not light up: notes come from the waterfall only');
  else if (info.eligibleBars >= 20 && info.confirmRate < 0.7) warnings.push(`key lighting confirms only ${Math.round(info.confirmRate * 100)}% of bars`);
  if (kl.eventFrames) warnings.push(`${kl.eventFrames} frames ignored for key light: most keys changed colour at once`);
  if (info.fragments) warnings.push(`${info.fragments} short bar pieces joined to their neighbours`);
  if (info.bridged) warnings.push(`${info.bridged} holes in bars closed where the key stayed lit`);
  if (info.rejectedBars) warnings.push(`${info.rejectedBars} bars rejected: weak, or their keys stayed dark`);
  if (info.rescued) warnings.push(`${info.rescued} notes seen on the keys only (no bar), low confidence`);
  if (info.shortClamp) warnings.push(`${info.shortClamp} short notes look drawn at a fixed 0.1 s minimum; their durations are uncertain`);
  warnings.push(...colours.warnings);
  return { notes, clusters: colours.clusters, colorScheme: colours.scheme, warnings };
};

export const createLiveKeyTracker: CreateLiveKeyTracker = liveKeyTracker;
