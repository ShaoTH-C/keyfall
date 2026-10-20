import { describe, expect, it } from 'vitest';
import { TPQ, type ChordSymbol, type ScoreModel } from '../../../../src/core/contracts.ts';
import { toMusicXml } from '../../../../src/core/notation/engrave/index.ts';
import { LAYOUT, renderPages } from '../../../../src/web/render/verovio.ts';
import type { VerovioToolkit } from '../../../../src/web/render/verovio.ts';
import { count, verovio } from './harness.ts';
import { EDGE, model, n } from './models.ts';

const toolkit = async () => (await verovio()) as unknown as VerovioToolkit & { renderToTimemap(o?: Record<string, unknown>): { qstamp: number; on?: string[] }[] };

const withChords = (m: ScoreModel): ScoreModel => {
  const bar = (m.timeSignature[0] * 4 * TPQ) / m.timeSignature[1];
  const harmony: ChordSymbol[] = [];
  for (let t = 0; t < m.measures * bar - m.pickupTicks; t += bar) harmony.push({ tick: t, root: { step: 'C', alter: 0 }, kind: 'major', confidence: 1 });
  return { ...m, harmony };
};

const textAt = (svg: string, cls: string) => [...svg.matchAll(new RegExp(`class="${cls}"[^>]*>\\s*<text x="(-?\\d+)" y="(-?\\d+)"`, 'g'))].map((x) => ({ x: Number(x[1]), y: Number(x[2]) }));

// in staff spaces, a chord symbol is under 2 tall
const clearance = (svg: string) => {
  const lines = /class="staff">\s*<path d="M-?\d+ (-?\d+) [^"]*"[^>]*\/>\s*<path d="M-?\d+ (-?\d+)/.exec(svg)!;
  const space = Number(lines[2]) - Number(lines[1]);
  return (textAt(svg, 'harm')[0].y - textAt(svg, 'tempo')[0].y) / space - 2;
};

describe('web renderer', () => {
  it('puts the bar-1 tempo above the chord symbol', async () => {
    const tk = await toolkit();
    const xml = toMusicXml(withChords(EDGE['f-sharp-major']()));
    const { svgs, log } = renderPages(tk, xml, { target: 'screen' });
    expect(log).toBe('');
    expect(clearance(svgs[0])).toBeGreaterThanOrEqual(0);
    tk.setOptions({ ...LAYOUT, svgViewBox: true });
    tk.loadData(xml);
    const plain = tk.renderToSVG(1);
    expect(textAt(plain, 'tempo')[0].y).toBeGreaterThan(textAt(plain, 'harm')[0].y);
  });

  it('raises the tempo mark further where high notes push the bar-1 chord symbol into it', async () => {
    const tk = await toolkit();
    const notes = [...['A5', 'C6', 'E6', 'A6'].map((p, k) => n(p, k / 2, 0.5)), n('G6', 2, 2), n('C5', 4, 4), n('A3', 0, 8)];
    const xml = toMusicXml(withChords(model({ notes })));
    tk.setOptions({ ...LAYOUT, svgViewBox: true, breaks: 'none' });
    tk.loadData(xml);
    const mei = tk.getMEI().replace('<scoreDef ', '<scoreDef tempo.dist="8" ');
    tk.setOptions({ ...LAYOUT, svgViewBox: true });
    tk.loadData(mei);
    const usual = tk.renderToSVG(1);
    expect(textAt(usual, 'tempo')[0].y).toBeGreaterThan(textAt(usual, 'harm')[0].y);
    for (const target of ['screen', 'print'] as const) {
      const { svgs, log } = renderPages(tk, xml, { target });
      expect(log).toBe('');
      expect(clearance(svgs[0]), target).toBeGreaterThanOrEqual(0);
    }
    const higher = toMusicXml(withChords(model({ notes: [n('C7', 0, 2), n('A6', 2, 2), n('C5', 4, 4), n('A3', 0, 8)] })));
    expect(clearance(renderPages(tk, higher, { target: 'screen' }).svgs[0])).toBeGreaterThanOrEqual(0);
  });

  it('keeps every element and onset through the MEI round trip', async () => {
    const tk = await toolkit();
    const tags = ['measure', 'note', 'rest', 'mRest', 'tie', 'slur', 'beam', 'tuplet', 'octave', 'tempo', 'harm', 'dynam', 'hairpin', 'pedal', 'reh', 'artic', 'arpeg', 'clef', 'keySig', 'sb'];
    for (const [name, make] of Object.entries(EDGE)) {
      const xml = toMusicXml(withChords(make()));
      tk.setOptions({ ...LAYOUT, svgViewBox: true, breaks: xml.includes('new-system="yes"') ? 'line' : 'auto' });
      tk.loadData(xml);
      const direct = tk.getMEI();
      const before = JSON.stringify(tk.renderToTimemap({ includeRests: true }));
      tk.getLog();
      const { log } = renderPages(tk, xml, { target: 'screen' });
      expect(log, name).toBe('');
      const trip = tk.getMEI();
      for (const tag of tags) expect(count(trip, tag), `${name} ${tag}`).toBe(count(direct, tag));
      expect(JSON.stringify(tk.renderToTimemap({ includeRests: true })), name).toBe(before);
    }
  });

  it('lays systems out where the engraver broke them', async () => {
    const tk = await toolkit();
    const notes = [
      ...Array.from({ length: 96 }, (_, k) => n(['C5', 'E5', 'G5', 'E5'][k % 4], k / 2, 0.5)),
      ...Array.from({ length: 48 }, (_, k) => n(['C3', 'G3'][k % 2], k, 1)),
    ];
    for (const m of [model({ notes }), withChords(model({ notes }))]) {
      const { svgs, log } = renderPages(tk, toMusicXml(m), { target: 'print' });
      expect(log).toBe('');
      const starts = svgs.flatMap((svg) => svg.split('class="system"').slice(1).map((s) => /<g id="(m\d+)" class="measure"/.exec(s)?.[1]));
      expect(starts).toEqual(['m1', 'm5', 'm9']);
    }
  });

  it('draws 8va and 8vb', async () => {
    const tk = await toolkit();
    const { svgs } = renderPages(tk, toMusicXml(EDGE.ottava()), { target: 'screen' });
    // SMuFL ottavaAlta, ottavaBassaVb
    expect(svgs[0]).toContain('#E511');
    expect(svgs[0]).toContain('#E51C');
  });
});
