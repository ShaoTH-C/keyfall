// Kaiser-windowed sinc, flat to 0.8 of the lower Nyquist, below -60 dB past it

const ZEROS = 24;
const ROLLOFF = 0.9;
const BETA = 8;
const PHASES = 4096;

export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x;
  const r = ROLLOFF * Math.min(1, to / from);
  const half = ZEROS / r;
  const W = Math.ceil(half);
  const J = 2 * W;
  const h = new Float64Array((PHASES + 1) * J);
  const norm = besselI0(BETA);
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0;
    for (let j = 0; j < J; j++) {
      const u = p / PHASES - (j - W + 1);
      const a = Math.abs(u) / half;
      const v = a >= 1 ? 0 : (r * sinc(r * u) * besselI0(BETA * Math.sqrt(1 - a * a))) / norm;
      h[p * J + j] = v;
      sum += v;
    }
    for (let j = 0; j < J; j++) h[p * J + j] /= sum;
  }
  const n = Math.ceil((x.length * to) / from);
  const y = new Float32Array(n);
  const step = from / to;
  for (let k = 0; k < n; k++) {
    const pos = k * step;
    const i0 = Math.floor(pos);
    const ph = (pos - i0) * PHASES;
    const p0 = Math.floor(ph);
    const a = ph - p0;
    const t0 = p0 * J;
    const t1 = t0 + J;
    const base = i0 - W + 1;
    let acc = 0;
    const j0 = Math.max(0, -base);
    const j1 = Math.min(J, x.length - base);
    for (let j = j0; j < j1; j++) acc += x[base + j] * (h[t0 + j] + a * (h[t1 + j] - h[t0 + j]));
    y[k] = acc;
  }
  return y;
}

function sinc(x: number): number {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 50 && term > sum * 1e-17; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}
