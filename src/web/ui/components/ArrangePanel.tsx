import type { CSSProperties } from 'react';
import type { DifficultyReport, ScoreResult } from '../../../core/contracts.ts';
import {
  barLabel,
  barsText,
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
} from '../arrange.ts';
import type { ArrangeUi, FlagNote } from '../arrange.ts';
import { keyName, signatureText } from '../music.ts';
import { Row, Seg } from './controls.tsx';

function Heat(props: { report: DifficultyReport; pickup: boolean; label: string; flags?: FlagNote[] }) {
  const bars = props.report.perBar;
  const notes = new Map<number, string[]>();
  for (const f of props.flags ?? []) for (const b of f.bars) notes.set(b, [...(notes.get(b) ?? []), f.text]);
  return (
    <div className={`heat${bars.length > 80 ? ' dense' : ''}${notes.size ? ' flagged' : ''}`} role="img" aria-label={`${props.label}：每小节的难度`}>
      {bars.map((v, i) => {
        const why = notes.get(i);
        return (
          <span
            key={i}
            className={why ? 'flag' : undefined}
            style={{ '--v': Math.max(0, Math.min(1, v)) } as CSSProperties}
            title={`${barLabel(i, props.pickup)}：${Math.round(v * 100)}${why ? `，${why.join('，')}` : ''}`}
          />
        );
      })}
    </div>
  );
}

export function ArrangePanel(props: {
  score: ScoreResult | null;
  scoredWith: ArrangeUi;
  arrange: ArrangeUi;
  busy: boolean;
  onChange: (a: ArrangeUi) => void;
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

  return (
    <section className="card arrange" aria-labelledby="arrange-title">
      <div className="card-head">
        <h2 id="arrange-title">简化</h2>
        <button type="button" className="btn ghost small" disabled={isPlain(a)} onClick={() => props.onChange(plainOf(a))}>
          全部还原
        </button>
      </div>

      {report ? (
        <div className="difficulty">
          <div className="difficulty-head">
            <span className="fix-label">当前难度</span>
            <strong>{difficultyName(report.before.level)}</strong>
            <span className="difficulty-score">{Math.round(report.before.score)} / 100</span>
          </div>
          <Heat report={report.before} pickup={pickup} label="原曲" flags={simplified ? undefined : flags} />
          {simplified && (
            <>
              <div className="difficulty-head">
                <span className="fix-label">简化后</span>
                <strong>{difficultyName(report.after.level)}</strong>
                <span className="difficulty-score">{Math.round(report.after.score)} / 100</span>
              </div>
              <Heat report={report.after} pickup={pickup} label="简化后" flags={flags} />
            </>
          )}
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
          {report.before.reasons.length > 0 && (
            <ul className="reasons">
              {report.before.reasons.slice(0, 3).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="hint">{props.score ? '这份乐谱没有难度数据。' : '乐谱生成后显示难度。'}</p>
      )}

      <div className="field">
        <span className="fix-label">目标难度</span>
        <Seg label="目标难度" value={a.level} options={LEVELS} onChange={(v) => set({ level: v })} />
      </div>

      <Row label="移调" hint="所有音一起升降，换一个升降号少的调">
        <select value={a.transpose} onChange={(e) => set({ transpose: Number(e.currentTarget.value) })}>
          {TRANSPOSE_STEPS.map((st) => (
            <option key={st} value={st}>
              {transposeText(st)}
              {home ? `（${keyName(transposeFifths(home.fifths, st, home.mode), home.mode)}）` : ''}
            </option>
          ))}
        </select>
      </Row>
      {advice && home && (
        <div className="key-advice">
          <p>
            {keyName(advice.current, home.mode)}有 {signatureText(advice.current)}，{LEVELS[a.level].label}建议不超过 {advice.limit} 个。
            {transposeText(advice.semis)}是 {keyName(advice.fifths, home.mode)}（{signatureText(advice.fifths)}）。
          </p>
          <button type="button" className="btn small" onClick={() => set({ transpose: advice.semis })}>
            改成 {keyName(advice.fifths, home.mode)}
          </button>
        </div>
      )}

      <Row label="和弦标记" hint="谱表上方的和弦名">
        <Seg
          label="和弦标记"
          value={a.chords}
          options={[
            { value: 'auto', label: '标出' },
            { value: 'off', label: '不标' },
          ]}
          onChange={(v) => set({ chords: v })}
        />
      </Row>

      <details className="rules">
        <summary>
          规则（开了 {rulesOn} / {RULES.length} 条）
        </summary>
        <div className="rule-list">
          {RULES.map((r) => (
            <label key={r.key} title={r.hint}>
              <input type="checkbox" checked={a.rules[r.key]} onChange={(e) => set({ rules: { ...a.rules, [r.key]: e.currentTarget.checked } })} />
              <span>{r.label}</span>
            </label>
          ))}
        </div>
        <Row label="手的大小" hint="影响一只手能弹的跨度">
          <Seg label="手的大小" value={a.handSize} options={HAND_SIZES} onChange={(v) => set({ handSize: v })} />
        </Row>
        <p className="hint">目标难度是原样时不删音，规则不起作用。</p>
      </details>

      {report && simplified && t && (
        <div className="arrange-result">
          {t.omitted || t.changed ? (
            <p>
              简化后：难度 {difficultyName(report.before.level)} → {difficultyName(report.after.level)}，删了 {t.omitted} 个音（{t.percent}%）
              {t.changed ? `，改了 ${t.changed} 个` : ''}
            </p>
          ) : (
            <p>这首曲子已经不超过目标难度，没有删改。</p>
          )}
          {reasons.length > 0 && (
            <details>
              <summary>按原因</summary>
              <ul className="reason-counts">
                {reasons.map((r) => (
                  <li key={r.reason}>
                    <span>{r.label}</span>
                    <span>
                      {r.omitted ? `删 ${r.omitted}` : ''}
                      {r.omitted && r.changed ? '，' : ''}
                      {r.changed ? `改 ${r.changed}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {props.busy && !sameArrange(a, props.scoredWith) && <p className="hint">正在重新简化…</p>}
    </section>
  );
}
