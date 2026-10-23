import { RealFft } from '../fft.ts';
import type { TranskunTables } from './tables.ts';

export class MelFrontEnd {
  private readonly win: number;
  private readonly hop: number;
  private readonly nMels: number;
  private readonly nWin: number;
  private readonly windows: Float32Array[];
  private readonly eps: number;
  private readonly logEps: number;
  private readonly fft: RealFft;
  private readonly melFirst: Int32Array;
  private readonly melAt: Int32Array;
  private readonly melW: Float64Array;
  private readonly power: Float64Array;

  constructor(t: TranskunTables) {
    const p = t.params;
    this.win = p.windowSize;
    this.hop = p.hopSize;
    this.nMels = p.nMels;
    this.nWin = p.nWindows;
    this.windows = Array.from({ length: p.nWindows }, (_, w) => t.windows.subarray(w * p.windowSize, (w + 1) * p.windowSize));
    this.eps = p.eps;
    this.logEps = Math.log(p.eps);
    this.fft = new RealFft(p.windowSize);
    this.melFirst = new Int32Array(p.nMels);
    this.melAt = new Int32Array(p.nMels + 1);
    const w: number[] = [];
    for (let m = 0; m < p.nMels; m++) {
      let first = -1;
      let last = -1;
      for (let k = 0; k < p.rfftBins; k++) {
        if (t.freq2mels[k * p.nMels + m] === 0) continue;
        if (first < 0) first = k;
        last = k;
      }
      this.melFirst[m] = Math.max(first, 0);
      this.melAt[m] = w.length;
      for (let k = first; first >= 0 && k <= last; k++) w.push(t.freq2mels[k * p.nMels + m]);
    }
    this.melAt[p.nMels] = w.length;
    this.melW = Float64Array.from(w);
    this.power = new Float64Array(p.rfftBins);
  }

  frames(samples: number): number {
    return Math.ceil(samples / this.hop) + 1;
  }

  compute(audio: Float32Array, out?: Float32Array): Float32Array {
    const { win, hop, nMels, nWin } = this;
    const n = audio.length;
    const nFrame = this.frames(n);
    const lPad = win >> 1;
    const x = new Float64Array((nFrame - 1) * hop + win);
    for (let i = 0; i < n; i++) x[lPad + i] = audio[i];

    // torch's unbiased std over the framed tensor, overlaps counted once per frame
    const count = nFrame * win;
    let sum = 0;
    for (let f = 0; f < nFrame; f++) for (let j = f * hop, e = j + win; j < e; j++) sum += x[j];
    const mean = sum / count;
    let sq = 0;
    for (let f = 0; f < nFrame; f++) {
      for (let j = f * hop, e = j + win; j < e; j++) {
        const d = x[j] - mean;
        sq += d * d;
      }
    }
    const inv = 1 / (Math.sqrt(sq / (count - 1)) + 1e-8);
    for (let i = 0; i < x.length; i++) x[i] = (x[i] - mean) * inv;

    const feat = out ?? new Float32Array(nFrame * nMels * nWin);
    const { power, windows, melFirst, melAt, melW, eps, logEps } = this;
    const ortho = 1 / win;
    const scale = 1 / -logEps;
    for (let f = 0; f < nFrame; f++) {
      for (let w = 0; w < nWin; w++) {
        this.fft.power(x, power, f * hop, windows[w]);
        const o = f * nMels * nWin + w;
        for (let m = 0; m < nMels; m++) {
          let acc = 0;
          for (let i = melAt[m], k = melFirst[m], e = melAt[m + 1]; i < e; i++, k++) acc += power[k] * melW[i];
          feat[o + m * nWin] = (Math.log(acc * ortho + eps) - logEps) * scale;
        }
      }
    }
    return feat;
  }
}
