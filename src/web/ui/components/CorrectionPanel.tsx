import { useEffect, useState } from 'react';
import type { ScoreResult } from '../../../core/contracts.ts';
import { transposeFifths } from '../arrange.ts';
import type { Corrections } from '../corrections.ts';
import { BPM_RANGE, isUncorrected, NO_CORRECTIONS, parseBpm, sameCorrections, sameTime, scaleTempo } from '../corrections.ts';
import { bpmText, GRID_LABEL, KEY_CHOICES, keyName, TIME_SIGNATURES, timeText } from '../music.ts';
import { Row, Seg } from './controls.tsx';

// same as src/core/import
const ASSUMED_BPM = 120;

function BpmField(props: { value: number | undefined; onCommit: (bpm: number) => void }) {
  const shown = String(props.value ?? ASSUMED_BPM);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const bpm = parseBpm(text);
    setText(String(bpm ?? shown));
    if (bpm !== null && bpm !== props.value) props.onCommit(bpm);
  };
  return (
    <label className="bpm-field">
      <span className="fix-value">♩ =</span>
      <input
        type="number"
        inputMode="numeric"
        min={BPM_RANGE.min}
        max={BPM_RANGE.max}
        step={1}
        value={text}
        aria-label="每分钟几拍"
        onChange={(e) => setText(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </label>
  );
}

export function CorrectionPanel(props: {
  score: ScoreResult | null;
  scoredWith: Corrections;
  corrections: Corrections;
  base?: Corrections;
  trusted?: boolean;
  tempoAssumed?: boolean;
  transpose?: number;
  busy: boolean;
  onChange: (c: Corrections) => void;
}) {
  const c = props.corrections;
  const base = props.base ?? NO_CORRECTIONS;
  const t = props.transpose ?? 0;
  const s = props.score?.summary;
  const set = (patch: Partial<Corrections>) => props.onChange({ ...c, ...patch });
  const baseBpm = s ? s.tempo / props.scoredWith.tempoScale : null;
  const alternatives = (props.score?.alternatives ?? []).slice(0, 4);
  const halve = scaleTempo(c.tempoScale, 'halve');
  const double = scaleTempo(c.tempoScale, 'double');
  const shownKey = c.key ? { fifths: transposeFifths(c.key.fifths, t, c.key.mode), mode: c.key.mode } : null;

  const working = props.busy && !sameCorrections(c, props.scoredWith);
  return (
    <div className="tab-body fixes">
      {working && <div className="busy-line" aria-hidden="true" />}
      <div>
        <div className="tab-head">
          <p className="hint">{props.trusted ? `${props.tempoAssumed ? '拍号' : '节拍、拍号'}和小节线按文件里写的，不用修正。` : '节拍和小节线最容易判错。改完会重新排谱，原始音符不变。'}</p>
          <button type="button" className="btn ghost small" disabled={isUncorrected(c, base)} onClick={() => props.onChange(base)}>
            全部还原
          </button>
        </div>
        {working && <p className="hint">正在按修正重新排谱…</p>}
      </div>
      <div className="fix-rows">

      {props.trusted ? (
        <>
          <Row label="节拍">
            <span className="fix-text">来自文件的节拍{s ? `：${props.tempoAssumed ? '' : `♩ = ${bpmText(s.tempo)}，`}${timeText(s.timeSignature)}` : ''}</span>
          </Row>
          {props.tempoAssumed && (
            <Row label="速度" hint={c.tempoBpm ? '文件里没写速度，按这里填的算' : `文件里没写速度，先按 ♩ = ${ASSUMED_BPM}`}>
              <BpmField value={c.tempoBpm} onCommit={(bpm) => set({ tempoBpm: bpm })} />
            </Row>
          )}
        </>
      ) : (
        <>
          <Row label="速度" hint="拍子判成了一半或两倍时用">
            <button type="button" className="btn small" disabled={halve === null} onClick={() => halve !== null && set({ tempoScale: halve })}>
              ÷2
            </button>
            <span className="fix-value">{s ? `♩ = ${bpmText(s.tempo)}` : '–'}</span>
            <button type="button" className="btn small" disabled={double === null} onClick={() => double !== null && set({ tempoScale: double })}>
              ×2
            </button>
          </Row>

          <Row label="拍号">
            <select
              value={c.timeSignature ? timeText(c.timeSignature) : 'auto'}
              onChange={(e) => {
                const v = e.currentTarget.value;
                set({ timeSignature: v === 'auto' ? undefined : (v.split('/').map(Number) as [number, number]) });
              }}
            >
              <option value="auto">自动{s && !c.timeSignature ? `（${timeText(s.timeSignature)}）` : ''}</option>
              {TIME_SIGNATURES.map((ts) => (
                <option key={timeText(ts)} value={timeText(ts)}>
                  {timeText(ts)}
                </option>
              ))}
            </select>
          </Row>

          <Row label="小节线" hint="第一拍落错位置时，小节线一起前后挪">
            <button type="button" className="btn small" title="小节线整体前移一拍" onClick={() => set({ downbeatShift: c.downbeatShift - 1 })}>
              前移
            </button>
            <span className="fix-value">{c.downbeatShift === 0 ? '不移' : `${c.downbeatShift > 0 ? '+' : ''}${c.downbeatShift} 拍`}</span>
            <button type="button" className="btn small" title="小节线整体后移一拍" onClick={() => set({ downbeatShift: c.downbeatShift + 1 })}>
              后移
            </button>
          </Row>
        </>
      )}

      <Row label="调号">
        <select
          value={shownKey ? `${shownKey.fifths}:${shownKey.mode}` : 'auto'}
          onChange={(e) => {
            const v = e.currentTarget.value;
            if (v === 'auto') return set({ key: undefined });
            const [f, m] = v.split(':');
            const mode = m === 'minor' ? 'minor' : 'major';
            // stored for the untransposed notes
            set({ key: { fifths: transposeFifths(Number(f), -t, mode), mode } });
          }}
        >
          <option value="auto">自动{s && !c.key ? `（${keyName(s.keyFifths, s.mode)}）` : ''}</option>
          <optgroup label="大调">
            {KEY_CHOICES.filter((k) => k.mode === 'major').map((k) => (
              <option key={`${k.fifths}:major`} value={`${k.fifths}:major`}>
                {keyName(k.fifths, 'major')}
              </option>
            ))}
          </optgroup>
          <optgroup label="小调">
            {KEY_CHOICES.filter((k) => k.mode === 'minor').map((k) => (
              <option key={`${k.fifths}:minor`} value={`${k.fifths}:minor`}>
                {keyName(k.fifths, 'minor')}
              </option>
            ))}
          </optgroup>
        </select>
      </Row>

      {!props.trusted && (
        <>
          <Row label="最小时值" hint="比它短的音会并进旁边的音。谱上满是三十二分音符时选大一点。">
            <select value={c.grid ?? 'auto'} onChange={(e) => set({ grid: e.currentTarget.value === 'auto' ? undefined : (Number(e.currentTarget.value) as 8 | 16 | 32) })}>
              <option value="auto">自动</option>
              {([8, 16, 32] as const).map((g) => (
                <option key={g} value={g}>
                  {GRID_LABEL[g]}音符
                </option>
              ))}
            </select>
          </Row>

          <Row label="三连音">
            <Seg
              label="三连音"
              value={c.triplets}
              options={[
                { value: 'auto', label: '自动' },
                { value: 'on', label: '允许' },
                { value: 'off', label: '不用' },
              ]}
              onChange={(v) => set({ triplets: v })}
            />
          </Row>
        </>
      )}

      <Row label="左右手">
        <button type="button" className={`btn small${c.swapHands ? ' on' : ''}`} aria-pressed={c.swapHands} onClick={() => set({ swapHands: !c.swapHands })}>
          {c.swapHands ? '已互换' : '互换左右手'}
        </button>
      </Row>

      <Row label="整体八度" hint={props.trusted ? '所有音一起移一个八度' : '键盘八度认错时，所有音一起移'}>
        <button type="button" className="btn small" disabled={c.pitchShift <= -24} onClick={() => set({ pitchShift: c.pitchShift - 12 })}>
          低八度
        </button>
        <span className="fix-value">{c.pitchShift === 0 ? '原位' : `${c.pitchShift > 0 ? '+' : ''}${c.pitchShift / 12} 个八度`}</span>
        <button type="button" className="btn small" disabled={c.pitchShift >= 24} onClick={() => set({ pitchShift: c.pitchShift + 12 })}>
          高八度
        </button>
      </Row>

      {!props.trusted && alternatives.length > 1 && baseBpm !== null && (
        <div className="fix-row">
          <span className="fix-label">也可能是</span>
          <div className="fix-control alt-list">
            {alternatives.map((a) => {
              const active = a.tempoScale === c.tempoScale && (c.timeSignature ? sameTime(a.timeSignature, c.timeSignature) : sameTime(a.timeSignature, s?.timeSignature));
              return (
                <button
                  key={`${a.tempoScale}-${timeText(a.timeSignature)}`}
                  type="button"
                  className={`chip${active ? ' on' : ''}`}
                  onClick={() => set({ tempoScale: a.tempoScale, timeSignature: a.timeSignature })}
                >
                  ♩ = {bpmText(baseBpm * a.tempoScale)} · {timeText(a.timeSignature)}
                </button>
              );
            })}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
