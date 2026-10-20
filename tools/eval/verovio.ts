import { cleanLog } from '../../src/web/render/verovio.ts';

interface Toolkit {
  setOptions(o: Record<string, unknown>): void;
  loadData(data: string): boolean | number;
  getLog(): string;
  getPageCount(): number;
}

export interface VerovioCheck {
  ok: boolean;
  pages: number;
  warnings: string[];
  ms: number;
}

let toolkit: Promise<Toolkit> | undefined;

function verovio(): Promise<Toolkit> {
  toolkit ??= (async () => {
    // not a literal, verovio ships no type declarations
    const wasm: string = 'verovio/wasm';
    const esm: string = 'verovio/esm';
    const { default: createModule } = await import(wasm);
    const { VerovioToolkit, enableLog, enableLogToBuffer, LOG_WARNING } = await import(esm);
    const mod = await createModule();
    enableLogToBuffer(true, mod);
    enableLog(LOG_WARNING, mod);
    const tk = new VerovioToolkit(mod) as Toolkit;
    tk.setOptions({ pageWidth: 2100, pageHeight: 2970, scale: 40, breaks: 'auto', footer: 'none', header: 'auto' });
    return tk;
  })();
  return toolkit;
}

// getLog() only holds the messages of the last call
export async function verovioCheck(xml: string): Promise<VerovioCheck> {
  const t0 = performance.now();
  try {
    const tk = await verovio();
    const ok = !!tk.loadData(xml);
    const warnings = cleanLog(tk.getLog()).split('\n').map((l) => l.trim()).filter(Boolean);
    return { ok, pages: ok ? tk.getPageCount() : 0, warnings: warnings.slice(0, 20), ms: performance.now() - t0 };
  } catch (e) {
    return { ok: false, pages: 0, warnings: [`verovio failed: ${(e as Error).message}`], ms: performance.now() - t0 };
  }
}
