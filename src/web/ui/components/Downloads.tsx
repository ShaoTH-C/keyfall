import { useRef, useState } from 'react';
import type { ScoreResult, VisionResult } from '../../../core/contracts.ts';
import { toRawMidi } from '../../../core/midi/index.ts';
import { toMxl } from '../../../core/notation/engrave/mxl.ts';
import type { RenderClient } from '../../render/client.ts';
import type { SourceInfo } from '../../protocol.ts';
import { compactJson, MIME, saveFile } from '../download.ts';
import { canQueryFonts } from '../fonts.ts';
import type { FontQuery } from '../fonts.ts';
import { exportPdf } from '../pdfExport.ts';
import { printPages } from '../print.ts';
import { fileStem } from '../title.ts';

type PdfState =
  | { s: 'idle' }
  | { s: 'working'; what: string }
  | { s: 'done'; warnings: string[] }
  | { s: 'fallback'; why: string }
  | { s: 'failed'; message: string };

function Item(props: { title: string; sub: string; onClick: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <button type="button" className={`dl${props.primary ? ' primary' : ''}`} disabled={props.disabled} onClick={props.onClick}>
      <span className="dl-title">{props.title}</span>
      <span className="dl-sub">{props.sub}</span>
    </button>
  );
}

export function Downloads(props: {
  title: string;
  source: SourceInfo | null;
  score: ScoreResult | null;
  vision: VisionResult | null;
  renderer: RenderClient | null;
  busy: boolean;
}) {
  const [pdf, setPdf] = useState<PdfState>({ s: 'idle' });
  const fontCache = useRef<{ fonts: FontQuery | null }>({ fonts: null });
  const { score, vision, renderer } = props;
  const stem = fileStem(props.title);
  const ready = !!score && !props.busy;
  const rawReady = !props.busy && (!!score || !!vision?.notes.length);
  const rawMidi = () => {
    const bytes = score ? score.midiRaw : vision ? toRawMidi(vision.notes, props.title) : null;
    if (bytes) saveFile(bytes, `${stem}（原始时值）.mid`, MIME.midi);
  };

  const printFallback = async () => {
    if (!score || !renderer) return;
    setPdf({ s: 'working', what: '正在准备打印页面…' });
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
    if (!vision) return;
    const doc = {
      format: 'keyfall-notes',
      version: 1,
      title: props.title,
      source: props.source,
      exported: new Date().toISOString(),
      summary: score?.summary ?? null,
      vision,
    };
    saveFile(compactJson(doc), `${stem}.notes.json`, MIME.json);
  };

  return (
    <section className="card downloads" aria-labelledby="dl-title">
      <h2 id="dl-title">下载</h2>
      <div className="dl-grid">
        <Item primary title="PDF" sub="A4 乐谱，可直接打印" disabled={!ready || pdf.s === 'working'} onClick={onPdf} />
        <Item title="MusicXML" sub="MuseScore、Finale、Dorico 可打开" disabled={!ready} onClick={() => score && saveFile(score.musicxml, `${stem}.musicxml`, MIME.musicxml)} />
        <Item title="MXL" sub="压缩的 MusicXML" disabled={!ready} onClick={() => score && saveFile(toMxl(score.musicxml), `${stem}.mxl`, MIME.mxl)} />
        <Item title="MIDI（乐谱）" sub="按小节和拍子对齐" disabled={!ready} onClick={() => score && saveFile(score.midi, `${stem}.mid`, MIME.midi)} />
        <Item title="MIDI（原始时值）" sub="保留视频里的实际时间" disabled={!rawReady} onClick={rawMidi} />
        <Item title="音符数据" sub="JSON：每个音的音高、时间、手" disabled={!vision} onClick={notesJson} />
      </div>
      {pdf.s === 'working' && <p className="hint">{pdf.what}</p>}
      {pdf.s === 'done' && <p className="hint ok">PDF 已生成。{pdf.warnings.length ? `转换时有 ${pdf.warnings.length} 条警告：${pdf.warnings[0]}` : ''}</p>}
      {pdf.s === 'failed' && <p className="hint warn">PDF 生成失败：{pdf.message}</p>}
      {pdf.s === 'fallback' && (
        <div className="fallback">
          <p>
            标题要嵌入字体才能写进 PDF，但{pdf.why}。可以改用浏览器打印：打印窗口里把目标选成「另存为 PDF」，标题会用系统字体。
          </p>
          <button type="button" className="btn" onClick={printFallback}>
            打印 / 另存为 PDF
          </button>
        </div>
      )}
      {pdf.s !== 'fallback' && (
        <p className="hint">
          {canQueryFonts() ? '中文标题的 PDF 会嵌入本机字体里用到的几个字，字体文件不会离开这台电脑。' : '这个浏览器不能读取本机字体，中文标题的 PDF 会改用打印。'}
          <button type="button" className="link" disabled={!ready} onClick={printFallback}>
            用浏览器打印
          </button>
        </p>
      )}
    </section>
  );
}
