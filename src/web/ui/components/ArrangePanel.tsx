import type { DifficultyReport, EditReason, ScoreResult } from '../../../core/contracts.ts';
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

const MAX_COLUMNS = 154;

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
    c.from === c.to ? barLabel(c.from, props.pickup) : props.pickup && c.from === 0 ? `弱起–第 ${num(c.to)} 小节` : `第 ${num(c.from)}–${num(c.to)} 小节`;
  return (
    <div className="heat" role="group" aria-label="每小节的难度">
      {cols.map((c) => {
        const title = `${name(c)}：${Math.round(c.v * 100)}${c.flags.length ? `，${c.flags.join('，')}` : ''}`;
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
  return semis === 0 ? '原调' : semis > 0 ? `+${semis}` : `−${-semis}`;
}

export function ArrangePanel(props: {
  score: ScoreResult | null;
  scoredWith: ArrangeUi;
  arrange: ArrangeUi;
  busy: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onChange: (a: ArrangeUi) => void;
  onUndo: () => void;
  onRedo: () => void;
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
  const rulesOn = RULES.filter((r) => a.rules[r.key]).length;
  const simplified = isSimplified(props.scoredWith);
  const t = report && s ? tally(report, s.notes) : null;
  const reasons = report ? reasonCounts(report.edits) : [];
  const flags = flagNotes(report?.after.flags);
  const advice = home ? keyAdvice(home, a.transpose, a.level) : null;
  const shown = report ? (simplified ? report.after : report.before) : null;
  const gone = new Set(report?.omitted ?? []);
  const octaves = report ? new Set(report.edits.filter((e) => e.op === 'octave' && !gone.has(e.id)).map((e) => e.id)).size : 0;
  const others = t ? Math.max(0, t.changed - octaves) : 0;
  const n = userCounts(a.user);
  const working = props.busy && !sameArrange(a, props.scoredWith);

  return (
    <div className="tab-body arrange">
      {working && <div className="busy-line" aria-hidden="true" />}
      {report && shown ? (
        <section className="difficulty">
          <span className="label">难度</span>
          <div className="difficulty-line">
            <strong>{difficultyName(report.before.level)}</strong>
            <span className="score">{Math.round(report.before.score)}</span>
            {simplified && (
              <>
                <span className="arrow">→</span>
                <strong>{difficultyName(report.after.level)}</strong>
                <span className="score">{Math.round(report.after.score)}</span>
              </>
            )}
          </div>
          <Strip report={shown} pickup={pickup} flags={flags} onBar={props.onBar} />
          <p className="caption">每小节的难度，点一下跳到那一小节</p>
          {flags.length > 0 && (
            <ul className="flags">
              {flags.map((f) => (
                <li key={f.code}>
                  {f.bars.length ? `${barsText(f.bars, pickup)}：` : ''}
                  {f.text}
                </li>
              ))}
            </ul>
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
        <p className="hint">{props.score ? '这份乐谱没有难度数据。' : '乐谱生成后显示难度。'}</p>
      )}

      <section>
        <span className="label">目标难度</span>
        <Seg full label="目标难度" value={a.level} options={LEVELS} onChange={(v) => set({ level: v })} />
        {advice && home && (
          <div className="notice key-advice">
            <p>
              {keyName(advice.current, home.mode)}有 {signatureText(advice.current)}，{LEVELS[a.level].label}建议不超过 {advice.limit} 个。
              {transposeText(advice.semis)}是 {keyName(advice.fifths, home.mode)}（{signatureText(advice.fifths)}）。
            </p>
            <button type="button" className="btn small" onClick={() => set({ transpose: advice.semis })}>
              改成 {keyName(advice.fifths, home.mode)}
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
                  删掉 {t.omitted} 个音（{t.percent}%）
                </p>
                {octaves > 0 && <p>移了 {octaves} 个音的八度</p>}
                {others > 0 && <p>另改了 {others} 个音（换手、时值）</p>}
              </>
            ) : (
              <p>这首曲子已经不超过目标难度，没有删改。</p>
            )}
          </div>
        )}
        <p className="hint">
          {simplified
            ? '灰色是删掉的音，蓝色是改过的音。在谱上点一个音可以删掉或恢复，Shift+点击可以移八度、换手。'
            : '选一个目标难度，按下面的规则删音。每个删掉的音都标了原因，可以在谱上点回来。也可以直接在谱上点音符删掉，Shift+点击移八度、换手。'}
        </p>
      </section>

      <details className="rules" open={a.level > 0}>
        <summary>
          规则（开了 {rulesOn} / {RULES.length} 条）
        </summary>
        {RULES.map((r) => (
          <label key={r.key} className="check">
            <input type="checkbox" checked={a.rules[r.key]} onChange={(e) => set({ rules: { ...a.rules, [r.key]: e.currentTarget.checked } })} />
            <span className="check-text">
              {r.label}
              <small>{r.hint}</small>
            </span>
          </label>
        ))}
        <Row label="手的大小" hint="影响一只手能弹的跨度">
          <Seg label="手的大小" value={a.handSize} options={HAND_SIZES} onChange={(v) => set({ handSize: v })} />
        </Row>
        <p className="hint">目标难度是原样时不删音，规则不起作用。</p>
      </details>

      <section>
        <Row label="移调" hint="按半音升降，所有音一起移">
          <select value={a.transpose} onChange={(e) => set({ transpose: Number(e.currentTarget.value) })}>
            {TRANSPOSE_STEPS.map((st) => (
              <option key={st} value={st}>
                {transposeOption(st)}
                {home ? `（${keyName(transposeFifths(home.fifths, st, home.mode), home.mode)}）` : ''}
              </option>
            ))}
          </select>
        </Row>
        <Row label="和弦标记" hint="谱表上方的和弦符号，比如 C、Am7、G/B">
          <Seg
            label="和弦标记"
            value={a.chords}
            options={[
              { value: 'auto', label: '显示' },
              { value: 'off', label: '不显示' },
            ]}
            onChange={(v) => set({ chords: v })}
          />
        </Row>
      </section>

      {reasons.length > 0 && (
        <section aria-labelledby="edits-title">
          <span id="edits-title" className="label">
            改动
          </span>
          <ul className="reason-list">
            {reasons.map((r) => (
              <li key={r.reason}>
                <button
                  type="button"
                  className={props.focus === r.reason ? 'on' : undefined}
                  aria-pressed={props.focus === r.reason}
                  title={`${r.omitted ? `删 ${r.omitted} 个` : ''}${r.omitted && r.changed ? '，' : ''}${r.changed ? `改 ${r.changed} 个` : ''}；点一下在对比里标出`}
                  onClick={() => props.onFocus(props.focus === r.reason ? null : r.reason)}
                >
                  <span>{r.label}</span>
                  <span className="count">{r.omitted + r.changed}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {report && (
        <section>
          <p className="hint">
            <span className="edit-count">{countText(n.omitted, n.restored)}</span>
            {n.changed ? `，改了 ${n.changed} 个` : ''}
            {a.user.length > 0 && (
              <>
                {' · '}
                <button type="button" className="link" onClick={() => set({ user: [] })}>
                  清除手动修改
                </button>
              </>
            )}
          </p>
          <div className="edit-actions">
            <button type="button" className="btn ghost small" disabled={!props.canUndo} title="Ctrl+Z" onClick={props.onUndo}>
              撤销
            </button>
            <button type="button" className="btn ghost small" disabled={!props.canRedo} title="Ctrl+Shift+Z" onClick={props.onRedo}>
              重做
            </button>
            <span className="spacer" />
            <button type="button" className="btn ghost small" disabled={isPlain(a)} onClick={() => props.onChange(plainOf(a))}>
              全部恢复
            </button>
          </div>
        </section>
      )}
      {working && <p className="hint">正在重新简化…</p>}
    </div>
  );
}
