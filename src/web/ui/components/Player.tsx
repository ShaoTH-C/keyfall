import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ScoreModel } from '../../../core/contracts.ts';
import { PianoSound } from '../../player/audio.ts';
import { keyRange, pianoLayout } from '../../player/keyboard.ts';
import { ClockSink, Transport } from '../../player/schedule.ts';
import { barAt, barStart, buildTimeline, omittedNotes } from '../../player/timeline.ts';
import type { BarLine } from '../../player/timeline.ts';
import { darken, drawWaterfall } from '../../player/waterfall.ts';
import type { Palette } from '../../player/waterfall.ts';
import { cssVar, useThemeVersion } from '../hooks.ts';
import { clock } from '../phase.ts';
import { Seg } from './controls.tsx';
import '../../styles/player.css';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5];
const VERSIONS: { value: 'simple' | 'original'; label: string }[] = [
  { value: 'simple', label: '简化版' },
  { value: 'original', label: '原版' },
];
const LOOKAHEADS = [2, 3, 4, 6];
const STEP = 5;
const RESUME_WAIT_MS = 1500;

type Sound =
  | { kind: 'off' }
  | { kind: 'loading'; done: number; total: number }
  | { kind: 'on'; note?: string }
  | { kind: 'silent'; reason: string; retry: boolean };

function readPalette(el: Element): Palette {
  const v = (name: string) => cssVar(el, name);
  const rh = v('--player-rh');
  const lh = v('--player-lh');
  return {
    bg: v('--roll-bg'),
    lane: v('--roll-lane'),
    grid: v('--roll-grid'),
    bar: v('--player-bar'),
    barText: v('--text-3'),
    keyWhite: v('--key-white'),
    keyBlack: v('--key-black'),
    keyLine: v('--key-line'),
    keyText: v('--player-key-text'),
    felt: v('--player-felt'),
    rh,
    rhDark: darken(rh, 0.3),
    lh,
    lhDark: darken(lh, 0.3),
    ghost: v('--player-ghost'),
    edge: v('--player-edge'),
  };
}

function stageHeight(width: number): number {
  return Math.round(Math.min(440, Math.max(240, width * 0.42)));
}

function barLabel(b: BarLine | null): string {
  if (!b) return '';
  return b.number === 0 ? '弱起小节' : `第 ${b.number} 小节`;
}

function span(models: (ScoreModel | null)[]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const m of models)
    for (const n of m?.notes ?? []) {
      lo = Math.min(lo, n.pitch);
      hi = Math.max(hi, n.pitch);
    }
  return lo <= hi ? [lo, hi] : null;
}

function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function Icon(props: { kind: 'play' | 'pause' | 'stop' }) {
  const d = { play: 'M4.5 2.5v11l9-5.5z', pause: 'M4 2.5h3v11H4zM9 2.5h3v11H9z', stop: 'M3.5 3.5h9v9h-9z' }[props.kind];
  return (
    <svg className="player-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function Player(props: { model: ScoreModel | null; title: string; busy?: boolean; original?: ScoreModel | null }) {
  if (!props.model) return null;
  return <PlayerCard model={props.model} original={props.original ?? null} title={props.title} busy={!!props.busy} />;
}

function PlayerCard(props: { model: ScoreModel; original: ScoreModel | null; title: string; busy: boolean }) {
  const { model, original, busy } = props;
  const [version, setVersion] = useState<'simple' | 'original'>('simple');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [volume, setVolume] = useState(0.8);
  const [look, setLook] = useState(3);
  const [sound, setSound] = useState<Sound>({ kind: 'off' });
  const [jump, setJump] = useState('');
  const [size, setSize] = useState({ w: 0, h: 0 });
  const theme = useThemeVersion();

  const card = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const timeText = useRef<HTMLSpanElement>(null);
  const barText = useRef<HTMLSpanElement>(null);
  const seekBar = useRef<HTMLInputElement>(null);
  const piano = useRef<PianoSound | null>(null);
  const pal = useRef<Palette | null>(null);
  const raf = useRef(0);
  const looping = useRef(false);
  const starting = useRef(false);
  const mounted = useRef(true);
  const scrub = useRef<{ resume: boolean } | null>(null);

  const original_ = version === 'original' && original !== null;
  const tl = useMemo(
    () => (original_ && original ? buildTimeline(original) : buildTimeline(model, original ? omittedNotes(model, original) : [])),
    [model, original, original_],
  );
  const range = useMemo(() => keyRange(span([model, original])), [model, original]);
  const layout = useMemo(() => (size.w ? pianoLayout(range[0], range[1], size.w) : null), [range, size.w]);

  const transport = useRef<Transport | null>(null);
  transport.current ??= new Transport(new ClockSink(), tl);
  const view = useRef({ tl, layout, look, size, busy, volume, sound });
  view.current = { tl, layout, look, size, busy, volume, sound };

  const paint = useCallback(() => {
    const c = canvas.current;
    const tr = transport.current;
    const v = view.current;
    if (!c || !tr || !v.layout || !v.size.w) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    pal.current ??= readPalette(c);
    const dpr = devicePixelRatio || 1;
    const w = Math.round(v.size.w * dpr);
    const h = Math.round(v.size.h * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const t = tr.heardPosition();
    drawWaterfall(ctx, v.tl, t, v.layout, pal.current, { width: v.size.w, height: v.size.h, lookAhead: v.look });
    setText(timeText.current, `${clock(t)} / ${clock(v.tl.duration)}`);
    setText(barText.current, barLabel(barAt(v.tl, t)));
    if (stage.current) {
      stage.current.dataset.t = t.toFixed(3);
      stage.current.dataset.voices = String(piano.current?.active ?? 0);
    }
    const s = seekBar.current;
    if (s && !scrub.current) s.value = String(t);
  }, []);

  const redraw = useCallback(() => {
    if (raf.current) return;
    const step = () => {
      raf.current = 0;
      paint();
      if (looping.current) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [paint]);

  useEffect(() => {
    mounted.current = true;
    const tr = transport.current;
    if (!tr) return;
    tr.onState = (p) => {
      setPlaying(p);
      looping.current = p;
      redraw();
    };
    return () => {
      mounted.current = false;
      tr.onState = null;
      tr.pause();
      looping.current = false;
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      tr.setSink(new ClockSink());
      piano.current?.close();
      piano.current = null;
    };
  }, [redraw]);

  useEffect(() => {
    transport.current?.setTimeline(tl);
    if (stage.current) {
      stage.current.dataset.notes = String(tl.notes.length);
      stage.current.dataset.ghosts = String(tl.ghosts.length);
    }
    if (piano.current) void piano.current.load(tl.notes.map((n) => n.pitch));
    redraw();
  }, [tl, redraw]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0].contentRect.width);
      setSize((s) => (s.w === w ? s : { w, h: stageHeight(w) }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    pal.current = null;
    redraw();
  }, [theme, layout, look, redraw]);

  useEffect(() => {
    let mq: MediaQueryList | null = null;
    const onChange = () => {
      listen();
      redraw();
    };
    const listen = () => {
      mq?.removeEventListener('change', onChange);
      mq = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`);
      mq.addEventListener('change', onChange);
    };
    listen();
    return () => mq?.removeEventListener('change', onChange);
  }, [redraw]);

  const silent = (reason: string, retry = true) => setSound({ kind: 'silent', reason, retry });

  const startAudio = async (): Promise<void> => {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' });
    } catch {
      silent('这个浏览器不能播放网页声音，只播放画面。', false);
      return;
    }
    const p = new PianoSound(ctx, document.baseURI, view.current.volume);
    setSound({ kind: 'loading', done: 0, total: 0 });
    const resumed = await Promise.race([ctx.resume().then(() => true, () => false), wait(RESUME_WAIT_MS).then(() => false)]);
    if (!mounted.current) return p.close();
    if (!resumed || ctx.state !== 'running') {
      p.close();
      silent('浏览器没有允许播放声音，只播放画面；再点播放会重试。');
      return;
    }
    const t0 = performance.now();
    const r = await p.load(
      view.current.tl.notes.map((n) => n.pitch),
      (done, total) => mounted.current && setSound({ kind: 'loading', done, total }),
    );
    if (!mounted.current) return p.close();
    if (card.current) {
      card.current.dataset.loadMs = String(Math.round(performance.now() - t0));
      card.current.dataset.loadBytes = String(p.stats.bytes);
      card.current.dataset.loadFiles = String(p.stats.files);
    }
    if (r.loaded === 0 && r.failed > 0) {
      p.close();
      silent(`钢琴音色加载失败（${r.error ?? '未知错误'}），只播放画面；再点播放会重试。`);
      return;
    }
    p.setVolume(view.current.volume);
    piano.current = p;
    transport.current?.setSink(p);
    setSound(r.failed ? { kind: 'on', note: `${r.failed} 个音色没加载上，用相近的音代替。` } : { kind: 'on' });
  };

  const toggle = async (): Promise<void> => {
    const tr = transport.current;
    if (!tr) return;
    if (tr.playing) {
      tr.pause();
      return;
    }
    const v = view.current;
    if (v.busy || starting.current || !v.tl.notes.length) return;
    starting.current = true;
    try {
      if (!piano.current && (v.sound.kind !== 'silent' || v.sound.retry)) await startAudio();
      if (mounted.current && !view.current.busy) tr.play();
    } finally {
      starting.current = false;
    }
  };
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;

  const seekTo = useCallback(
    (t: number) => {
      transport.current?.seek(t);
      redraw();
    },
    [redraw],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tr = transport.current;
      if (!tr || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const inside = !!target && !!card.current?.contains(target);
      if (!inside && !tr.playing) return;
      if (target?.closest('textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      const input = target instanceof HTMLInputElement ? target : null;
      if (e.key === ' ') {
        if ((input && input.type !== 'range') || target?.closest('button, a[href], summary')) return;
        e.preventDefault();
        if (!e.repeat) void toggleRef.current();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (input && input !== seekBar.current) return;
        e.preventDefault();
        seekTo(tr.heardPosition() + (e.key === 'ArrowLeft' ? -STEP : STEP));
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [seekTo]);

  const stop = () => {
    transport.current?.stop();
    redraw();
  };

  const startScrub = () => {
    const tr = transport.current;
    if (!tr || scrub.current) return;
    scrub.current = { resume: tr.playing };
    if (tr.playing) tr.pause();
    const end = () => {
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      const s = scrub.current;
      scrub.current = null;
      if (s?.resume && mounted.current && !view.current.busy) transport.current?.play();
    };
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  };

  const onJump = (e: FormEvent) => {
    e.preventDefault();
    const s = barStart(tl, Number(jump));
    if (jump.trim() !== '' && s !== null) seekTo(s);
  };

  const empty = tl.notes.length === 0;
  const loading = sound.kind === 'loading';
  const firstBar = tl.bars[0]?.number ?? 1;
  const lastBar = tl.bars[tl.bars.length - 1]?.number ?? 1;
  const ghosts = tl.ghosts.length > 0;
  const playTitle = busy && !playing ? '正在重新生成乐谱，生成后可以播放' : undefined;

  return (
    <section ref={card} className="card player" aria-labelledby="player-title" data-sound={sound.kind}>
      <div className="player-head">
        <div>
          <h2 id="player-title">回放</h2>
          <p className="hint">按谱面时间播放，用来核对识别和简化结果</p>
        </div>
        <div className="player-head-tools">
          <ul className="player-legend" aria-label="颜色">
            <li>
              <i className="sw rh" />
              右手
            </li>
            <li>
              <i className="sw lh" />
              左手
            </li>
            {ghosts && (
              <li>
                <i className="sw ghost" />
                简化时删掉的音
              </li>
            )}
          </ul>
          {original && <Seg label="播放哪一版" value={version} options={VERSIONS} onChange={setVersion} />}
        </div>
      </div>

      <div ref={stage} className="player-stage" onClick={() => void toggle()} tabIndex={-1}>
        <canvas
          ref={canvas}
          style={{ width: `${size.w}px`, height: `${size.h}px` }}
          role="img"
          aria-label={`瀑布流回放：${props.title || '未命名'}`}
        />
        {empty && <div className="player-msg">这一版乐谱没有音符</div>}
        {loading && (
          <div className="player-chip" role="status">
            <span className="spinner" aria-hidden="true" />
            正在加载钢琴音色{sound.total ? ` ${sound.done}/${sound.total}` : ''}…
          </div>
        )}
      </div>

      <div className="player-transport">
        <button
          type="button"
          className="btn primary small player-play"
          onClick={() => void toggle()}
          disabled={!playing && (busy || empty || loading)}
          title={playTitle}
        >
          <Icon kind={playing ? 'pause' : 'play'} />
          {playing ? '暂停' : '播放'}
        </button>
        <button type="button" className="btn small" onClick={stop} disabled={empty}>
          <Icon kind="stop" />
          停止
        </button>
        <input
          ref={seekBar}
          type="range"
          className="player-seek"
          min={0}
          max={tl.duration}
          step="any"
          defaultValue={0}
          disabled={empty}
          aria-label="播放位置"
          onPointerDown={startScrub}
          onInput={(e) => seekTo(Number(e.currentTarget.value))}
        />
        <span ref={timeText} className="player-time" />
        <span ref={barText} className="player-bar" />
      </div>

      <div className="player-options">
        <label>
          速度
          <select
            value={speed}
            onChange={(e) => {
              const x = Number(e.target.value);
              setSpeed(x);
              transport.current?.setSpeed(x);
            }}
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
        </label>
        <label>
          音量
          <input
            type="range"
            className="player-volume"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => {
              const v = Number(e.target.value);
              setVolume(v);
              piano.current?.setVolume(v);
            }}
          />
        </label>
        <label>
          提前显示
          <select value={look} onChange={(e) => setLook(Number(e.target.value))}>
            {LOOKAHEADS.map((s) => (
              <option key={s} value={s}>
                {s} 秒
              </option>
            ))}
          </select>
        </label>
        <form className="player-jump" onSubmit={onJump}>
          <label>
            跳到小节
            <input type="number" min={firstBar} max={lastBar} step={1} value={jump} placeholder={String(firstBar)} onChange={(e) => setJump(e.target.value)} />
          </label>
          <button type="submit" className="btn small" disabled={empty}>
            跳转
          </button>
        </form>
        <span className="hint player-keys">空格 播放/暂停，← → 前后 {STEP} 秒</span>
      </div>

      {sound.kind === 'silent' && <p className="hint warn">{sound.reason}</p>}
      {sound.kind === 'on' && sound.note && <p className="hint warn">{sound.note}</p>}
    </section>
  );
}
