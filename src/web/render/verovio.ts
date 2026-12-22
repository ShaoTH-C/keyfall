import type { RenderOptions } from '../protocol.ts';

export interface VerovioToolkit {
  setOptions(options: Record<string, unknown>): void;
  loadData(data: string): boolean;
  getMEI(options?: Record<string, unknown>): string;
  getPageCount(): number;
  renderToSVG(page?: number, xmlDeclaration?: boolean): string;
  getLog(): string;
  getVersion(): string;
}

interface VerovioEsm {
  VerovioToolkit: new (module: unknown) => VerovioToolkit;
  enableLogToBuffer(value: number, module: unknown): void;
}

export async function loadToolkit(base: string): Promise<VerovioToolkit> {
  const [mod, esm] = await Promise.all([
    import(/* @vite-ignore */ `${base}verovio-module.mjs`) as Promise<{ default: () => Promise<unknown> }>,
    import(/* @vite-ignore */ `${base}verovio.mjs`) as Promise<VerovioEsm>,
  ]);
  const module = await mod.default();
  esm.enableLogToBuffer(1, module);
  return new esm.VerovioToolkit(module);
}

// A4 in tenths of a mm, SYSTEM_SPACES in engrave/layout.ts depends on it
export const LAYOUT = {
  pageWidth: 2100,
  pageHeight: 2970,
  pageMarginTop: 130,
  pageMarginBottom: 130,
  pageMarginLeft: 140,
  pageMarginRight: 140,
  scaleToPageSize: true,
  scale: 92,
  adjustPageHeight: false,
  header: 'auto',
  footer: 'none', // 'auto' adds the Verovio logo to every page
  breaks: 'auto',
  breaksNoWidow: true,
  spacingSystem: 14,
  spacingStaff: 10,
  font: 'Leipzig',
  smuflTextFont: 'embedded',
  octaveAlternativeSymbols: true,
  xmlIdSeed: 1,
} as const;

export interface RenderedPages {
  svgs: string[];
  log: string;
}

// Verovio 6.3.0 warns at every stop when both staves have an octave line open
const OTHER_OCTAVE = /^\[Warning\] MusicXML import: octave for '[^']*' could not be closed$/;

export const cleanLog = (log: string): string =>
  log
    .split('\n')
    .filter((line) => !OTHER_OCTAVE.test(line.trim()))
    .join('\n')
    .trim();

// in half spaces, clears symbols over notes near the staff
// tempo.dist exists only in MEI, hence the second load
const TEMPO_DIST = 8;

function firstSystem(musicxml: string): string | undefined {
  const cut = musicxml.indexOf('<print new-system="yes"/>');
  const end = cut < 0 ? -1 : musicxml.indexOf('</measure>', cut);
  return end < 0 ? undefined : `${musicxml.slice(0, end + '</measure>'.length)}</part></score-partwise>`;
}

function tempoDistFor(svg: string): number {
  const t = /class="tempo">\s*<text x="(-?\d+)" y="(-?\d+)"/.exec(svg);
  if (!t) return 0;
  const bar = svg.lastIndexOf('class="measure"', t.index);
  const lines = /class="staff">\s*<path d="M-?\d+ (-?\d+) [^"]*"[^>]*\/>\s*<path d="M-?\d+ (-?\d+)/.exec(svg.slice(Math.max(0, bar)));
  if (!lines) return 0;
  const top = Number(lines[1]);
  const space = Number(lines[2]) - top;
  const next = svg.indexOf('class="measure"', t.index);
  const x = Number(t[1]);
  const y = Number(t[2]);
  let rise = 0;
  // staff spaces: a metronome mark is about 7 wide, its note 2.5 tall
  for (const h of svg.slice(t.index, next < 0 ? undefined : next).matchAll(/class="harm">\s*<text x="(-?\d+)" y="(-?\d+)"/g)) {
    const hy = Number(h[2]);
    if (Number(h[1]) >= x + 7 * space || y <= hy - 2 * space) continue;
    rise = Math.max(rise, y - hy >= 2.5 * space ? y - hy : y - hy + 2 * space);
  }
  return rise ? ((top - y + rise) * 2) / space : 0;
}

export function renderPages(tk: VerovioToolkit, musicxml: string, options: RenderOptions): RenderedPages {
  const print = options.target === 'print';
  const layout = {
    ...LAYOUT,
    ...(options.scale ? { scale: options.scale } : {}),
    breaks: musicxml.includes('new-system="yes"') ? 'line' : 'auto',
    mmOutput: print,
    svgViewBox: !print,
  };
  const lift = musicxml.includes('<harmony') && musicxml.includes('<sound tempo=');
  const withDist = (mei: string, dist: number) => {
    tk.setOptions(layout);
    return tk.loadData(mei.replace('<scoreDef ', `<scoreDef tempo.dist="${dist}" `));
  };
  tk.setOptions(lift ? { ...layout, breaks: 'none' } : layout);
  if (!tk.loadData(musicxml)) throw new Error(`Verovio could not read the MusicXML: ${tk.getLog().trim() || 'no log'}`);
  let log = cleanLog(tk.getLog());
  let first: string | undefined;
  if (lift) {
    const mei = tk.getMEI();
    const loaded = log;
    let dist = TEMPO_DIST;
    const head = firstSystem(musicxml);
    tk.setOptions({ ...layout, breaks: 'none' });
    if (head && tk.loadData(head)) {
      const opening = tk.getMEI();
      for (let k = 0; k < 3 && withDist(opening, dist); k++) {
        const want = tempoDistFor(tk.renderToSVG(1, false));
        if (!want) break;
        dist = Math.max(dist + 1, Math.ceil(want));
      }
    }
    for (let k = 0; k < 2; k++) {
      if (!withDist(mei, dist)) throw new Error(`Verovio could not reload its MEI: ${tk.getLog().trim() || 'no log'}`);
      log = [loaded, cleanLog(tk.getLog())].filter(Boolean).join('\n');
      first = tk.renderToSVG(1, false);
      const want = tempoDistFor(first);
      if (!want) break;
      dist = Math.max(dist + 1, Math.ceil(want));
    }
  }
  const n = tk.getPageCount();
  const svgs: string[] = [];
  for (let p = 1; p <= n; p++) svgs.push(p === 1 && first ? first : tk.renderToSVG(p, false));
  // broken MusicXML still loads, as one empty page
  if (!svgs.some((s) => s.includes('class="measure'))) throw new Error(`Verovio rendered no measures${log ? `: ${log}` : ''}`);
  return { svgs, log };
}
