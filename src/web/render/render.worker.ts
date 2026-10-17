import type { RenderReply, RenderRequest } from './messages.ts';
import { buildPdf, PdfFontError } from './pdf.ts';
import type { TextFont } from './pdf.ts';
import { loadToolkit, renderPages } from './verovio.ts';
import type { VerovioToolkit } from './verovio.ts';

interface WorkerScope {
  onmessage: ((e: MessageEvent<RenderRequest>) => void) | null;
  postMessage(message: RenderReply, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

let toolkit: Promise<VerovioToolkit> | null = null;
let musicFontUrl = '';
let musicFont: Promise<Uint8Array> | null = null;
const textFonts: TextFont[] = [];
let queue: Promise<void> = Promise.resolve();

function engine(): Promise<VerovioToolkit> {
  if (!toolkit) throw new Error('render worker used before init');
  return toolkit;
}

function loadMusicFont(): Promise<Uint8Array> {
  musicFont ??= fetch(musicFontUrl).then(async (r) => {
    if (!r.ok) throw new Error(`music font: HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  });
  return musicFont;
}

async function handle(m: RenderRequest): Promise<void> {
  if (m.type === 'init') {
    musicFontUrl = m.musicFontUrl;
    toolkit = loadToolkit(m.verovioBase);
    try {
      scope.postMessage({ type: 'ready', version: (await toolkit).getVersion() });
    } catch (err) {
      scope.postMessage({ type: 'init-failed', message: String(err) });
    }
    return;
  }
  if (m.type === 'font') {
    textFonts.push({ bytes: new Uint8Array(m.bytes), postscriptName: m.postscriptName });
    return;
  }
  try {
    const tk = await engine();
    if (m.type === 'render') {
      const { svgs } = renderPages(tk, m.musicxml, m.options);
      scope.postMessage({ type: 'pages', id: m.id, svgs });
      return;
    }
    const { svgs } = renderPages(tk, m.musicxml, { target: 'print' });
    const { bytes, warnings } = await buildPdf({ pages: svgs, title: m.title, music: await loadMusicFont(), textFonts });
    scope.postMessage({ type: 'pdf', id: m.id, bytes, warnings }, [bytes.buffer]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof PdfFontError) scope.postMessage({ type: 'error', id: m.id, message, code: err.code, chars: err.chars });
    else scope.postMessage({ type: 'error', id: m.id, message, code: 'engine' });
  }
}

scope.onmessage = (e) => {
  queue = queue.then(() => handle(e.data));
};
