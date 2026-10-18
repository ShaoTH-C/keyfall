import type { KeySeries } from '../types.ts';

export class KeySeriesBuilder {
  readonly nKeys: number;
  private n = 0;
  private times: Float64Array;
  private lab: Float32Array;
  private invalid: Uint8Array;

  constructor(nKeys: number, capacity = 1024) {
    this.nKeys = nKeys;
    this.times = new Float64Array(capacity);
    this.lab = new Float32Array(capacity * nKeys * 3);
    this.invalid = new Uint8Array(capacity);
  }

  get length(): number {
    return this.n;
  }

  get lastTime(): number {
    return this.n ? this.times[this.n - 1] : -Infinity;
  }

  push(time: number, lab: Float32Array, invalid: boolean): void {
    if (this.n && time <= this.times[this.n - 1]) return;
    if (this.n === this.times.length) this.grow();
    this.times[this.n] = time;
    this.lab.set(lab.subarray(0, this.nKeys * 3), this.n * this.nKeys * 3);
    this.invalid[this.n] = invalid ? 1 : 0;
    this.n++;
  }

  pushMapped(time: number, lab: Float32Array, map: Int32Array, invalid: boolean): void {
    if (this.n && time <= this.times[this.n - 1]) return;
    if (this.n === this.times.length) this.grow();
    const o = this.n * this.nKeys * 3;
    for (let k = 0; k < this.nKeys; k++) {
      const s = map[k];
      for (let c = 0; c < 3; c++) this.lab[o + k * 3 + c] = s >= 0 ? lab[s * 3 + c] : NaN;
    }
    this.times[this.n] = time;
    this.invalid[this.n] = invalid ? 1 : 0;
    this.n++;
  }

  private grow(): void {
    const cap = Math.ceil(this.times.length * 1.5);
    const t = new Float64Array(cap);
    t.set(this.times);
    const l = new Float32Array(cap * this.nKeys * 3);
    l.set(this.lab);
    const inv = new Uint8Array(cap);
    inv.set(this.invalid);
    this.times = t;
    this.lab = l;
    this.invalid = inv;
  }

  memoryBytes(): number {
    return this.times.byteLength + this.lab.byteLength + this.invalid.byteLength;
  }

  series(): KeySeries {
    return { nKeys: this.nKeys, n: this.n, times: this.times, lab: this.lab, invalid: this.invalid };
  }

  window(t0: number): KeySeries {
    let lo = 0;
    let hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.times[mid] < t0) lo = mid + 1;
      else hi = mid;
    }
    const k = this.nKeys * 3;
    return { nKeys: this.nKeys, n: this.n - lo, times: this.times.subarray(lo, this.n), lab: this.lab.subarray(lo * k, this.n * k), invalid: this.invalid.subarray(lo, this.n) };
  }
}
