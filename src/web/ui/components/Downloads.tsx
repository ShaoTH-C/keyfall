import { useEffect, useRef, useState } from 'react';
import type { ImportHints, NoteInput, ScoreResult, VisionResult } from '../../../core/contracts.ts';
import type { RenderClient } from '../../render/client.ts';
import type { SourceInfo } from '../../protocol.ts';
import { isEdited, PLAIN, variantSuffix } from '../arrange.ts';
import type { ArrangeUi } from '../arrange.ts';
import { compactJson, MIME, rawMidiOf, saveFile } from '../download.ts';
import type { FontQuery } from '../fonts.ts';
import { exportPdf } from '../pdfExport.ts';
import { printPages } from '../print.ts';
import { fileStem } from '../title.ts';
import { Seg } from './controls.tsx';
import { tr } from '../../../core/lang.ts';

type PdfState =
  | { s: 'idle' }
  | { s: 'working'; what: string }
  | { s: 'done'; warnings: string[] }
  | { s: 'fallback'; why: string }
  | { s: 'failed'; message: string };

const VARIANTS: { value: 'shown' | 'original'; label: string }[] = [
  { value: 'shown', label: tr('简化版', 'Simplified') },
  { value: 'original', label: tr('原版', 'Original') },
];

function Item(props: { title: string; sub: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" role="menuitem" className="menu-item" disabled={props.disabled} onClick={props.onClick}>
      <b className="dl-title">{props.title}</b>
      <small>{props.sub}</small>
    </button>
  );
}

export function Downloads(props: {
  title: string;
  source: SourceInfo | null;
  score: ScoreResult | null;
  original?: ScoreResult | null;
  vision: VisionResult | null;
  imported?: { notes: NoteInput[]; hints: ImportHints } | null;
  arrange?: ArrangeUi;
  pitchShift?: number;
  renderer: RenderClient | null;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [which, setWhich] = useState<'shown' | 'original'>('shown');
  const [pdf, setPdf] = useState<PdfState>({ s: 'idle' });
  const wrap = useRef<HTMLDivElement>(null);
  const fontCache = useRef<{ fonts: FontQuery | null }>({ fonts: null });
  const { vision, renderer } = props;
  const imported = props.imported ?? null;
  const arrange = props.arrange ?? PLAIN;
  const notes = vision?.notes ?? imported?.notes ?? null;
  const edited = isEdited(props.score?.arrangement);
  const choice = edited && !!props.original;
  const original = choice && which === 'original';
  const score = original ? (props.original ?? null) : props.score;
  const stem = fileStem(props.title) + variantSuffix(arrange.transpose, original ? undefined : score?.arrangement);
  const back = [arrange.level > 0 ? tr('把目标难度设回原样', 'set the target to "As written"') : '', arrange.user.length ? tr('清除手动修改', 'clear the changes by hand') : ''].filter(Boolean).join(tr('并', ' and '));
  const ready = !!score && !props.busy;
  const rawReady = !props.busy && (!!score || !!notes?.length);
  const rawName = imported ? tr('原曲时值', 'original timing') : tr('原始时值', 'raw timing');

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    addEventListener('pointerdown', down);
    addEventListener('keydown', key);
    return () => {
      removeEventListener('pointerdown', down);
      removeEventListener('keydown', key);
    };
  }, [open]);

  const rawMidi = () => {
    const bytes = score ? score.midiRaw : notes ? rawMidiOf(notes, props.title, props.pitchShift ?? 0) : null;
    if (bytes) saveFile(bytes, `${stem}${tr(`（${rawName}）`, ` (${rawName})`)}.mid`, MIME.midi);
  };

  const printFallback = async () => {
    if (!score || !renderer) return;
    setPdf({ s: 'working', what: tr('正在准备打印页面…', 'Preparing the pages for printing…') });
    try {
      printPages(await renderer.render(score.musicxml, { target: 'print' }));
      setPdf({ s: 'idle' });
    } catch (e) {
      setPdf({ s: 'failed', message: e instanceof Error ? e.message : String(e) });
    }
  };

  const onPdf = async () => {
    if (!score || !renderer) return;
    try {
      const r = await exportPdf(renderer, score.musicxml, props.title, fontCache.current, (what) => setPdf({ s: 'working', what }));
      if (r.kind === 'fallback') return setPdf({ s: 'fallback', why: r.why });
      saveFile(r.bytes, `${stem}.pdf`, MIME.pdf);
      setPdf({ s: 'done', warnings: r.warnings });
    } catch (e) {
      setPdf({ s: 'failed', message: e instanceof Error ? e.message : String(e) });
    }
  };

  const notesJson = () => {
    if (!vision && !imported) return;
    const doc = {
      format: 'keyfall-notes',
      version: 1,
      title: props.title,
      source: props.source,
      exported: new Date().toISOString(),
      summary: score?.summary ?? null,
      ...(vision ? { vision } : { imported }),
    };
    saveFile(compactJson(doc), `${fileStem(props.title)}.notes.json`, MIME.json);
  };

  return (
    <div ref={wrap} className="dl-wrap">
      <button type="button" className="btn primary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {tr('下载', 'Download')}
        <svg className="chev" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5l3 3 3-3" />
        </svg>
      </button>
      {open && (
        <div className="menu dl-menu" role="menu" aria-label={tr('下载', 'Download')}>
          {choice && (
            <>
              <div className="dl-variant">
                <span>{tr('导出', 'Export')}</span>
                <Seg label={tr('导出哪一版', 'Version to export')} value={which} options={VARIANTS} onChange={setWhich} />
              </div>
              <div className="menu-sep" />
            </>
          )}
          <Item title="PDF" sub={tr('A4，可直接打印', 'A4, ready to print')} disabled={!ready || pdf.s === 'working'} onClick={onPdf} />
          <Item title="MusicXML" sub={tr('MuseScore、Finale、Dorico 能打开（.musicxml）', 'For MuseScore, Finale, Dorico (.musicxml)')} disabled={!ready} onClick={() => score && saveFile(score.musicxml, `${stem}.musicxml`, MIME.musicxml)} />
          <Item title="MIDI" sub={tr('按小节和拍子对齐', 'Aligned to bars and beats')} disabled={!ready} onClick={() => score && saveFile(score.midi, `${stem}.mid`, MIME.midi)} />
          <Item title={tr(`MIDI（${rawName}）`, `MIDI (${rawName})`)} sub={imported ? tr('按文件里原来的时间', 'The timing of the file') : tr('保留视频里的实际时间', 'The exact timing of the video')} disabled={!rawReady} onClick={rawMidi} />
          <div className="menu-sep" />
          <div className="menu-foot">
            {edited && !choice && back && <p>{tr(`当前是简化版。要原版，${back}。`, `This is the simplified version. For the original, ${back}.`)}</p>}
            {pdf.s === 'working' && <p>{pdf.what}</p>}
            {pdf.s === 'done' && (
              <p className="hint ok" title={pdf.warnings.join('\n') || undefined}>
                {pdf.warnings.length ? tr(`PDF 已生成，有 ${pdf.warnings.length} 处没画好。`, `The PDF is saved; ${pdf.warnings.length} spots did not draw well.`) : tr('PDF 已生成。', 'The PDF is saved.')}
              </p>
            )}
            {pdf.s === 'failed' && <p className="hint danger">{tr('PDF 生成失败：', 'The PDF could not be made: ')}
              {pdf.message}</p>}
            {pdf.s === 'fallback' ? (
              <div className="fallback">
                <p>{tr(`标题要嵌入字体才能写进 PDF，但${pdf.why}。可以改用浏览器打印：打印窗口里把目标选成「另存为 PDF」，标题会用系统字体。`, `The title needs an embedded font, but ${pdf.why}. Print from the browser instead and choose "Save as PDF" as the printer.`)}</p>
                <button type="button" className="btn small" onClick={printFallback}>
                  {tr('打印 / 另存为 PDF', 'Print or save as PDF')}
                </button>
              </div>
            ) : props.busy ? (
              <p>{tr('正在重新排谱，排好就能下载。', 'The score is being drawn again; the downloads follow.')}</p>
            ) : (
              <p>
                <button type="button" className="link" disabled={!ready} onClick={printFallback}>
                  {tr('用浏览器打印', 'Print from the browser')}
                </button>
              </p>
            )}
            {notes && (
              <p>
                <button type="button" className="link" onClick={notesJson}>
                  {tr('导出音符数据（JSON，给程序用）', 'Export the notes as JSON')}
                </button>
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
