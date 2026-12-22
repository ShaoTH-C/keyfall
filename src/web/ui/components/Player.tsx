import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { ScoreModel } from '../../../core/contracts.ts';
import { PianoSound } from '../../player/audio.ts';
import { keyRange, pianoLayout } from '../../player/keyboard.ts';
import { ClockSink, Transport } from '../../player/schedule.ts';
import { barAt, barStart, buildTimeline, omittedNotes } from '../../player/timeline.ts';
import type { BarLine, Timeline } from '../../player/timeline.ts';
import { darken, drawWaterfall } from '../../player/waterfall.ts';
import type { Palette } from '../../player/waterfall.ts';
import { cssVar, useThemeVersion, useWidth } from '../hooks.ts';
import { clock } from '../phase.ts';
import { soundingIds } from '../playhead.ts';
import type { PlayLink } from '../playlink.ts';
import { Seg } from './controls.tsx';
import '../../styles/player.css';
import { tr } from '../../../core/lang.ts';
import { UNTITLED } from '../title.ts';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5];
const VERSIONS: { value: 'simple' | 'original'; label: string }[] = [
  { value: 'simple', label: tr('简化版', 'Simplified') },
  { value: 'original', label: tr('原版', 'Original') },
];
const LOOKAHEADS = [2, 3, 4, 6];
const STEP = 5;
const BAR_BACK_S = 0.3;
const RESUME_WAIT_MS = 1500;
const TICK_MIN_PX = 6;
// half the thumb in player.css
const THUMB_HALF = 6;
const WATERFALL_KEY = 'keyfall.waterfall';

type Sound =
  | { kind: 'off' }
  | { kind: 'loading'; done: number; total: number }
  | { kind: 'on'; note?: string }
  | { kind: 'silent'; reason: string; retry: boolean };

function readPalette(el: Element): Palette {
  const v = (name: string) => cssVar(el, name);
  const rh = v('--rh');
  const lh = v('--lh');
  return {
    bg: v('--wf-bg'),
    lane: v('--wf-lane'),
    grid: v('--wf-grid'),
    bar: v('--wf-bar'),
    barText: v('--wf-bar-text'),
    chip: v('--wf-chip'),
    keyWhite: v('--key-white'),
    keyBlack: v('--key-black'),
    keyLine: v('--wf-key-line'),
    keyText: v('--wf-key-text'),
    felt: v('--wf-felt'),
    rh,
    rhDark: darken(rh, 0.3),
    lh,
    lhDark: darken(lh, 0.3),
    ghost: v('--wf-ghost'),
    edge: v('--wf-edge'),
  };
}

function barLabel(b: BarLine | null): string {
  if (!b) return '';
  return b.number === 0 ? tr('弱起小节', 'Pickup bar') : tr(`第 ${b.number} 小节`, `Bar ${b.number}`);
}

export function barStep(tl: Timeline, t: number, dir: 1 | -1): number {
  const b = barAt(tl, t);
  if (!b) return t + dir * STEP;
  const i = tl.bars.indexOf(b);
  if (dir > 0) return tl.bars[i + 1]?.sec ?? tl.duration;
  return t - b.sec > BAR_BACK_S ? b.sec : (tl.bars[i - 1]?.sec ?? 0);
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

function loadOpen(): boolean {
  try {
    return localStorage.getItem(WATERFALL_KEY) === '1';
  } catch {
    return false;
  }
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function Icon(props: { kind: 'play' | 'pause' }) {
  const d = { play: 'M5 2.5v11l9-5.5z', pause: 'M4 2.5h3v11H4zM9 2.5h3v11H9z' }[props.kind];
  return (
    <svg className="player-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function Player(props: { model: ScoreModel | null; title: string; busy?: boolean; original?: ScoreModel | null; link?: PlayLink; demo?: boolean }) {
  if (!props.model) return null;
  return <PlayerBar model={props.model} original={props.original ?? null} title={props.title} busy={!!props.busy} link={props.link ?? null} demo={!!props.demo} />;
}

function PlayerBar(props: { model: ScoreModel; original: ScoreModel | null; title: string; busy: boolean; link: PlayLink | null; demo: boolean }) {
  const { model, original, busy, link } = props;
  const [version, setVersion] = useState<'simple' | 'original'>('simple');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [volume, setVolume] = useState(0.8);
  const [look, setLook] = useState(3);
  const [sound, setSound] = useState<Sound>({ kind: 'off' });
  const [jump, setJump] = useState('');
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [open, setOpen] = useState(loadOpen);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [scrubTip, setScrubTip] = useState<{ x: number; text: string } | null>(null);
  const theme = useThemeVersion();

  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const timeText = useRef<HTMLSpanElement>(null);
  const barText = useRef<HTMLSpanElement>(null);
  const seekBar = useRef<HTMLInputElement>(null);
  const scrubBox = useRef<HTMLDivElement>(null);
  const volumeBox = useRef<HTMLDivElement>(null);
  const piano = useRef<PianoSound | null>(null);
  const pal = useRef<Palette | null>(null);
  const raf = useRef(0);
  const looping = useRef(false);
  const starting = useRef(false);
  const mounted = useRef(true);
  const scrub = useRef<{ resume: boolean } | null>(null);
  const scrubWidth = useWidth(scrubBox);

  const original_ = version === 'original' && original !== null;
  const tl = useMemo(
    () => (original_ && original ? buildTimeline(original) : buildTimeline(model, original ? omittedNotes(model, original) : [])),
    [model, original, original_],
  );
  const range = useMemo(() => keyRange(span([model, original])), [model, original]);
  const layout = useMemo(() => (size.w ? pianoLayout(range[0], range[1], size.w) : null), [range, size.w]);
  const ticks = useMemo(() => {
    if (!tl.duration || !scrubWidth) return [];
    const every = (scrubWidth - 2 * THUMB_HALF) / Math.max(1, tl.bars.length) >= TICK_MIN_PX;
    return tl.bars.filter((b, i) => b.sec > 0 && (every || i % 4 === 0)).map((b) => (b.sec / tl.duration) * 100);
  }, [tl, scrubWidth]);

  const transport = useRef<Transport | null>(null);
  transport.current ??= new Transport(new ClockSink(), tl);
  const view = useRef({ tl, layout, look, size, busy, volume, sound, link });
  view.current = { tl, layout, look, size, busy, volume, sound, link };

  const paint = useCallback(() => {
    const tr = transport.current;
    const v = view.current;
    if (!tr) return;
    const t = tr.heardPosition();
    const bar = barAt(v.tl, t);
    setText(timeText.current, `${clock(t)} / ${clock(v.tl.duration)}`);
    setText(barText.current, barLabel(bar));
    if (v.link) {
      if (!bar || (!tr.playing && t <= 0)) v.link.emit(null);
      else v.link.emit({ bar: v.tl.bars.indexOf(bar), t, playing: tr.playing, sounding: soundingIds(v.tl.notes, v.tl.longest, t) });
    }
    if (stage.current) {
      stage.current.dataset.t = t.toFixed(3);
      stage.current.dataset.voices = String(piano.current?.active ?? 0);
    }
    const s = seekBar.current;
    if (s) {
      if (!scrub.current) s.value = String(t);
      s.style.setProperty('--p', `${v.tl.duration ? (Number(s.value) / v.tl.duration) * 100 : 0}%`);
    }
    const c = canvas.current;
    if (!c || !v.layout || !v.size.w || !v.size.h) return;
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
    drawWaterfall(ctx, v.tl, t, v.layout, pal.current, { width: v.size.w, height: v.size.h, lookAhead: v.look });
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
    link?.setTimeline({
      bars: tl.bars.map((b, i) => ({ start: b.sec, end: tl.bars[i + 1]?.sec ?? tl.duration })),
      onset: new Map([...tl.notes, ...tl.ghosts].map((n) => [n.id, n.start])),
    });
    redraw();
  }, [tl, link, redraw]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      const w = Math.floor(r.width);
      const h = Math.floor(r.height);
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const style = document.documentElement.style;
    const ro = new ResizeObserver(() => style.setProperty('--dock', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      style.removeProperty('--dock');
    };
  }, []);

  useEffect(() => {
    pal.current = null;
    redraw();
  }, [theme, layout, look, size, redraw]);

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

  useEffect(() => {
    if (!volumeOpen) return;
    const down = (e: PointerEvent) => !volumeBox.current?.contains(e.target as Node) && setVolumeOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setVolumeOpen(false);
    addEventListener('pointerdown', down);
    addEventListener('keydown', key);
    return () => {
      removeEventListener('pointerdown', down);
      removeEventListener('keydown', key);
    };
  }, [volumeOpen]);

  const silent = (reason: string, retry = true) => setSound({ kind: 'silent', reason, retry });

  // the AudioContext has to be created inside the click, before the first await
  const startAudio = async (): Promise<void> => {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' });
    } catch {
      silent(tr('这个浏览器不能播放网页声音，只播放画面。', 'This browser cannot play the sound; only the picture runs.'), false);
      return;
    }
    const p = new PianoSound(ctx, document.baseURI, view.current.volume);
    setSound({ kind: 'loading', done: 0, total: 0 });
    const resumed = await Promise.race([ctx.resume().then(() => true, () => false), wait(RESUME_WAIT_MS).then(() => false)]);
    if (!mounted.current) return p.close();
    if (!resumed || ctx.state !== 'running') {
      p.close();
      silent(tr('浏览器没有允许播放声音，只播放画面；再点播放会重试。', 'The browser did not allow sound; only the picture runs. Press play to try again.'));
      return;
    }
    const t0 = performance.now();
    const r = await p.load(
      view.current.tl.notes.map((n) => n.pitch),
      (done, total) => mounted.current && setSound({ kind: 'loading', done, total }),
    );
    if (!mounted.current) return p.close();
    if (root.current) {
      root.current.dataset.loadMs = String(Math.round(performance.now() - t0));
      root.current.dataset.loadBytes = String(p.stats.bytes);
      root.current.dataset.loadFiles = String(p.stats.files);
    }
    if (r.loaded === 0 && r.failed > 0) {
      p.close();
      silent(tr(`钢琴音色加载失败（${r.error ?? '未知错误'}），只播放画面；再点播放会重试。`, `The piano samples did not load (${r.error ?? 'unknown error'}); only the picture runs. Press play to try again.`));
      return;
    }
    p.setVolume(view.current.volume);
    piano.current = p;
    transport.current?.setSink(p);
    setSound(r.failed ? { kind: 'on', note: tr(`${r.failed} 个音色没加载上，用相近的音代替。`, `${r.failed} samples did not load; neighbouring notes stand in.`) } : { kind: 'on' });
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
    if (!link) return;
    link.seekBar = (i) => {
      const b = view.current.tl.bars[i];
      if (b) seekTo(b.sec);
    };
    return () => {
      link.seekBar = null;
      link.emit(null);
    };
  }, [link, seekTo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tr = transport.current;
      if (!tr || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const inside = !!target && !!root.current?.contains(target);
      if (target?.closest('textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      const input = target instanceof HTMLInputElement ? target : null;
      if (e.key === ' ') {
        if ((input && input.type !== 'range') || target?.closest('button, a[href], summary')) return;
        e.preventDefault();
        if (!e.repeat) void toggleRef.current();
        return;
      }
      if (!inside && !tr.playing) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (input && input !== seekBar.current) return;
        e.preventDefault();
        seekTo(barStep(view.current.tl, tr.heardPosition(), e.key === 'ArrowLeft' ? -1 : 1));
      } else if (e.key === 'Home') {
        if (input && input !== seekBar.current) return;
        e.preventDefault();
        seekTo(0);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [seekTo]);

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

  const hoverScrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const f = Math.max(0, Math.min(1, (x - THUMB_HALF) / Math.max(1, r.width - 2 * THUMB_HALF)));
    const at = f * tl.duration;
    const b = barLabel(barAt(tl, at));
    setScrubTip({ x, text: b ? `${b} · ${clock(at)}` : clock(at) });
  };

  const onJump = (e: FormEvent) => {
    e.preventDefault();
    const s = barStart(tl, Number(jump));
    if (jump.trim() !== '' && s !== null) seekTo(s);
  };

  const toggleOpen = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(WATERFALL_KEY, next ? '1' : '0');
    } catch {
      // private mode
    }
  };

  const empty = tl.notes.length === 0;
  const loading = sound.kind === 'loading';
  const firstBar = tl.bars[0]?.number ?? 1;
  const lastBar = tl.bars[tl.bars.length - 1]?.number ?? 1;
  const ghosts = tl.ghosts.length > 0;
  const playTitle = busy && !playing ? tr('正在重新生成乐谱，生成后可以播放', 'The score is being made; you can play it then') : playing ? tr('暂停（空格）', 'Pause (space)') : tr('播放（空格）', 'Play (space)');
  const soundText =
    sound.kind === 'loading' ? `${tr('正在加载钢琴音色', 'Loading the piano')}${sound.total ? ` ${sound.done}/${sound.total}` : ''}…` : sound.kind === 'silent' ? sound.reason : sound.kind === 'on' && sound.note ? sound.note : null;
  const soundWarn = sound.kind === 'silent' || (sound.kind === 'on' && !!sound.note);
  const slotText = soundText ?? (empty ? (props.demo ? tr('演示数据没有试听用的音符', 'The demo data has no notes to play') : tr('这一版没有音符，不能试听', 'There are no notes to play in this version')) : null);

  return (
    <section ref={root} className="player" aria-label={tr('回放', 'Playback')} data-sound={sound.kind}>
      <div ref={stage} className="player-stage" hidden={!open} onClick={() => void toggle()} tabIndex={-1}>
        <canvas ref={canvas} style={{ width: `${size.w}px`, height: `${size.h}px` }} role="img" aria-label={`${tr('瀑布流回放：', 'Falling notes: ')}${props.title || UNTITLED}`} />
        <div className="wf-top">
          <ul className="player-legend" aria-label={tr('颜色', 'Colours')}>
            <li>
              <i className="sw rh" />
              {tr('右手', 'Right hand')}
            </li>
            <li>
              <i className="sw lh" />
              {tr('左手', 'Left hand')}
            </li>
            {ghosts && (
              <li>
                <i className="sw ghost" />
                {tr('简化时删掉的音', 'Removed by the simplification')}
              </li>
            )}
          </ul>
          <div className="wf-tools" onClick={(e) => e.stopPropagation()}>
            <label>
              {tr('提前显示', 'Look ahead')}
              <select value={look} onChange={(e) => setLook(Number(e.target.value))}>
                {LOOKAHEADS.map((s) => (
                  <option key={s} value={s}>
                    {s} {tr('秒', 's')}
                  </option>
                ))}
              </select>
            </label>
            <form className="player-jump" onSubmit={onJump}>
              <label>
                {tr('小节', 'Bar')}
                <input type="number" min={firstBar} max={lastBar} step={1} value={jump} placeholder={String(firstBar)} onChange={(e) => setJump(e.target.value)} />
              </label>
              <button type="submit" className="btn small" disabled={empty}>
                {tr('跳转', 'Go')}
              </button>
            </form>
          </div>
        </div>
      </div>

      <div className="player-row">
        <button type="button" className="player-play" onClick={() => void toggle()} disabled={!playing && (busy || empty || loading)} title={playTitle}>
          <Icon kind={playing ? 'pause' : 'play'} />
          <span className="sr-only">{playing ? tr('暂停', 'Pause') : tr('播放', 'Play')}</span>
        </button>
        <button type="button" className="btn ghost icon" onClick={() => seekTo(0)} disabled={empty} title={tr('回到开头（Home）', 'Back to the start (Home)')} aria-label={tr('回到开头', 'Back to the start')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 3v10M13 3.5 6.5 8l6.5 4.5z" />
          </svg>
        </button>
        <span ref={timeText} className="player-time" />
        {slotText && (
          <span className={`player-sound${soundWarn ? ' warn' : ''}`} role="status" title={slotText}>
            {slotText}
          </span>
        )}
        <div ref={scrubBox} className="player-scrub" onPointerMove={hoverScrub} onPointerLeave={() => setScrubTip(null)}>
          <input
            ref={seekBar}
            type="range"
            className="player-seek"
            min={0}
            max={tl.duration}
            step="any"
            defaultValue={0}
            disabled={empty}
            aria-label={tr('播放位置', 'Position')}
            onPointerDown={startScrub}
            onInput={(e) => seekTo(Number(e.currentTarget.value))}
          />
          <div className="player-ticks" aria-hidden="true">
            {ticks.map((p) => (
              <i key={p} style={{ left: `${p}%` }} />
            ))}
          </div>
          {scrubTip && (
            <div className="tip" style={{ left: scrubTip.x, top: -6 }}>
              {scrubTip.text}
            </div>
          )}
        </div>
        <span ref={barText} className="player-bar" title={tr('左右方向键切到上一小节、下一小节', 'The arrow keys go one bar back or forward')} />
        <label className="player-speed">
          <span>{tr('速度', 'Speed')}</span>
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
                {Math.round(s * 100)}%
              </option>
            ))}
          </select>
        </label>
        {original && <Seg label={tr('播放哪一版', 'Version to play')} className="player-version" value={version} options={VERSIONS} onChange={setVersion} />}
        <button type="button" className={`btn small player-wf${open ? ' on' : ''}`} aria-pressed={open} onClick={toggleOpen}>
          {tr('瀑布流', 'Falling notes')}
        </button>
        <div ref={volumeBox} className="player-volume">
          <button type="button" className="btn ghost icon" title={tr('音量', 'Volume')} aria-label={tr('音量', 'Volume')} aria-expanded={volumeOpen} onClick={() => setVolumeOpen((o) => !o)}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.5 6v4h2.5l3.5 3V3L5 6z" />
              {volume > 0 && <path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.5a6 6 0 0 1 0 9" />}
            </svg>
          </button>
          <div className="volume-pop" hidden={!volumeOpen}>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              aria-label={tr('音量', 'Volume')}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                piano.current?.setVolume(v);
              }}
            />
            <span>{Math.round(volume * 100)}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
