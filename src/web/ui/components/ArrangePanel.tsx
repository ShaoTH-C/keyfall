import type { DifficultyReport, EditReason, ScoreResult } from '../../../core/contracts.ts';
import { gradeBand, gradeName, gradeText } from '../../../core/arrange/grades.ts';
import {
  barLabel,
  barsText,
  countText,
  difficultyName,
  flagNotes,
  HAND_SIZES,
  isPlain,
  isSimplified,
  keyAdvice,
  levelHint,
  LEVELS,
  plainOf,
  reasonCounts,
  RULES,
  sameArrange,
  tally,
  TRANSPOSE_STEPS,
  transposeFifths,
  transposeText,
  userCounts,
} from '../arrange.ts';
import type { ArrangeUi, FlagNote } from '../arrange.ts';
import { keyName, signatureText } from '../music.ts';
import { Row, Seg } from './controls.tsx';
import type { ScoreView } from './ScorePages.tsx';
import { tr } from '../../../core/lang.ts';

const MAX_COLUMNS = 154;
const FLAG_BARS = 3;

const VIEW_HINT: Record<ScoreView, string> = {
  simple: tr('删掉的音已经不在谱上。切到谱面上方的「对比」能看到它们（灰色），点一下可以恢复；蓝色是改过的音。右键（或 Shift+点击）可以移八度、换手。', 'Removed notes are gone from this view. "Compare" above the score shows them in grey, and a click puts one back; blue notes were changed. Right-click (or Shift+click) a note to move it by an octave or to the other hand.'),
  diff: tr('灰色是删掉的音，蓝色是改过的音。在谱上点一个音可以删掉或恢复，右键（或 Shift+点击）可以移八度、换手。', 'Grey notes were removed, blue ones changed. Click a note to remove it or put it back; right-click (or Shift+click) to move it by an octave or to the other hand.'),
  original: tr('原版不能改；切到「简化版」或「对比」再点音。', 'The original cannot be edited; switch to "Simplified" or "Compare" first.'),
};

export interface Column {
  from: number;
  to: number;
  v: number;
  flags: string[];
}

export function columns(perBar: number[], flags: FlagNote[]): Column[] {
  const k = Math.max(1, Math.ceil(perBar.length / MAX_COLUMNS));
  const notes = new Map<number, string[]>();
  for (const f of flags) for (const b of f.bars) notes.set(b, [...(notes.get(b) ?? []), f.text]);
  const out: Column[] = [];
  for (let i = 0; i < perBar.length; i += k) {
    const to = Math.min(perBar.length, i + k) - 1;
    let v = 0;
    const why: string[] = [];
    for (let b = i; b <= to; b++) {
      v = Math.max(v, perBar[b]);
      for (const t of notes.get(b) ?? []) if (!why.includes(t)) why.push(t);
    }
    out.push({ from: i, to, v: Math.max(0, Math.min(1, v)), flags: why });
  }
  return out;
}

export function hardFrom(perBar: number[]): number {
  if (!perBar.length) return Infinity;
  const s = [...perBar].sort((a, b) => b - a);
  return Math.max(1e-6, s[Math.max(0, Math.ceil(s.length * 0.1) - 1)]);
}

function Strip(props: { report: DifficultyReport; pickup: boolean; flags: FlagNote[]; onBar: (bar: number) => void }) {
  const bars = props.report.perBar;
  const hard = hardFrom(bars);
  const cols = columns(bars, props.flags);
  const num = (i: number) => (props.pickup ? i : i + 1);
  const name = (c: Column) =>
    c.from === c.to ? barLabel(c.from, props.pickup) : props.pickup && c.from === 0 ? tr(`弱起–第 ${num(c.to)} 小节`, `Pickup to bar ${num(c.to)}`) : tr(`第 ${num(c.from)}–${num(c.to)} 小节`, `Bars ${num(c.from)}–${num(c.to)}`);
  return (
    <div className="heat" role="group" aria-label={tr('每小节的难度', 'Difficulty by bar')}>
      {cols.map((c) => {
        const title = [`${name(c)}${tr('：', ': ')}${Math.round(c.v * 100)}`, ...c.flags].join(tr('，', ', '));
        return (
          <button
            key={c.from}
            type="button"
            className={`${c.v >= hard ? 'hard' : ''}${c.flags.length ? ' flag' : ''}`.trim() || undefined}
            title={title}
            aria-label={title}
            onClick={() => props.onBar(c.from)}
          >
            <i style={{ height: `${Math.max(1, Math.round(c.v * 100))}%` }} />
          </button>
        );
      })}
    </div>
  );
}

function transposeOption(semis: number): string {
  return semis === 0 ? tr('原调', 'Original key') : semis > 0 ? `+${semis}` : `−${-semis}`;
}

const bandOf = (r: DifficultyReport): DifficultyReport['level'] => (r.grade ? gradeBand(r.grade.rounded) : r.level);

function beforeText(before: DifficultyReport, shown: DifficultyReport): string | null {
  const band = bandOf(before) !== bandOf(shown) ? difficultyName(bandOf(before)) : '';
  const grade = before.grade && before.grade.rounded !== shown.grade?.rounded ? tr(`约 ${gradeName(before.grade.rounded)}`, `about ${gradeName(before.grade.rounded)}`) : '';
  if (!band && !grade) return null;
  return tr(`（原来${band}${band && grade ? '，' : ''}${grade}）`, ` (was ${band}${band && grade ? ', ' : ''}${grade})`);
}

export function ArrangePanel(props: {
  score: ScoreResult | null;
  scoredWith: ArrangeUi;
  arrange: ArrangeUi;
  view: ScoreView;
  busy: boolean;
  onChange: (a: ArrangeUi) => void;
  onBar: (bar: number) => void;
  focus: EditReason | null;
  onFocus: (r: EditReason | null) => void;
}) {
  const a = props.arrange;
  const s = props.score?.summary;
  const report = props.score?.arrangement;
  const set = (patch: Partial<ArrangeUi>) => props.onChange({ ...a, ...patch });
  const home = s ? { fifths: transposeFifths(s.keyFifths, -props.scoredWith.transpose, s.mode), mode: s.mode } : null;
  const pickup = (s?.pickupQuarters ?? 0) > 0;
  const rulesOff = RULES.filter((r) => !a.rules[r.key]).length;
  const simplified = isSimplified(props.scoredWith);
  const t = report && s ? tally(report, s.notes) : null;
  const reasons = report ? reasonCounts(report.edits) : [];
  const flags = flagNotes(report?.after.flags, LEVELS[props.scoredWith.level].label);
  const advice = home ? keyAdvice(home, a.transpose, a.level) : null;
  const shown = report ? (simplified ? report.after : report.before) : null;
  const gone = new Set(report?.omitted ?? []);
  const octaves = report ? new Set(report.edits.filter((e) => e.op === 'octave' && !gone.has(e.id)).map((e) => e.id)).size : 0;
  const others = t ? Math.max(0, t.changed - octaves) : 0;
  const n = userCounts(a.user);
  const working = props.busy && !sameArrange(a, props.scoredWith);
  const reset = !isPlain(a) && (
    <button type="button" className="btn ghost small" onClick={() => props.onChange(plainOf(a))}>
      {tr('全部还原', 'Reset all')}
    </button>
  );

  return (
    <div className="tab-body arrange">
      {working && <div className="busy-line" aria-hidden="true" />}
      {report && shown ? (
        <section className="difficulty">
          <div className="tab-head">
            <span className="label">{tr('难度', 'Difficulty')}</span>
            {reset}
          </div>
          <div className="difficulty-line">
            <strong title={tr(`内部难度分 ${Math.round(shown.score)}（0 最容易，100 最难）`, `Score ${Math.round(shown.score)} (0 easiest, 100 hardest)`)}>{difficultyName(bandOf(shown))}</strong>
            {shown.grade && <span className="score">{gradeText(shown.grade)}</span>}
            {simplified && beforeText(report.before, shown) && <span className="before">{beforeText(report.before, shown)}</span>}
          </div>
          <Strip report={shown} pickup={pickup} flags={flags} onBar={props.onBar} />
          <p className="caption">{tr('每小节的难度，点一下跳到那一小节；带横线的是超出目标难度的小节', 'Difficulty by bar, click to go there; a line on top marks bars above the target')}</p>
          {flags.length > 0 && (
            <div className="notice warn">
              <div className="flags">
                {flags.map((f) => (
                  <p key={f.code}>
                    {f.bars.length ? `${barsText(f.bars, pickup, FLAG_BARS)}${tr('：', ': ')}` : ''}
                    {f.text}
                  </p>
                ))}
              </div>
            </div>
          )}
          {shown.reasons.length > 0 && (
            <div className="reasons">
              {shown.reasons.slice(0, 3).map((r) => (
                <p key={r}>{r}</p>
              ))}
            </div>
          )}
        </section>
      ) : (
        <div className="tab-head">
          <p className="hint">{props.score ? tr('这份乐谱没有难度数据。', 'There is no difficulty for this score.') : tr('乐谱生成后显示难度。', 'The difficulty shows up with the score.')}</p>
          {reset}
        </div>
      )}

      <section>
        <span className="label">{tr('目标难度', 'Target')}</span>
        <Seg full label={tr('目标难度', 'Target')} value={a.level} options={LEVELS} onChange={(v) => set({ level: v })} />
        {report && <p className="hint">{levelHint(bandOf(report.before))}</p>}
        {advice && home && (
          <div className="notice key-advice">
            <p>
              {tr(`${keyName(advice.current, home.mode)}有 ${signatureText(advice.current)}，${LEVELS[a.level].label}建议不超过 ${advice.limit} 个。`, `${keyName(advice.current, home.mode)} has ${signatureText(advice.current)}; ${LEVELS[a.level].label} should have no more than ${advice.limit}. `)}
              {tr(`${transposeText(advice.semis)}是 ${keyName(advice.fifths, home.mode)}（${signatureText(advice.fifths)}）。`, `${transposeText(advice.semis)} is ${keyName(advice.fifths, home.mode)} (${signatureText(advice.fifths)}).`)}
            </p>
            <button type="button" className="btn small" onClick={() => set({ transpose: advice.semis })}>
              {tr('改成', 'Change to')} {keyName(advice.fifths, home.mode)}
            </button>
          </div>
        )}
      </section>

      <section>
        {report && simplified && t && (
          <div className="lines arrange-result">
            {t.omitted || t.changed ? (
              <>
                <p>
                  {tr(`删掉 ${t.omitted} 个音（${t.percent}%）`, `${t.omitted} note${t.omitted === 1 ? '' : 's'} removed (${t.percent} %)`)}
                </p>
                {octaves > 0 && <p>{tr(`移了 ${octaves} 个音的八度`, `${octaves} moved by an octave`)}</p>}
                {others > 0 && <p>{tr(`另改了 ${others} 个音（换手、时值）`, `${others} changed in hand or length`)}</p>}
              </>
            ) : (
              <p>{tr('这首曲子已经不超过目标难度，没有删改。', 'The piece is within the target already; nothing was changed.')}</p>
            )}
          </div>
        )}
        <p className="hint">{simplified ? VIEW_HINT[props.view] : tr('选一档，多出来的音会按下面的规则删掉；在谱上点一个音也能删掉或恢复。', 'Pick a level and the rules below take out what is too much. You can also click a note in the score to remove it or put it back.')}</p>
      </section>

      <details className="rules" open={a.level > 0}>
        <summary>{rulesOff ? tr(`规则（关了 ${rulesOff} 条）`, `Rules (${rulesOff} off)`) : tr('规则', 'Rules')}</summary>
        {RULES.map((r) => (
          <label key={r.key} className="check">
            <input type="checkbox" checked={a.rules[r.key]} onChange={(e) => set({ rules: { ...a.rules, [r.key]: e.currentTarget.checked } })} />
            <span className="check-text">
              {r.label}
              <small>{r.hint}</small>
            </span>
          </label>
        ))}
        <Row label={tr('手的大小', 'Hand size')} hint={tr('影响一只手能弹的跨度', 'How far one hand can stretch')}>
          <Seg label={tr('手的大小', 'Hand size')} value={a.handSize} options={HAND_SIZES} onChange={(v) => set({ handSize: v })} />
        </Row>
        {a.level === 0 && <p className="hint">{tr('原样时规则不起作用。', 'The rules do nothing at "As written".')}</p>}
      </details>

      <section>
        <Row label={tr('移调', 'Transpose')} hint={tr('按半音升降，所有音一起移', 'In semitones, all notes together')}>
          <select value={a.transpose} onChange={(e) => set({ transpose: Number(e.currentTarget.value) })}>
            {TRANSPOSE_STEPS.map((st) => (
              <option key={st} value={st}>
                {transposeOption(st)}
                {home ? tr(`（${keyName(transposeFifths(home.fifths, st, home.mode), home.mode)}）`, ` (${keyName(transposeFifths(home.fifths, st, home.mode), home.mode)})`) : ''}
              </option>
            ))}
          </select>
        </Row>
        <Row label={tr('和弦标记', 'Chord symbols')} hint={tr('谱表上方的和弦符号，比如 C、Am7、G/B', 'Above the staff, such as C, Am7 or G/B')}>
          <Seg
            label={tr('和弦标记', 'Chord symbols')}
            value={a.chords}
            options={[
              { value: 'auto', label: tr('显示', 'Show') },
              { value: 'off', label: tr('不显示', 'Hide') },
            ]}
            onChange={(v) => set({ chords: v })}
          />
        </Row>
      </section>

      {reasons.length > 0 && (
        <section aria-labelledby="edits-title">
          <span id="edits-title" className="label">
            {tr('改动', 'Changes')}
          </span>
          <ul className="reason-list">
            {reasons.map((r) => (
              <li key={r.reason}>
                <button
                  type="button"
                  className={props.focus === r.reason ? 'on' : undefined}
                  aria-pressed={props.focus === r.reason}
                  title={r.omitted && r.changed ? tr(`删 ${r.omitted} 个，改 ${r.changed} 个`, `${r.omitted} removed, ${r.changed} changed`) : undefined}
                  onClick={() => props.onFocus(props.focus === r.reason ? null : r.reason)}
                >
                  <span>{r.label}</span>
                  <span className="count">{r.omitted + r.changed}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">{tr('点一行，在「对比」里标出这些音', 'Click a line to pick these notes out under "Compare"')}</p>
        </section>
      )}

      {report && (
        <section>
          <p className="hint">
            <span className="edit-count">{countText(n.omitted, n.restored)}</span>
            {n.changed ? tr(`，改了 ${n.changed} 个`, `, ${n.changed} changed`) : ''}
            {a.user.length > 0 && (
              <>
                {' · '}
                <button type="button" className="link" onClick={() => set({ user: [] })}>
                  {tr('清除手动修改', 'Clear changes by hand')}
                </button>
              </>
            )}
          </p>
        </section>
      )}
      {working && <p className="hint">{tr('正在重新简化…', 'Simplifying…')}</p>}
    </div>
  );
}
