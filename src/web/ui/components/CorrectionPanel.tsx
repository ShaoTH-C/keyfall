import { useEffect, useState } from 'react';
import type { ScoreResult } from '../../../core/contracts.ts';
import { transposeFifths } from '../arrange.ts';
import type { Corrections } from '../corrections.ts';
import { BPM_RANGE, isUncorrected, NO_CORRECTIONS, parseBpm, sameCorrections, sameTime, scaleTempo } from '../corrections.ts';
import { bpmText, GRID_LABEL, KEY_CHOICES, keyName, TIME_SIGNATURES, timeText } from '../music.ts';
import { Row, Seg } from './controls.tsx';
import { tr } from '../../../core/lang.ts';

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
        aria-label={tr('每分钟几拍', 'Beats per minute')}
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
          <p className="hint">{props.trusted ? tr(`${props.tempoAssumed ? '拍号' : '节拍、拍号'}和小节线按文件里写的，不用修正。`, `${props.tempoAssumed ? 'Time signature' : 'Beats, time signature'} and bar lines come from the file.`) : tr('节拍和小节线最容易判错。改完会重新排谱，原始音符不变。', 'Beats and bar lines go wrong most often. The score is drawn again after a change; the notes stay the same.')}</p>
          <button type="button" className="btn ghost small" disabled={isUncorrected(c, base)} onClick={() => props.onChange(base)}>
            {tr('全部还原', 'Reset all')}
          </button>
        </div>
        {working && <p className="hint">{tr('正在按修正重新排谱…', 'Drawing the score again…')}</p>}
      </div>
      <div className="fix-rows">

      {props.trusted ? (
        <>
          <Row label={tr('节拍', 'Beats')}>
            <span className="fix-text">{tr('来自文件的节拍', 'From the file')}
              {s ? `${tr('：', ': ')}${props.tempoAssumed ? '' : `♩ = ${bpmText(s.tempo)}${tr('，', ', ')}`}${timeText(s.timeSignature)}` : ''}</span>
          </Row>
          {props.tempoAssumed && (
            <Row label={tr('速度', 'Tempo')} hint={c.tempoBpm ? tr('文件里没写速度，按这里填的算', 'The file gives no tempo; this one is used') : tr(`文件里没写速度，先按 ♩ = ${ASSUMED_BPM}`, `The file gives no tempo; ♩ = ${ASSUMED_BPM} is assumed`)}>
              <BpmField value={c.tempoBpm} onCommit={(bpm) => set({ tempoBpm: bpm })} />
            </Row>
          )}
        </>
      ) : (
        <>
          <Row label={tr('速度', 'Tempo')} hint={tr('拍子判成了一半或两倍时用', 'For a beat read at half or double speed')}>
            <button type="button" className="btn small" disabled={halve === null} onClick={() => halve !== null && set({ tempoScale: halve })}>
              ÷2
            </button>
            <span className="fix-value">{s ? `♩ = ${bpmText(s.tempo)}` : '–'}</span>
            <button type="button" className="btn small" disabled={double === null} onClick={() => double !== null && set({ tempoScale: double })}>
              ×2
            </button>
          </Row>

          <Row label={tr('拍号', 'Time signature')}>
            <select
              value={c.timeSignature ? timeText(c.timeSignature) : 'auto'}
              onChange={(e) => {
                const v = e.currentTarget.value;
                set({ timeSignature: v === 'auto' ? undefined : (v.split('/').map(Number) as [number, number]) });
              }}
            >
              <option value="auto">{tr('自动', 'Automatic')}
              {s && !c.timeSignature ? tr(`（${timeText(s.timeSignature)}）`, ` (${timeText(s.timeSignature)})`) : ''}</option>
              {TIME_SIGNATURES.map((ts) => (
                <option key={timeText(ts)} value={timeText(ts)}>
                  {timeText(ts)}
                </option>
              ))}
            </select>
          </Row>

          <Row label={tr('小节线', 'Bar lines')} hint={tr('第一拍落错位置时，小节线一起前后挪', 'Moves all bar lines when beat one is in the wrong place')}>
            <button type="button" className="btn small" title={tr('小节线整体前移一拍', 'All bar lines one beat earlier')} onClick={() => set({ downbeatShift: c.downbeatShift - 1 })}>
              {tr('前移', 'Earlier')}
            </button>
            <span className="fix-value">{c.downbeatShift === 0 ? tr('不移', 'As read') : `${c.downbeatShift > 0 ? '+' : ''}${c.downbeatShift} ${tr('拍', Math.abs(c.downbeatShift) > 1 ? 'beats' : 'beat')}`}</span>
            <button type="button" className="btn small" title={tr('小节线整体后移一拍', 'All bar lines one beat later')} onClick={() => set({ downbeatShift: c.downbeatShift + 1 })}>
              {tr('后移', 'Later')}
            </button>
          </Row>
        </>
      )}

      <Row label={tr('调号', 'Key')}>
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
          <option value="auto">{tr('自动', 'Automatic')}
              {s && !c.key ? tr(`（${keyName(s.keyFifths, s.mode)}）`, ` (${keyName(s.keyFifths, s.mode)})`) : ''}</option>
          <optgroup label={tr('大调', 'Major')}>
            {KEY_CHOICES.filter((k) => k.mode === 'major').map((k) => (
              <option key={`${k.fifths}:major`} value={`${k.fifths}:major`}>
                {keyName(k.fifths, 'major')}
              </option>
            ))}
          </optgroup>
          <optgroup label={tr('小调', 'Minor')}>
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
          <Row label={tr('最小时值', 'Shortest note')} hint={tr('比它短的音会并进旁边的音。谱上满是三十二分音符时选大一点。', 'Anything shorter is rounded to it. Pick a longer one when the score is full of tiny notes.')}>
            <select value={c.grid ?? 'auto'} onChange={(e) => set({ grid: e.currentTarget.value === 'auto' ? undefined : (Number(e.currentTarget.value) as 8 | 16 | 32) })}>
              <option value="auto">{tr('自动', 'Automatic')}</option>
              {([8, 16, 32] as const).map((g) => (
                <option key={g} value={g}>
                  {GRID_LABEL[g]}
                </option>
              ))}
            </select>
          </Row>

          <Row label={tr('三连音', 'Triplets')}>
            <Seg
              label={tr('三连音', 'Triplets')}
              value={c.triplets}
              options={[
                { value: 'auto', label: tr('自动', 'Automatic') },
                { value: 'on', label: tr('允许', 'Allow') },
                { value: 'off', label: tr('不用', 'Never') },
              ]}
              onChange={(v) => set({ triplets: v })}
            />
          </Row>
        </>
      )}

      <Row label={tr('左右手', 'Hands')}>
        <button type="button" className={`btn small${c.swapHands ? ' on' : ''}`} aria-pressed={c.swapHands} onClick={() => set({ swapHands: !c.swapHands })}>
          {c.swapHands ? tr('已互换', 'Swapped') : tr('互换左右手', 'Swap the hands')}
        </button>
      </Row>

      <Row label={tr('整体八度', 'Octave')} hint={props.trusted ? tr('所有音一起移一个八度', 'Moves all notes by an octave') : tr('键盘八度认错时，所有音一起移', 'Moves all notes when the keyboard was read an octave off')}>
        <button type="button" className="btn small" disabled={c.pitchShift <= -24} onClick={() => set({ pitchShift: c.pitchShift - 12 })}>
          {tr('低八度', 'Lower')}
        </button>
        <span className="fix-value">{c.pitchShift === 0 ? tr('原位', 'As read') : `${c.pitchShift > 0 ? '+' : ''}${c.pitchShift / 12} ${tr('个八度', 'oct.')}`}</span>
        <button type="button" className="btn small" disabled={c.pitchShift >= 24} onClick={() => set({ pitchShift: c.pitchShift + 12 })}>
          {tr('高八度', 'Higher')}
        </button>
      </Row>

      {!props.trusted && alternatives.length > 1 && baseBpm !== null && (
        <div className="fix-row">
          <span className="fix-label">{tr('也可能是', 'Or maybe')}</span>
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
