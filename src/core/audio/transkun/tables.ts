export interface TranskunParams {
  fs: number;
  windowSize: number;
  hopSize: number;
  nMels: number;
  nWindows: number;
  eps: number;
  rfftBins: number;
  segmentSizeSeconds: number;
  segmentHopSeconds: number;
  nSymbols: number;
}

export interface TranskunTables {
  params: TranskunParams;
  freq2mels: Float32Array;
  windows: Float32Array;
  symbols: Int32Array;
}

export const TABLE_FILES = { params: 'params.json', freq2mels: 'freq2mels.f32', windows: 'windows.f32', symbols: 'symbols.i32' } as const;

export function parseTables(params: TranskunParams, freq2mels: ArrayBuffer, windows: ArrayBuffer, symbols: ArrayBuffer): TranskunTables {
  const t: TranskunTables = { params, freq2mels: new Float32Array(freq2mels), windows: new Float32Array(windows), symbols: new Int32Array(symbols) };
  const bad: string[] = [];
  if (params.rfftBins !== params.windowSize / 2 + 1) bad.push('rfftBins');
  if (t.freq2mels.length !== params.rfftBins * params.nMels) bad.push(TABLE_FILES.freq2mels);
  if (t.windows.length !== params.nWindows * params.windowSize) bad.push(TABLE_FILES.windows);
  if (t.symbols.length !== params.nSymbols) bad.push(TABLE_FILES.symbols);
  if (bad.length) throw new Error(`the transcription model's tables do not fit together: ${bad.join(', ')}`);
  return t;
}
