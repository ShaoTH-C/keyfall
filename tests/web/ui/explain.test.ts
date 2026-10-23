import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { explainWarning, TEMPO_ASSUMED, warningItems } from '../../../src/web/ui/explain.ts';

const root = path.resolve(import.meta.dirname, '../../..');
const SITE = /\b(?:\w+\.)?warnings\.push\(|\bw\.push\(|\bthis\.notes\.push\(|\bdropPipeline\(|\bwarning:\s*(?=[`'"])/g;
// built from variables, the scanner cannot see them
const BY_HAND = ['only one hand colour found; staves split by pitch', 'left-hand notes sit above the right hand; staves split by pitch'];
const LATIN_OK = new Set(['midi', 'musicxml', 'mxl', 'pdf', 'flv', 'coda', 'segno', 'webcodecs']);

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

function quoted(src: string, i: number): number {
  let j = i + 1;
  while (src[j] !== src[i]) j += src[j] === '\\' ? 2 : 1;
  return j;
}

function template(src: string, i: number): { text: string; end: number } {
  let text = '';
  let j = i + 1;
  while (src[j] !== '`') {
    if (src[j] === '$' && src[j + 1] === '{') {
      j = expression(src, j + 2);
      text += '2';
    } else text += src[j++];
  }
  return { text, end: j };
}

function expression(src: string, i: number): number {
  let depth = 1;
  let j = i;
  for (; depth; j++) {
    const c = src[j];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === "'" || c === '"') j = quoted(src, j);
    else if (c === '`') j = template(src, j).end;
  }
  return j;
}

function callLiterals(src: string, i: number): string[] {
  const out: string[] = [];
  let depth = 1;
  for (let j = i; depth; j++) {
    const c = src[j];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === "'" || c === '"') {
      const end = quoted(src, j);
      out.push(src.slice(j + 1, end));
      j = end;
    } else if (c === '`') {
      const t = template(src, j);
      out.push(t.text);
      j = t.end;
    }
  }
  return out;
}

function engineWarnings(): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const dirs = ['src/core', 'src/web/worker', 'src/web/audio'].map((d) => path.join(root, d)).filter((d) => fs.existsSync(d));
  for (const f of dirs.flatMap(sources)) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(SITE)) {
      const at = m.index + m[0].length;
      const texts = m[0].endsWith('(') ? callLiterals(src, at) : [src[at] === '`' ? template(src, at).text : src.slice(at + 1, quoted(src, at))];
      for (const text of texts) out.push({ file: path.relative(root, f).replaceAll('\\', '/'), text });
    }
  }
  return [...out, ...BY_HAND.map((text) => ({ file: '(by hand)', text }))];
}

const found = engineWarnings();

describe('engine warnings in Chinese', () => {
  it('finds the warnings of the engines and the worker, ternary arms and variables included', () => {
    expect(found.length).toBeGreaterThan(100);
    const texts = found.map((w) => w.text);
    expect(texts).toContain('audio: none of 2 chunks could be read');
    expect(texts).toContain('audio: no sound arrived');
    expect(texts).toContain('no time signature in the file: tempo and metre will be estimated');
    expect(texts).toContain('2 frames failed in analysis (first: 2)');
    expect(texts).toContain('keyboard moved; recalibrated');
  });

  it('has a Chinese sentence for every one', () => {
    expect(found.filter((w) => explainWarning(w.text) === w.text).map((w) => `${w.file}: ${w.text}`)).toEqual([]);
  });

  it('keeps no English in them beyond formats, products and score words', () => {
    const english = found
      .map((w) => ({ w, words: (explainWarning(w.text).match(/[A-Za-z]{3,}/g) ?? []).filter((x) => !LATIN_OK.has(x.toLowerCase())) }))
      .filter((x) => x.words.length)
      .map((x) => `${x.w.text} -> ${explainWarning(x.w.text)}`);
    expect(english).toEqual([]);
  });

  it('knows the assumed-tempo sentence of both importers, which the results page words itself', () => {
    expect(found.filter((w) => TEMPO_ASSUMED.test(w.text)).map((w) => w.file).sort()).toEqual(['src/core/import/midi.ts', 'src/core/import/musicxml.ts']);
  });

  it('keeps open the two that explain something missing from the score, and folds the diagnostics', () => {
    const [noTrack, coverage, ...folded] = warningItems([
      'audio: the file has no audio track; the score gets no dynamics',
      'loudness covers 40 % of the piece, dynamics written for that part',
      'slur 12-15 dropped: notes in different voices',
      'hairpin at 1920 dropped: more than 6 hairpins open',
      "22 notes started off the beat grid exactly where the same key's note ended: joined to it as one held note",
      '3 notes had no positive duration',
      '2 notes with an unknown onset were left out',
      'calibration preview failed: x',
      'audio: 4 chunks could not be read',
      '5 section starts found, the 4 clearest lettered',
      '7 overlapping slurs dropped',
      "the check reading could not be compared: 31 measures against the reading's 32",
    ]);
    expect(noTrack).toMatchObject({ text: '视频文件没有声音，谱上不写强弱。', fold: false });
    expect(coverage).toMatchObject({ text: '只有 40% 的段落有声音，强弱只写了这些地方。', fold: false });
    expect(folded.filter((i) => !i.fold).map((i) => i.title)).toEqual([]);
  });
});
