import { useEffect, useRef } from 'react';
import type { Calibration, LiveState } from '../../../core/contracts.ts';
import { cssVar, useThemeVersion, useWidth } from '../hooks.ts';
import { litColor } from '../overlay.ts';
import { LitHistory } from '../roll.ts';

const ROLL_H = 132;
const STRIP_H = 34;
const GAP = 4;
const ROW_H = 2;

export function LiveRoll(props: { calibration: Calibration | null; live: LiveState | null; clustered: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const history = useRef(new LitHistory(Math.ceil(ROLL_H / ROW_H)));
  const width = useWidth(box);
  const theme = useThemeVersion();
  const { calibration: cal, live, clustered } = props;
  const color = (v: number) => litColor(v, clustered);

  useEffect(() => {
    if (live && cal && live.lit.length === cal.keys.length) history.current.push(live.lit);
  }, [live, cal]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !width) return;
    const height = ROLL_H + GAP + STRIP_H;
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = cssVar(c, '--roll-bg');
    ctx.fillRect(0, 0, width, ROLL_H);
    ctx.clearRect(0, ROLL_H, width, GAP + STRIP_H);
    if (!cal) return;
    const kb = cal.keyboard;
    const xs = (x: number) => ((x - kb.x) / kb.w) * width;
    const black = cssVar(c, '--key-black');
    const white = cssVar(c, '--key-white');
    const line = cssVar(c, '--key-line');

    ctx.fillStyle = cssVar(c, '--roll-lane');
    for (const k of cal.keys) if (k.black) ctx.fillRect(xs(k.x0), 0, xs(k.x1) - xs(k.x0), ROLL_H);
    ctx.fillStyle = cssVar(c, '--roll-grid');
    for (const k of cal.keys) if (k.midi % 12 === 0) ctx.fillRect(Math.round(xs(k.x0)), 0, 1, ROLL_H);

    const h = history.current;
    for (const pass of [false, true]) {
      for (let age = 0; age < h.size; age++) {
        const row = h.row(age);
        if (!row) continue;
        const y = ROLL_H - (age + 1) * ROW_H;
        for (let i = 0; i < row.length; i++) {
          const k = cal.keys[i];
          if (!row[i] || k.black !== pass) continue;
          ctx.fillStyle = color(row[i]);
          const x0 = xs(k.x0) + (pass ? 0 : 1);
          ctx.fillRect(x0, y, Math.max(1, xs(k.x1) - x0 - (pass ? 0 : 1)), ROW_H);
        }
      }
    }

    const top = ROLL_H + GAP;
    const lit = live && live.lit.length === cal.keys.length ? live.lit : null;
    for (let i = 0; i < cal.keys.length; i++) {
      const k = cal.keys[i];
      if (k.black) continue;
      ctx.fillStyle = lit?.[i] ? color(lit[i]) : white;
      ctx.fillRect(xs(k.x0), top, xs(k.x1) - xs(k.x0), STRIP_H);
      ctx.fillStyle = line;
      ctx.fillRect(Math.round(xs(k.x0)), top, 1, STRIP_H);
    }
    for (let i = 0; i < cal.keys.length; i++) {
      const k = cal.keys[i];
      if (!k.black) continue;
      ctx.fillStyle = lit?.[i] ? color(lit[i]) : black;
      ctx.fillRect(xs(k.x0), top, xs(k.x1) - xs(k.x0), Math.round(STRIP_H * 0.62));
    }
    ctx.strokeStyle = line;
    ctx.strokeRect(0.5, top + 0.5, width - 1, STRIP_H - 1);
  }, [width, cal, live, theme, clustered]);

  return (
    <div ref={box} className="roll">
      <canvas ref={canvas} style={{ width: `${width}px`, height: `${ROLL_H + GAP + STRIP_H}px` }} aria-label="实时检测到的琴键" role="img" />
    </div>
  );
}
