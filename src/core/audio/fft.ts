export class RealFft {
  readonly n: number;
  private readonly half: number;
  // W^j, W^2j, W^3j as 6 numbers per j
  private readonly passes: { len: number; tw: Float64Array }[] = [];
  private readonly radix2: boolean;
  private readonly pos: Uint32Array;
  private readonly splitCos: Float64Array;
  private readonly splitSin: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(n: number) {
    if (n < 4 || (n & (n - 1)) !== 0) throw new Error(`fft size ${n} is not a power of two`);
    this.n = n;
    const h = n >> 1;
    this.half = h;
    const radices: number[] = [];
    let len = h;
    for (; len >= 4; len >>= 2) {
      const q = len >> 2;
      const tw = new Float64Array(6 * q);
      for (let j = 0; j < q; j++) {
        for (let m = 1; m <= 3; m++) {
          tw[6 * j + 2 * m - 2] = Math.cos((2 * Math.PI * j * m) / len);
          tw[6 * j + 2 * m - 1] = -Math.sin((2 * Math.PI * j * m) / len);
        }
      }
      this.passes.push({ len, tw });
      radices.push(4);
    }
    this.radix2 = len === 2;
    if (this.radix2) radices.push(2);
    this.pos = new Uint32Array(h);
    for (let k = 0; k < h; k++) {
      let rest = k;
      let block = h;
      let p = 0;
      for (const r of radices) {
        block /= r;
        p += (rest % r) * block;
        rest = Math.floor(rest / r);
      }
      this.pos[k] = p;
    }
    this.splitCos = new Float64Array(h + 1);
    this.splitSin = new Float64Array(h + 1);
    for (let k = 0; k <= h; k++) {
      this.splitCos[k] = Math.cos((2 * Math.PI * k) / n);
      this.splitSin[k] = -Math.sin((2 * Math.PI * k) / n);
    }
    this.re = new Float64Array(h);
    this.im = new Float64Array(h);
  }

  power(x: Float64Array, out: Float64Array, at = 0, window?: Float32Array): void {
    const h = this.half;
    const re = this.re;
    const im = this.im;
    if (window) {
      for (let i = 0, j = at; i < h; i++, j += 2) {
        re[i] = x[j] * window[2 * i];
        im[i] = x[j + 1] * window[2 * i + 1];
      }
    } else {
      for (let i = 0, j = at; i < h; i++, j += 2) {
        re[i] = x[j];
        im[i] = x[j + 1];
      }
    }
    for (const { len, tw } of this.passes) {
      const q = len >> 2;
      for (let s = 0; s < h; s += len) {
        for (let j = 0; j < q; j++) {
          const a = s + j;
          const b = a + q;
          const c = b + q;
          const d = c + q;
          const ar = re[a];
          const ai = im[a];
          const br = re[b];
          const bi = im[b];
          const cr = re[c];
          const ci = im[c];
          const dr = re[d];
          const di = im[d];
          const t0r = ar + cr;
          const t0i = ai + ci;
          const t1r = ar - cr;
          const t1i = ai - ci;
          const t2r = br + dr;
          const t2i = bi + di;
          // -i (x[b] - x[d])
          const t3r = bi - di;
          const t3i = dr - br;
          re[a] = t0r + t2r;
          im[a] = t0i + t2i;
          const o = 6 * j;
          const y1r = t1r + t3r;
          const y1i = t1i + t3i;
          re[b] = y1r * tw[o] - y1i * tw[o + 1];
          im[b] = y1r * tw[o + 1] + y1i * tw[o];
          const y2r = t0r - t2r;
          const y2i = t0i - t2i;
          re[c] = y2r * tw[o + 2] - y2i * tw[o + 3];
          im[c] = y2r * tw[o + 3] + y2i * tw[o + 2];
          const y3r = t1r - t3r;
          const y3i = t1i - t3i;
          re[d] = y3r * tw[o + 4] - y3i * tw[o + 5];
          im[d] = y3r * tw[o + 5] + y3i * tw[o + 4];
        }
      }
    }
    if (this.radix2) {
      for (let a = 0; a < h; a += 2) {
        const r = re[a + 1];
        const i = im[a + 1];
        re[a + 1] = re[a] - r;
        im[a + 1] = im[a] - i;
        re[a] += r;
        im[a] += i;
      }
    }
    const pos = this.pos;
    const sc = this.splitCos;
    const ss = this.splitSin;
    for (let k = 0; k <= h; k++) {
      const k1 = pos[k === h ? 0 : k];
      const k2 = pos[k === 0 ? 0 : h - k];
      // even part (Z[k] + conj Z[h-k]) / 2, odd part (Z[k] - conj Z[h-k]) / 2i
      const er = 0.5 * (re[k1] + re[k2]);
      const ei = 0.5 * (im[k1] - im[k2]);
      const or = 0.5 * (im[k1] + im[k2]);
      const oi = 0.5 * (re[k2] - re[k1]);
      const xr = er + sc[k] * or - ss[k] * oi;
      const xi = ei + sc[k] * oi + ss[k] * or;
      out[k] = xr * xr + xi * xi;
    }
  }
}
