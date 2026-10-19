import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ARRANGE_RULES } from '../../../src/core/contracts.ts';
import type { ArrangeEdit, ArrangementReport, UserEdit } from '../../../src/core/contracts.ts';
import {
  autoOmitted,
  barLabel,
  barsText,
  countText,
  diffMarks,
  difficultyName,
  flagNotes,
  isEdited,
  keyAdvice,
  levelHint,
  TRANSPOSE_STEPS,
  isPlain,
  isSimplified,
  movedTo,
  noteIdOf,
  NO_HISTORY,
  octaveOf,
  omitNote,
  omitState,
  PLAIN,
  plainOf,
  reasonCounts,
  record,
  restoreNote,
  sameArrange,
  shiftOctave,
  switchHand,
  tally,
  toArrangeOptions,
  transposeFifths,
  transposeText,
  userCounts,
  variantSuffix,
} from '../../../src/web/ui/arrange.ts';
import { fromHints, isUncorrected, NO_CORRECTIONS, toScoreOptions } from '../../../src/web/ui/corrections.ts';
import { explainError, explainWarning } from '../../../src/web/ui/explain.ts';
import { isScoreFile, readScore } from '../../../src/web/ui/session.ts';
import { keyName, spellingText } from '../../../src/web/ui/music.ts';
import { poorTitle, scoreTitle } from '../../../src/web/ui/title.ts';

const report = (edits: ArrangeEdit[], omitted: number[]) => ({ edits, omitted }) as unknown as ArrangementReport;

describe('note ids on the rendered score', () => {
  it.each([
    ['n5', 5],
    ['n59-2', 59],
    ['n12x2', 12],
    ['n7-3x2', 7],
    ['r1', null],
    ['m3', null],
    ['n', null],
    ['aavnt97', null],
  ])('%s', (id, want) => {
    expect(noteIdOf(id)).toBe(want);
  });
});

describe('manual edits', () => {
  it('a click omits once; omitting again changes nothing', () => {
    const u = omitNote([], 4);
    expect(u).toEqual([{ id: 4, op: 'omit' }]);
    expect(omitNote(u, 4)).toBe(u);
  });

  it('restoring a manual omit takes it back instead of stacking a restore', () => {
    expect(restoreNote(omitNote([], 4), 4, false)).toEqual([]);
  });

  it('restoring a note the arranger dropped as well writes a restore', () => {
    expect(restoreNote(omitNote([], 4), 4, true)).toEqual([{ id: 4, op: 'restore' }]);
    expect(restoreNote([], 9, true)).toEqual([{ id: 9, op: 'restore' }]);
  });

  it('omitting a restored note replaces the restore; the last edit of a kind wins', () => {
    const u = omitNote(restoreNote([], 9, true), 9);
    expect(u).toEqual([{ id: 9, op: 'omit' }]);
    expect(omitState(u, 9)).toBe('omit');
    expect(omitState(u, 1)).toBeNull();
  });

  it('octaves stay within one octave either way and go away at zero', () => {
    let u: UserEdit[] = shiftOctave([], 3, 1);
    expect(octaveOf(u, 3)).toBe(12);
    expect(shiftOctave(u, 3, 1)).toBe(u);
    u = shiftOctave(u, 3, -1);
    expect(u).toEqual([]);
    expect(octaveOf(shiftOctave(shiftOctave([], 3, -1), 3, 1), 3)).toBe(0);
  });

  it('switching hands moves to the other staff and back', () => {
    const u = switchHand([], 8, 1);
    expect(movedTo(u, 8)).toBe(2);
    expect(switchHand(u, 8, 2)).toEqual([]);
  });

  it('kinds are independent: an octave edit keeps the omit', () => {
    const u = shiftOctave(omitNote([], 2), 2, 1);
    expect(omitState(u, 2)).toBe('omit');
    expect(octaveOf(u, 2)).toBe(12);
  });

  it('counts manual omits, restores and changed notes', () => {
    const u: UserEdit[] = [
      { id: 1, op: 'omit' },
      { id: 2, op: 'omit' },
      { id: 3, op: 'restore' },
      { id: 4, op: 'octave', value: 12 },
      { id: 4, op: 'move', value: 2 },
    ];
    expect(userCounts(u)).toEqual({ omitted: 2, restored: 1, changed: 1 });
    expect(countText(2, 1)).toBe('手动删了 2 个、恢复 1 个');
    expect(countText(0, 0)).toBe('没有手动修改');
  });

  it('tells automatic omits from manual ones', () => {
    const r = report(
      [
        { id: 1, op: 'omit', reason: 'chord' },
        { id: 2, op: 'omit', reason: 'user' },
      ],
      [1, 2],
    );
    expect(autoOmitted(r, 1)).toBe(true);
    expect(autoOmitted(r, 2)).toBe(false);
    expect(autoOmitted(undefined, 1)).toBe(false);
  });
});

describe('arrange options', () => {
  it('sends only what differs from the defaults', () => {
    expect(toArrangeOptions(PLAIN)).toEqual({ level: 0 });
    expect(toArrangeOptions({ ...PLAIN, handSize: 'small' })).toEqual({ level: 0, settings: { handSize: 'small' } });
    const a = { ...PLAIN, level: 3 as const, transpose: -2, rules: { ...DEFAULT_ARRANGE_RULES, passing: false }, user: [{ id: 1, op: 'omit' as const }] };
    expect(toArrangeOptions(a)).toEqual({ level: 3, transpose: -2, rules: { passing: false }, user: [{ id: 1, op: 'omit' }] });
  });

  it('knows a simplified and a plain state; 全部还原 keeps the preferences', () => {
    expect(isPlain(PLAIN)).toBe(true);
    expect(isPlain({ ...PLAIN, chords: 'off', handSize: 'large' })).toBe(true);
    expect(plainOf({ ...PLAIN, level: 3, chords: 'off', handSize: 'small', user: [{ id: 1, op: 'omit' }] })).toEqual({ ...PLAIN, chords: 'off', handSize: 'small' });
    const moved = { ...PLAIN, transpose: 1 };
    expect(isPlain(moved)).toBe(false);
    expect(isSimplified(moved)).toBe(false);
    expect(isSimplified({ level: 0, user: [{ id: 1, op: 'omit' }] })).toBe(true);
  });

  it('sees a click on the active option as no change', () => {
    const a = { ...PLAIN, level: 2 as const, user: omitNote([], 1) };
    expect(sameArrange(a, { ...a, level: 2 })).toBe(true);
    expect(sameArrange(a, { ...a, user: omitNote(a.user, 1) })).toBe(true);
    expect(sameArrange(a, { ...a, user: omitNote(a.user, 2) })).toBe(false);
    expect(sameArrange(a, { ...a, rules: { ...a.rules, chords: false } })).toBe(false);
  });

  it('names downloads after what was changed', () => {
    const cut = report([{ id: 1, op: 'omit', reason: 'chord' }], [1]);
    expect(variantSuffix(0, undefined)).toBe('');
    expect(variantSuffix(0, cut)).toBe('（简化）');
    expect(variantSuffix(-3, report([], []))).toBe('（移调 -3）');
    expect(variantSuffix(2, cut)).toBe('（简化，移调 +2）');
  });

  it('does not call a score simplified when the arranger changed nothing', () => {
    expect(variantSuffix(0, report([], []))).toBe('');
    expect(variantSuffix(1, undefined)).toBe('（移调 +1）');
    expect(isEdited(report([{ id: 2, op: 'octave', value: 12, reason: 'user' }], []))).toBe(true);
    expect(isEdited(report([], []))).toBe(false);
  });

  it('keeps at most 200 undo steps and clears redo on a change', () => {
    let h = NO_HISTORY;
    for (let i = 0; i < 250; i++) h = record(h, { ...PLAIN, transpose: i % 12 });
    expect(h.past).toHaveLength(200);
    expect(record({ past: [], future: [PLAIN] }, PLAIN).future).toEqual([]);
  });
});

describe('report wording', () => {
  it('names difficulty levels 1..5', () => {
    expect([1, 2, 3, 4, 5].map((l) => difficultyName(l as 1 | 2 | 3 | 4 | 5))).toEqual(['入门', '初级', '中级', '高级', '专业']);
  });

  it('counts edits per reason, omitted and changed notes apart', () => {
    const edits: ArrangeEdit[] = [
      { id: 1, op: 'omit', reason: 'doubling' },
      { id: 2, op: 'omit', reason: 'doubling' },
      { id: 3, op: 'octave', value: -12, reason: 'span' },
      { id: 4, op: 'omit', reason: 'user' },
      { id: 4, op: 'omit', reason: 'user' },
    ];
    expect(reasonCounts(edits)).toEqual([
      { reason: 'doubling', label: '八度叠加', omitted: 2, changed: 0 },
      { reason: 'span', label: '跨度', omitted: 0, changed: 1 },
      { reason: 'user', label: '手动', omitted: 1, changed: 0 },
    ]);
  });

  it('tallies omitted against all notes, and changes of notes that stayed', () => {
    const r = report(
      [
        { id: 1, op: 'omit', reason: 'chord' },
        { id: 2, op: 'octave', value: 12, reason: 'span' },
        { id: 1, op: 'octave', value: 12, reason: 'user' },
      ],
      [1],
    );
    expect(tally(r, 9)).toEqual({ omitted: 1, changed: 1, percent: 10 });
  });

  it('labels bars from the pickup', () => {
    expect(barLabel(0, true)).toBe('弱起小节');
    expect(barLabel(1, true)).toBe('第 1 小节');
    expect(barLabel(0, false)).toBe('第 1 小节');
  });
});

describe('grey view marks', () => {
  const r = report(
    [
      { id: 1, op: 'omit', reason: 'chord' },
      { id: 2, op: 'extend', value: 960, reason: 'accompaniment' },
      { id: 3, op: 'omit', reason: 'user' },
      { id: 4, op: 'octave', value: 12, reason: 'user' },
      { id: 5, op: 'retime', value: 0, reason: 'accompaniment' },
    ],
    [1, 3],
  );
  const scored: UserEdit[] = [
    { id: 3, op: 'omit' },
    { id: 4, op: 'octave', value: 12 },
  ];

  it('take the report as it is while nothing changed since', () => {
    const m = diffMarks(r, scored, scored);
    expect([...m.omitted].sort()).toEqual([1, 3]);
    expect([...m.changed].sort()).toEqual([2, 4, 5]);
  });

  it('show new manual edits at once and take back undone ones', () => {
    const now: UserEdit[] = [
      { id: 1, op: 'restore' },
      { id: 2, op: 'omit' },
    ];
    const m = diffMarks(r, now, scored);
    expect([...m.omitted].sort()).toEqual([2]);
    expect([...m.changed].sort()).toEqual([5]);
  });

  it('a manual omit taken back leaves an automatic omit in place', () => {
    const both = report([{ id: 7, op: 'omit', reason: 'doubling' }], [7]);
    expect(diffMarks(both, [], [{ id: 7, op: 'omit' }]).omitted.has(7)).toBe(true);
  });
});

describe('difficulty flags', () => {
  it('group bars per code in a fixed order, named for the level, and keep piece-wide flags without bars', () => {
    const notes = flagNotes(
      [
        { bar: 7, code: 'pulse-gap' },
        { bar: 2, code: 'melody-exceeds-level' },
        { bar: 2, code: 'pulse-gap' },
        { bar: 2, code: 'pulse-gap' },
        { bar: 0, code: 'tempo-unknown' },
      ],
      '入门',
    );
    expect(notes).toEqual([
      { code: 'melody-exceeds-level', text: '旋律本身就比入门难，没有动', bars: [2] },
      { code: 'pulse-gap', text: '这小节有一拍两手都休止', bars: [2, 7] },
      { code: 'tempo-unknown', text: '没有速度，快慢是估的', bars: [] },
    ]);
    expect(flagNotes([{ bar: 1, code: 'range' }], '初级')[0].text).toBe('有音超出初级的音域，没有动');
    expect(flagNotes(undefined, '入门')).toEqual([]);
  });

  it('name bars like the score does, from the pickup', () => {
    expect(barsText([0, 3], true)).toBe('弱起、第 3 小节');
    expect(barsText([0], true)).toBe('弱起');
    expect(barsText([0, 3], false)).toBe('第 1、4 小节');
    expect(barsText([1, 2, 3, 4], false, 2)).toBe('第 2、3 小节等 4 处');
  });

  it('says which targets would take notes out', () => {
    expect(levelHint(3)).toBe('现在是中级；选初级或入门才会删音。');
    expect(levelHint(2)).toBe('现在是初级；选入门才会删音。');
    expect(levelHint(5)).toBe('现在是专业；选高级、中级、初级或入门才会删音。');
    expect(levelHint(1)).toBe('现在是入门，已经是最低的一档。');
  });
});

describe('key advice', () => {
  const fSharp = { fifths: 6, mode: 'major' as const };

  it('suggests the nearest step with the fewest accidentals when the key is too hard for the level', () => {
    expect(keyAdvice(fSharp, 0, 4)).toEqual({ limit: 1, current: 6, semis: -1, fifths: -1 });
    expect(keyAdvice(fSharp, 0, 2)).toEqual({ limit: 4, current: 6, semis: -1, fifths: -1 });
  });

  it('says nothing at 原样 and 高级, for an easy key, or when the best step is already taken', () => {
    expect(keyAdvice(fSharp, 0, 0)).toBeNull();
    expect(keyAdvice(fSharp, 0, 1)).toBeNull();
    expect(keyAdvice({ fifths: 1, mode: 'major' }, 0, 4)).toBeNull();
    expect(keyAdvice(fSharp, -1, 4)).toBeNull();
  });

  it('offers two semitones either way', () => {
    expect(TRANSPOSE_STEPS).toEqual([-2, -1, 0, 1, 2]);
  });
});

describe('transposition', () => {
  it.each([
    [0, 2, 'major', 2],
    [0, 1, 'major', -5],
    [6, 1, 'major', 1],
    [6, -1, 'major', -1],
    [0, 6, 'major', 6],
    [0, 6, 'minor', -6],
    [-3, 0, 'minor', -3],
    [4, -12, 'major', 4],
    [-6, 0, 'major', -6],
    [7, 0, 'major', 7],
    [-7, 0, 'major', -7],
    [6, 0, 'minor', 6],
    [-7, 12, 'minor', -7],
  ] as const)('%i fifths, %i semitones (%s) -> %i', (f, t, mode, want) => {
    expect(transposeFifths(f, t, mode)).toBe(want);
  });

  it('names the step and the key it lands on', () => {
    expect(transposeText(0)).toBe('不移调');
    expect(transposeText(-2)).toBe('降 2 个半音');
    expect(keyName(transposeFifths(6, 1, 'major'), 'major')).toBe('G 大调');
  });

  it('sends a forced key as the home key (the engine moves it with the transposition), and writes chord symbols only when off', () => {
    const c = { ...NO_CORRECTIONS, key: { fifths: 6, mode: 'major' as const } };
    expect(toScoreOptions('x', c).keyFifths).toBe(6);
    const gFlat = { ...NO_CORRECTIONS, key: { fifths: -6, mode: 'major' as const } };
    expect(toScoreOptions('x', gFlat).keyFifths).toBe(-6);
    expect(transposeFifths(-6, 0, 'major')).toBe(-6);
    expect(toScoreOptions('x', NO_CORRECTIONS, { chords: 'off' }).chordSymbols).toBe('off');
    expect(toScoreOptions('x', NO_CORRECTIONS, { chords: 'auto' })).toEqual({ title: 'x' });
  });
});

describe('imported file hints', () => {
  it('forces the key the importer hinted', () => {
    expect(fromHints({ hands: 'staves', warnings: [], keyFifths: 0, mode: 'major' }, true).key).toEqual({ fifths: 0, mode: 'major' });
    expect(fromHints({ hands: 'tracks', warnings: [], keyFifths: -3, mode: 'minor' }, false).key).toEqual({ fifths: -3, mode: 'minor' });
    expect(fromHints({ hands: 'tracks', warnings: [] }, true).key).toBeUndefined();
  });

  it('uses the metre only when the rhythm engine runs', () => {
    expect(fromHints({ hands: 'none', warnings: [], timeSignature: [3, 4] }, true).timeSignature).toBeUndefined();
    expect(fromHints({ hands: 'none', warnings: [], timeSignature: [3, 4] }, false).timeSignature).toEqual([3, 4]);
  });

  it('全部还原 compares against the file’s corrections', () => {
    const base = fromHints({ hands: 'none', warnings: [], keyFifths: 2 }, true);
    expect(isUncorrected(base, base)).toBe(true);
    expect(isUncorrected(NO_CORRECTIONS, base)).toBe(false);
  });

  it('prefers the file’s own title over a generic file name', () => {
    expect(poorTitle('Track 1')).toBe(true);
    expect(poorTitle('untitled_score-03')).toBe(true);
    expect(poorTitle('')).toBe(true);
    expect(poorTitle('梨落')).toBe(false);
    expect(scoreTitle('track01.mid', '梨落')).toBe('梨落');
    expect(scoreTitle('New Score 3.mxl', 'Piano')).toBe('New Score 3');
    expect(scoreTitle('Gurenge.musicxml', 'Untitled score')).toBe('Gurenge');
    expect(scoreTitle('001.mid')).toBe('001');
  });

  const fixture = (name: string, as = name) => new File([fs.readFileSync(new URL(`../../../src/web/ui/dev/${name}`, import.meta.url))], as);

  it('opens a MusicXML file with its grid, title and key', async () => {
    const parsed = await readScore(fixture('demo.musicxml', 'score.musicxml'));
    expect(parsed.format).toBe('musicxml');
    expect(parsed.source.notes).toHaveLength(527);
    expect(parsed.source.rhythm).toBeDefined();
    expect(fromHints(parsed.hints, true).key).toEqual({ fifths: 6, mode: 'major' });
    expect(scoreTitle('score.musicxml', parsed.hints.title)).toBe('演示曲');
  });

  it('a MIDI file without a time signature goes through the rhythm engine', async () => {
    const parsed = await readScore(fixture('demo.mid'));
    expect(parsed.format).toBe('midi');
    expect(parsed.source.rhythm).toBeUndefined();
    expect(parsed.hints.warnings.map(explainWarning)).toEqual(['文件里没有拍号，速度和拍号是重新估计的。']);
    expect(isScoreFile(fixture('demo.mid', 'x.MID'))).toBe(true);
    expect(isScoreFile(new File([], 'x.mp4', { type: 'video/mp4' }))).toBe(false);
  });

  it('says importer errors and warnings in Chinese', () => {
    expect(explainError('notes.txt is not a MIDI or MusicXML file (.mid, .musicxml, .xml, .mxl)')).toContain('不是 MIDI 或 MusicXML');
    expect(explainError('the MIDI file holds only percussion')).toBe('这个 MIDI 文件里只有打击乐。');
    expect(explainWarning("62% of onsets lie on the file's beat grid: tempo and metre will be estimated")).toBe('只有 62% 的音落在文件的节拍网格上，速度和拍号是重新估计的。');
    expect(explainWarning('3 grace notes skipped')).toBe('跳过了 3 个倚音。');
    expect(explainWarning('no tempo marking: 120 bpm assumed')).toBe('文件里没有速度，按 ♩ = 120。');
  });

  it('words the importer’s repeat, jump and hand warnings', () => {
    expect(explainWarning('repeats expanded: 3')).toBe('反复记号展开了 3 次。');
    expect(explainWarning('D.C./D.S. jumps followed: 1')).toBe('按 D.C. / D.S. 跳回了 1 次。');
    expect(explainWarning('2 D.S./To Coda jumps without a segno or coda not followed')).toBe('2 处 D.S. / To Coda 找不到 segno 或 coda 记号，没有跳。');
    expect(explainWarning('the repeat structure could not be expanded: the music is read once, as written')).toBe('反复结构展开不了，按谱面顺序读一遍。');
    expect(explainWarning('D.C./D.S. written only as text: not followed')).toBe('D.C. / D.S. 只写成了文字，没有照做。');
    expect(explainWarning('12 notes without a hand in the file split at middle C')).toBe('12 个音文件里没分左右手，按中央 C 分开。');
  });

  it('every warning the importer writes has a Chinese wording', async () => {
    const dir = new URL('../../../src/core/import/', import.meta.url);
    const sources = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(new URL(f, dir), 'utf8'));
    const texts = sources.flatMap((src) => [...src.matchAll(/warnings\.push\(\s*(['`])((?:(?!\1).)+)\1/g)].map((m) => m[2]));
    expect(texts.length).toBeGreaterThan(30);
    const samples = texts.map((t) => t.replace(/\$\{[^}]*\}/g, '2'));
    expect(samples.filter((t) => explainWarning(t) === t)).toEqual([]);
  });

  it('spells note names for the note menu', () => {
    expect(spellingText({ step: 'F', alter: 1, octave: 4 })).toBe('F♯4');
    expect(spellingText({ step: 'B', alter: -1, octave: 2 })).toBe('B♭2');
  });
});
