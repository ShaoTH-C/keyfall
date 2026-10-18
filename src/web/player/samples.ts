// FluidR3_GM acoustic grand piano, CC BY 3.0, see public/vendor/soundfont/SOURCE.txt

export const SAMPLE_LOW = 21;
export const SAMPLE_HIGH = 108;
export const SAMPLE_DIR = 'vendor/soundfont/FluidR3_GM/acoustic_grand_piano-mp3/';

const NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export function sampleName(midi: number): string {
  return `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}.mp3`;
}

export function sampleNames(): string[] {
  const out: string[] = [];
  for (let m = SAMPLE_LOW; m <= SAMPLE_HIGH; m++) out.push(sampleName(m));
  return out;
}

export function sampleKey(pitch: number): number {
  return Math.min(SAMPLE_HIGH, Math.max(SAMPLE_LOW, Math.round(pitch)));
}

export function sampleUrl(base: string, midi: number): string {
  return new URL(SAMPLE_DIR + sampleName(sampleKey(midi)), base).href;
}

export function samplesFor(pitches: Iterable<number>): number[] {
  const keys = new Set<number>();
  for (const p of pitches) if (Number.isFinite(p)) keys.add(sampleKey(p));
  return [...keys].sort((a, b) => Math.abs(a - 66) - Math.abs(b - 66) || a - b);
}
