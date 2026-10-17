// OKLab (Ottosson 2020), L in 0..1, a and b roughly -0.4..0.4

const lin = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  lin[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function toLinear(c: number): number {
  if (c >= 0 && c <= 255 && Number.isInteger(c)) return lin[c];
  const x = Math.min(1, Math.max(0, c / 255));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function fromLinear(x: number): number {
  const v = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  return Math.min(255, Math.max(0, v * 255));
}

export function rgbToOklab(r: number, g: number, b: number, out: number[] | Float32Array = [0, 0, 0], o = 0): number[] | Float32Array {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  out[o] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return out;
}

export function oklabToRgb(L: number, a: number, b: number, out: number[] = [0, 0, 0]): number[] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  out[0] = fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  out[1] = fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  out[2] = fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return out;
}

export function deltaE(l1: number, a1: number, b1: number, l2: number, a2: number, b2: number): number {
  const dl = l1 - l2;
  const da = a1 - a2;
  const db = b1 - b2;
  return Math.sqrt(dl * dl + da * da + db * db);
}

export function hueDeg(a: number, b: number): number {
  const h = (Math.atan2(b, a) * 180) / Math.PI;
  return h < 0 ? h + 360 : h;
}

export function chroma(a: number, b: number): number {
  return Math.sqrt(a * a + b * b);
}

export function hueDiff(h1: number, h2: number): number {
  let d = (h2 - h1) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}
