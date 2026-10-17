import type { RenderOptions } from '../protocol.ts';

export interface VerovioToolkit {
  setOptions(options: Record<string, unknown>): void;
  loadData(data: string): boolean;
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
  xmlIdSeed: 1,
} as const;

export interface RenderedPages {
  svgs: string[];
  log: string;
}

export function renderPages(tk: VerovioToolkit, musicxml: string, options: RenderOptions): RenderedPages {
  const print = options.target === 'print';
  tk.setOptions({
    ...LAYOUT,
    ...(options.scale ? { scale: options.scale } : {}),
    mmOutput: print,
    svgViewBox: !print,
  });
  if (!tk.loadData(musicxml)) throw new Error(`Verovio could not read the MusicXML: ${tk.getLog().trim() || 'no log'}`);
  const log = tk.getLog().trim();
  const n = tk.getPageCount();
  const svgs: string[] = [];
  for (let p = 1; p <= n; p++) svgs.push(tk.renderToSVG(p, false));
  // broken MusicXML still loads, as one empty page
  if (!svgs.some((s) => s.includes('class="measure'))) throw new Error(`Verovio rendered no measures${log ? `: ${log}` : ''}`);
  return { svgs, log };
}
