import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useWidth } from '../hooks.ts';

const ZOOMS = [50, 67, 80, 100, 125, 150, 200];
// A4 width at 96 dpi
const PAGE_PX = 794;
const GUTTER = 32;
const FIT_MAX_PX = 1100;

export type Zoom = number | 'fit';

export function ScorePages(props: { svgs: string[] | null; busy: boolean; placeholder: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const fitPx = Math.max(320, Math.min(width - GUTTER, FIT_MAX_PX));
  const pagePx = zoom === 'fit' ? fitPx : Math.round((PAGE_PX * zoom) / 100);
  const percent = Math.round((pagePx / PAGE_PX) * 100);
  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? ZOOMS.find((z) => z > percent + 1) : [...ZOOMS].reverse().find((z) => z < percent - 1);
    if (next) setZoom(next);
  };
  const n = props.svgs?.length ?? 0;

  return (
    <div className="score">
      <div className="score-bar">
        <span className="score-count">{n ? `共 ${n} 页` : ' '}</span>
        <div className="zoom" role="group" aria-label="缩放">
          <button type="button" className="btn small" onClick={() => step(-1)} disabled={percent <= ZOOMS[0]} aria-label="缩小">
            −
          </button>
          <span className="zoom-value">{percent}%</span>
          <button type="button" className="btn small" onClick={() => step(1)} disabled={percent >= ZOOMS[ZOOMS.length - 1]} aria-label="放大">
            +
          </button>
          <button type="button" className={`btn small${zoom === 'fit' ? ' on' : ''}`} onClick={() => setZoom('fit')}>
            适合宽度
          </button>
        </div>
      </div>
      <div ref={box} className={`pages${props.busy ? ' busy' : ''}`}>
        {props.busy && <div className="busy-bar" aria-hidden="true" />}
        {props.svgs
          ? props.svgs.map((svg, i) => (
              <figure key={i} className="page-wrap" style={{ width: `${pagePx}px` }}>
                {/* our own Verovio SVG, text in it is XML-escaped */}
                <div className="page" dangerouslySetInnerHTML={{ __html: svg }} />
                <figcaption>
                  第 {i + 1} / {n} 页
                </figcaption>
              </figure>
            ))
          : props.placeholder}
      </div>
    </div>
  );
}
