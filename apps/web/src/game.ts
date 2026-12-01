/**
 * wmai — a playable maimai simulator on top of a chart engine.
 *
 * The engine owns the playfield: it draws notes, slides, touches and effects straight from its own
 * chart model. This file owns the app around it — song selection, run control, HUD and audio — and
 * tells the engine which notes the judge has already dealt with so they leave the field on the hit
 * rather than on schedule.
 */
import { MainRenderer } from '@wmai/chart-engine/renderers/MainRenderer';
import type { Note as MceNote } from '@wmai/chart-engine/types';
import { AudioEngine, GuideTrack, SoundBank, ButtonCueBank } from '@wmai/audio';
import {
  type Area,
  type ChartSet,
  type Difficulty,
  type HitSound,
  type JudgeSession,
  type Judgment,
  type Layout,
  type InputSource,
  type ButtonPress,
  type Press,
  type Playable,
  JudgeSession as Session,
  areaCenter,
  buttonPos,
  buildPlayables,
  chartTiming,
  isWifi,
  parseMaidata,
  pointAlongPath,
  pads,
  wifiRays,
} from '@wmai/gameplay';
import { TimingTimeline } from '@wmai/chart-engine/core/timing/TimingTimeline';
import { Hud } from './hud';
import { TouchPanelView } from './touch-panel';
import { type SceneSettings, scenePreferences } from './scene';
import { JUDGE_UNIT, clampStep, loadTimingPreferences, saveTimingPreferences, timingClocks } from './timing';
import { guideTimes } from './guide-events';
import { type ResultTimingReport, type RunSettings, timingDetailsHtml, timingDistributionHtml, timingSummaryHtml } from './result-timing';
import { calibrationAdvice, type CalibrationGoal } from './calibration-advice';
import { calibrationResultHtml, calibrationSetupHtml } from './calibration-guide';
import { LatencyRecorder, type LatencySample } from './input-latency';
import { latencyHtml } from './latency-view';
import { ButtonCueStatistics } from './button-feedback';
import { InputManager } from '@wmai/gameplay';
import { type AdxSong, readAdx, readAdxFile, readAdxUrl } from './sources/adx';
import {
  type Catalog,
  type CatalogEntry,
  coverUrl,
  entryLevels,
  fetchEntrySong,
  loadCatalog,
  fetchCatalogEntry,
} from './sources/catalog';
import { makeThumb } from './sources/thumb';
import { serial } from './serial';
import { type ScoreRecord, library, packageId } from './storage';

/* ── Speed: the engine's own 3-9 hi-speed scale ── */
const SP_MIN = 3, SP_MAX = 9, SP_STEP = 0.5, SP_DEF = 6;
/** Engine constants: approach time at hi-speed 1.0, and its internal conversion factor. */
const BASE_APPROACH_MS = 2250, HS_FACTOR = (2 / 3) * 0.9;

/**
 * A bare id is a catalogue id without its prefix, so `/play/<id>` can be shared by hand. Other
 * schemes keep their prefix exact, and library ids (`sha8:len:name`) never satisfy the catalogue
 * alphabet because of their colons. Returns `''` when the id is not a bare catalogue id.
 */
function catalogKey(id: string): string {
  if (id.startsWith('adxdl:')) return id.slice('adxdl:'.length);
  if (id.startsWith('builtin:') || id.startsWith('url:')) return '';
  return /^[A-Za-z0-9._~-]{1,256}$/.test(id) ? id : '';
}

/** Seconds of music replayed before a resume, and the count-in that precedes it. */
const REWIND = 1.0;
const COUNT_IN = 3;

const CALIB_INTERVAL = 0.5;

type State = 'loading' | 'load-error' | 'importing' | 'select' | 'online' | 'ready' | 'playing' | 'paused' | 'countdown' | 'result' | 'calibrate';

/**
 * The screens the URL owns. Phases inside a run (ready → playing → paused → result) are not routes
 * except for their entry points, so a deep link always lands on something that can be played.
 */
export type Screen =
  | { name: 'select' }
  | { name: 'online' }
  | { name: 'play'; id: string }
  | { name: 'result'; id: string }
  | { name: 'calibrate'; id: string };

type Navigate = (path: string, replace?: boolean) => void;

/** Screen → URL, the one place that knows the shape of the site. */
export function pathOf(s: Screen): string {
  switch (s.name) {
    case 'select': return '/';
    case 'online': return '/online';
    case 'play': return `/play/${encodeURIComponent(s.id)}`;
    case 'result': return `/result/${encodeURIComponent(s.id)}`;
    case 'calibrate': return `/play/${encodeURIComponent(s.id)}/calibrate`;
  }
}

/** One row of the song list: the built-in demo, or an imported package. */
interface Entry {
  id: string;
  title: string;
  artist: string;
  levels: Record<number, string>;
  cover?: string;
  load(signal?: AbortSignal): Promise<AdxSong>;
}

export class Game {
  private hud!: Hud;
  private canvas!: HTMLCanvasElement;
  private renderer!: MainRenderer;
  private touchPanel!: TouchPanelView;

  private audio = new AudioEngine();
  private sfx = new SoundBank();
  private guide = new GuideTrack((when) => this.sfx.play('tick', when, 0.22));
  private input = new InputManager();
  private buttonCue = new ButtonCueBank();
  private buttonCueEnabled = false;
  private cueStats = new ButtonCueStatistics();

  private set!: ChartSet;
  private diffIdx = 0;
  private notes: Playable[] = [];
  private judge: JudgeSession | null = null;
  /** Notes the engine should stop drawing, and notes that earned their hit effect. */
  private consumed = new WeakSet<MceNote>();
  private hitOk = new WeakSet<MceNote>();
  private starGone = new WeakSet<MceNote>();
  /** Holds the player currently has a finger (or key) on — drives the engine's glow and ripples. */
  private held = new Set<MceNote>();

  private entries: Entry[] = [];
  private selIdx = 0;
  private entryId = '';
  private current: AdxSong | null = null;
  private loadController: AbortController | null = null;
  private loadingId = '';
  private loadingStage = '正在读取谱面';
  private loadError = '';
  private loadReturn: 'select' | 'online' = 'select';
  private scores = new Map<string, ScoreRecord>();
  private newRecord = false;
  private runSettings: RunSettings | null = null;
  private runNoteCounts: { total: number; keys: number } | null = null;
  private runSettingsChanged = false;
  private runPaused = false;
  private timingReport: ResultTimingReport | null = null;
  private resultPanel: 'summary' | 'details' | 'histogram' | 'calibration' = 'summary';
  private calibrationGuideOpen = false;
  private latency = new LatencyRecorder();
  private latencyEnabled = false;
  private latencyOpen = false;
  private activeLatency: LatencySample | null = null;
  private pausedAt = 0;
  private countUntil = 0;
  private catalog: Catalog | null = null;
  private catalogVersion = 0;
  private catalogController: AbortController | null = null;
  private catalogSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private onlineQuery = '';
  private onlineBusy = false;
  private onlineNextOffset: number | null = null;
  private importVersion = 0;
  private online: CatalogEntry[] = [];
  private onlineSel = 0;
  private onlineInput: HTMLInputElement | null = null;
  private savedIds = new Set<string>();
  private filePicker!: HTMLInputElement;

  private state: State = 'loading';
  private speed = SP_DEF;
  private scene = scenePreferences(null);
  private sceneOpen = false;
  private timingOpen = false;
  private guideEnabled = false;
  private hitEnabled = true;
  private timingNeedsCalibration = false;
  private offset = 0;
  /** Integer tenths of a 60Hz arcade frame: A = 音押, B = 目押. */
  private judgeA = 0;
  private judgeB = 0;
  private calib: { clicks: number[]; next: number; taps: number[] } | null = null;
  private serialWanted = false;
  private panelTick = 0;
  private endTimer = 0;
  private lastFrame = 0;
  private nav: Navigate = () => {};
  private route: Screen = { name: 'select' };
  private booted = false;

  get diff(): Difficulty { return this.set.difficulties[this.diffIdx]; }
  /** Seconds a note spends approaching, matching the engine's own hi-speed maths. */
  get approach() { return BASE_APPROACH_MS / (this.speed * HS_FACTOR) / 1000; }

  async init(host: HTMLElement) {
    this.hud = new Hud(host);
    this.hud.onAction = (a) => this.act(a);
    this.canvas = document.createElement('canvas');
    this.hud.field.appendChild(this.canvas);
    this.renderer = new MainRenderer(this.canvas);
    this.touchPanel = new TouchPanelView(this.hud.field);
    this.renderer.setPreviewOverlays(false);   // BPM / beat / counters belong to the previewer

    this.loadPrefs();
    this.applyScene();
    // Preview FX run on chart time, not on real judgments; the HUD owns live hit feedback.
    this.renderer.setShowHitEffect(false);
    this.renderer.setShowFireworks(false);
    this.input.init(this.canvas, () => this.layout());
    this.input.onAreaChange = (area, held) => {
      if (this.state === 'playing' && document.visibilityState === 'visible') this.touchPanel.setHeld(area, held);
    };
    this.initSerial();
    await this.audio.init();
    const ctx = this.audio.context;
    if (ctx && this.audio.output) {
      await this.sfx.init(ctx, this.audio.output);
      try { this.buttonCue.init(ctx, this.audio.output); } catch { /* Optional feedback must not block play. */ }
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') {
        this.stopButtonCue();
        this.touchPanel.clear();
      } else if (this.state === 'playing') {
        this.syncTouchFeedback();
      }
    });

    this.initFileInput();
    const q = new URLSearchParams(location.search);
    if (q.has('mute')) this.audio.volume = 0;
    await this.refreshLibrary();
    /* the router picked a screen while we were still loading; honour it now that we are ready */
    this.booted = true;

    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.bindKeys();
    this.canvas.addEventListener('click', () => this.click());

    const loop = () => { this.frame(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    // Deep-link loading must not block Escape/cancel or resize handling.
    await this.enter(this.route);
  }

  /* ──────── hand console ──────── */

  /**
   * A console only ever reports the inner screen, so its `A` sensors have to stand in for the eight
   * buttons as well — otherwise nothing on the outer ring can be hit.
   */
  private initSerial() {
    serial.onSensor = (area, down, at) => {
      if (down) this.input.panelDown(area, at);
      else this.input.panelUp(area);
    };
    serial.onChange = () => this.showCard();
    /* a port granted in an earlier session reattaches without the picker popping up */
    if (this.serialWanted) void serial.connectKnown().catch(() => {});
  }

  private get panelNote(): string {
    if (serial.status === 'on') {
      const label = serial.label;
      return `已连接${label ? ` ${label}` : ''} · ${serial.rateHz} Hz · 帧 ${serial.framesRead} · 按住 ${serial.heldCount}`;
    }
    if (serial.status === 'connecting') return '连接中';
    if (serial.status === 'error') return serial.lastError || '连接失败';
    return '未连接';
  }

  private async toggleSerial() {
    if (serial.status === 'on') {
      await serial.disconnect();
      this.input.panelClear();
      this.save('wmai_serial', 0);
      return;
    }
    const ok = await serial.connect();
    if (!ok) this.input.panelClear();
    this.save('wmai_serial', ok ? 1 : 0);
    if (!ok && serial.status === 'error') this.hud.setStatus(serial.lastError);
  }

  /* ──────── routing ──────── */

  /** Handed in by the shell: the router, not this class, decides what the address bar says. */
  setNavigator(nav: Navigate) { this.nav = nav; }

  /** Only the URL changes here; the route component turns it back into enter(). */
  private go(s: Screen, replace = false) {
    this.route = s;
    this.nav(pathOf(s), replace);
  }

  /** Route components call this on mount and on every URL change. */
  async applyRoute(s: Screen) {
    this.route = s;
    if (this.booted) await this.enter(s);
  }

  private async enter(s: Screen) {
    this.cancelCatalogRequest();
    this.stopButtonCue();
    this.touchPanel.clear();
    this.loadController?.abort();
    this.loadController = null;
    this.sceneOpen = false;
    this.timingOpen = false;
    this.calibrationGuideOpen = false;
    this.latencyOpen = false;
    if (s.name !== 'result') this.resultPanel = 'summary';
    this.guide.stop();
    this.catalogVersion++;
    this.importVersion++;
    this.hud.clearFeedback();
    switch (s.name) {
      case 'select':
        this.audio.stop();
        this.state = 'select';
        this.showCard();
        break;
      case 'online':
        await this.openOnline();
        break;
      case 'play':
        await this.openSong(s.id);
        break;
      case 'result':
        /* a bare result link only means something for the run still in memory */
        if (!this.judge || !this.timingReport || this.entryId !== s.id) { this.go({ name: 'play', id: s.id }, true); return; }
        this.state = 'result';
        this.showCard();
        break;
      case 'calibrate':
        if (!this.audio.context) { this.go({ name: 'play', id: s.id }, true); return; }
        this.beginCalibration();
        break;
    }
  }

  /** Load an entry by id; a link that names the song already loaded just re-arms it. */
  private async openSong(id: string) {
    if (this.entryId === id && this.current && this.set) {
      this.state = 'ready';
      this.showCard();
      return;
    }
    const controller = new AbortController();
    this.loadController = controller;
    const { signal } = controller;
    if (this.state === 'online' || this.state === 'select') this.loadReturn = this.state;
    const catalogId = catalogKey(id);
    this.loadingId = id;
    this.loadingStage = catalogId ? '正在查找在线谱面' : '正在读取谱面';
    this.loadError = '';
    // Audio preparation replaces the old track; it can no longer be re-armed from memory.
    this.entryId = '';
    this.guide.stop();
    this.audio.stop();
    this.state = 'loading';
    this.showCard();
    let song: AdxSong | null = null;
    let canonical = id;
    try {
      if (id.startsWith('url:')) song = await readAdxUrl(id.slice(4), signal);
      else {
        const entry = this.entries.find((e) => e.id === id);
        if (entry) song = await entry.load(signal);
        else if (catalogId) {
          const online = await this.onlineById(`adxdl:${catalogId}`, signal);
          signal.throwIfAborted();
          if (!online) throw new Error('没有这首曲子');
          this.loadingStage = '正在下载谱面';
          this.showCard();
          song = await fetchEntrySong(online, signal);
          canonical = `adxdl:${online.id}`;
        } else if (id.startsWith('builtin:')) song = await this.loadFolder(id.slice(8), signal);
        else throw new Error('没有这首曲子');
      }
      signal.throwIfAborted();
      await this.play(song, canonical, signal);
      song = null; // adopted by play(); only rejected/stale packages are released here
      this.loadingId = canonical;
      // Point the address bar at the canonical id so a copied link is unambiguous; replacing keeps
      // the back button on the screen the bare link was opened from.
      if (canonical !== id) this.go({ name: 'play', id: canonical }, true);
    } catch (err) {
      song?.release();
      if (signal.aborted) return;
      this.loadError = (err as Error).message || '网络连接失败';
      this.state = 'load-error';
    } finally {
      if (this.loadController === controller) this.loadController = null;
    }
    if (!signal.aborted) this.showCard();
  }

  private resize() {
    this.renderer.resize();
    this.renderer.setHiSpeed(this.speed);
    this.touchPanel.setLayout(this.layout());
    if (this.state !== 'playing') this.renderer.renderEmptyStage();
  }

  private layout(): Layout {
    const c = this.renderer.getRenderContext();
    return { cx: c.centerX, cy: c.centerY, radius: c.radius };
  }

  /** Restore held input visuals without inventing a fresh touch or changing input state. */
  private syncTouchFeedback() {
    this.touchPanel.clear();
    for (const area of ['C' as Area, ...pads(this.layout()).map(p => p.area)]) {
      this.touchPanel.setHeld(area, this.input.isAreaHeld(area), false);
    }
  }

  /* ──────── input bindings ──────── */

  private bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (this.latencyOpen) {
        if (e.code === 'Escape') { this.latencyOpen = false; this.showCard(); e.preventDefault(); }
        else if (e.code === 'KeyR' && this.state === 'result') this.start();
        return;
      }
      if (this.calibrationGuideOpen && this.state === 'ready') {
        if (e.code === 'Escape') { this.calibrationGuideOpen = false; this.showCard(); e.preventDefault(); }
        return;
      }
      if (this.resultPanel !== 'summary' && this.state === 'result') {
        if (e.code === 'Escape') { this.resultPanel = 'summary'; this.showCard(); e.preventDefault(); }
        else if (e.code === 'KeyR') this.start();
        return;
      }
      if (this.timingOpen) {
        if (e.code === 'Escape') { this.timingOpen = false; this.showCard(); e.preventDefault(); }
        else if (e.code === 'BracketLeft') this.changeJudge(-1, 0);
        else if (e.code === 'BracketRight') this.changeJudge(1, 0);
        else if (e.code === 'Comma') this.changeJudge(0, -1);
        else if (e.code === 'Period') this.changeJudge(0, 1);
        return;
      }
      if (this.sceneOpen) {
        if (e.code === 'Escape') { this.sceneOpen = false; this.showCard(); e.preventDefault(); }
        return;
      }
      if (e.code === 'KeyO') { this.filePicker.click(); return; }
      if (e.code === 'KeyP') { void this.toggleSerial(); return; }
      if (e.code === 'KeyB' && this.state === 'ready') {
        this.input.panelButtons = !this.input.panelButtons;
        this.save('wmai_panelkeys', this.input.panelButtons ? 1 : 0);
        this.showCard();
        return;
      }
      if (this.state === 'calibrate') {
        if (e.code === 'Enter') this.applyCalibration();
        else if (e.code === 'Escape') this.endCalibration();
        return;
      }
      if (this.state === 'loading' || this.state === 'load-error') {
        if (e.code === 'Escape') this.go({ name: this.loadReturn });
        else if (this.state === 'load-error' && e.code === 'Enter') void this.openSong(this.loadingId);
        return;
      }
      if (this.state === 'online') return;   // its own input owns the keyboard
      if (this.state === 'select') {
        if (e.code === 'Tab') { e.preventDefault(); this.go({ name: 'online' }); return; }
        if (e.code === 'ArrowUp') this.selIdx = Math.max(0, this.selIdx - 1);
        else if (e.code === 'ArrowDown') this.selIdx = Math.min(this.entries.length - 1, this.selIdx + 1);
        else if (e.code === 'Enter' || e.code === 'Space') { void this.choose(this.selIdx); return; }
        else if (e.code === 'Delete' || e.code === 'Backspace') { void this.removeSelected(); return; }
        else return;
        this.showCard();
        return;
      }
      if (this.state === 'playing') {
        if (e.code === 'Escape') this.pause();
        return;
      }
      if (this.state === 'countdown') return;
      if (this.state === 'paused') {
        if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') this.resume();
        else if (e.code === 'KeyR') this.start();
        else if (e.code === 'KeyQ') { this.audio.stop(); this.go({ name: 'select' }); }
        return;
      }
      if (this.state === 'result' && e.code === 'KeyR') { this.start(); return; }
      if (e.code === 'Space') {
        // Native control activation must win over the whole-screen start/exit shortcut.
        if (e.target instanceof Element && e.target.closest('button, input, select, textarea, a[href], summary, [role="button"], [contenteditable="true"]')) return;
        this.click(); return;
      }
      if (this.state === 'ready' && e.code === 'Escape') {
        if (this.sceneOpen) { this.sceneOpen = false; this.showCard(); }
        else this.go({ name: 'select' });
        return;
      }
      if (this.state !== 'ready') return;
      if (e.code === 'ArrowUp') this.cycleDiff(1);
      else if (e.code === 'ArrowDown') this.cycleDiff(-1);
      else if (e.code === 'ArrowRight') this.changeSpeed(SP_STEP);
      else if (e.code === 'ArrowLeft') this.changeSpeed(-SP_STEP);
      else if (e.code === 'Minus') this.changeOffset(-0.005);
      else if (e.code === 'Equal') this.changeOffset(0.005);
      else if (e.code === 'BracketLeft') { this.changeJudge(-1, 0); return; }
      else if (e.code === 'BracketRight') { this.changeJudge(1, 0); return; }
      else if (e.code === 'Comma') { this.changeJudge(0, -1); return; }
      else if (e.code === 'Period') { this.changeJudge(0, 1); return; }
      else if (e.code === 'KeyK') this.startCalibration();
      else return;
      this.showCard();
    });
  }

  private click() {
    if (this.state === 'ready' && !this.sceneOpen && !this.timingOpen && !this.latencyOpen) this.start();
    else if (this.state === 'result') this.go({ name: 'select' });
  }

  /**
   * The same actions the keys perform, for a device without a keyboard. `backdrop` is a tap on the
   * dimmed field behind a card: it does the one obvious thing for that screen and nothing else.
   */
  private act(a: string) {
    switch (a) {
      case 'backdrop':
        if (this.latencyOpen) { this.latencyOpen = false; this.showCard(); return; }
        if (this.state === 'ready' && this.calibrationGuideOpen) { this.calibrationGuideOpen = false; this.showCard(); return; }
        if (this.state === 'ready' && !this.sceneOpen && !this.timingOpen) this.start();
        else if (this.state === 'result' && this.resultPanel !== 'summary') { this.resultPanel = 'summary'; this.showCard(); }
        else if (this.state === 'result' || this.state === 'paused') this.quit();
        return;
      case 'pause': if (this.state === 'playing') this.pause(); return;
      case 'start': if (this.state === 'ready' && !this.latencyOpen) this.start(); return;
      case 'latency':
        if (this.state === 'ready' || this.state === 'result') {
          this.sceneOpen = this.timingOpen = this.calibrationGuideOpen = false;
          this.latencyOpen = true; this.showCard();
        }
        return;
      case 'latencyclose': this.latencyOpen = false; this.showCard(); return;
      case 'latencytoggle': if (this.latencyOpen) this.setLatencyDiagnostics(!this.latencyEnabled); return;
      case 'resultdetails': if (this.state === 'result' && this.timingReport) { this.resultPanel = 'details'; this.showCard(); } return;
      case 'resulthistogram': if (this.state === 'result' && this.timingReport) { this.resultPanel = 'histogram'; this.showCard(); } return;
      case 'resultsummary': this.resultPanel = 'summary'; this.showCard(); return;
      case 'calibrationguide':
        if (this.state === 'ready') { this.sceneOpen = false; this.timingOpen = false; this.calibrationGuideOpen = true; this.showCard(); }
        else if (this.state === 'result' && this.timingReport) { this.resultPanel = 'calibration'; this.showCard(); }
        return;
      case 'calibrationclose': this.calibrationGuideOpen = false; this.showCard(); return;
      case 'calibrationtiming':
        if (this.state === 'ready') { this.calibrationGuideOpen = false; this.timingOpen = true; this.showCard(); }
        return;
      case 'calibrationready': if (this.state === 'result' && this.entryId) this.go({ name: 'play', id: this.entryId }); return;
      case 'trialrhythm': this.startCalibrationTrial('rhythm'); return;
      case 'trialvisual': this.startCalibrationTrial('visual'); return;
      case 'restart': this.start(); return;
      case 'resume': if (this.state === 'paused') this.resume(); return;
      case 'retryload': if (this.state === 'load-error') void this.openSong(this.loadingId); return;
      case 'back':
        if (this.state === 'loading' || this.state === 'load-error') this.go({ name: this.loadReturn });
        else this.quit();
        return;
      case 'quit': this.quit(); return;
      case 'online': this.go({ name: 'online' }); return;
      case 'catalogrefresh': if (this.state === 'online') void this.refreshCatalog(); return;
      case 'catalogmore': if (this.state === 'online' && !this.onlineBusy && this.onlineNextOffset !== null) void this.requestOnlinePage(false, true); return;
      case 'import': this.filePicker.click(); return;
      case 'diffup': this.cycleDiff(1); this.showCard(); return;
      case 'diffdn': this.cycleDiff(-1); this.showCard(); return;
      case 'spup': this.changeSpeed(SP_STEP); this.showCard(); return;
      case 'spdn': this.changeSpeed(-SP_STEP); this.showCard(); return;
      case 'jaup': case 'jadn': case 'jbup': case 'jbdn': {
        /* the labels are per-axis; the step is always one tenth */
        const dir = a === 'jadn' || a === 'jbdn' ? -1 : 1;
        this.changeJudge(a[1] === 'a' ? dir : 0, a[1] === 'b' ? dir : 0);
        return;
      }
      case 'timing': if (this.state === 'ready') { this.timingOpen = true; this.showCard(); } return;
      case 'timingclose': this.timingOpen = false; this.showCard(); return;
      case 'timingreset': this.setJudgeAB(0, 0); return;
      case 'timingack': this.timingNeedsCalibration = false; this.saveJudgePreferences(); this.showCard(); return;
      case 'scene': if (this.state === 'ready') { this.sceneOpen = true; this.showCard(); } return;
      case 'sceneclose': this.sceneOpen = false; this.showCard(); return;
      case 'calib': this.startCalibration(); return;
      case 'calapply': this.applyCalibration(); return;
      case 'calcancel': this.endCalibration(); return;
    }
  }

  private quit() {
    this.stopButtonCue();
    this.touchPanel.clear();
    this.guide.stop();
    this.audio.stop();
    this.go({ name: 'select' });
  }

  private async removeSelected() {
    const entry = this.entries[this.selIdx];
    if (!entry || entry.id.startsWith('builtin:')) return;
    await library.remove(entry.id);
    await this.refreshLibrary();
    this.selIdx = Math.min(this.selIdx, this.entries.length - 1);
    this.showCard();
  }

  /* ──────── preferences ──────── */

  private loadPrefs() {
    const num = (k: string) => parseFloat(localStorage.getItem(k) ?? '');
    try {
      const v = num('wmai_speed');
      if (v >= SP_MIN && v <= SP_MAX) this.speed = v;
      const o = num('wmai_offset');
      if (Number.isFinite(o)) this.offset = o;
      const timing = loadTimingPreferences(localStorage);
      this.judgeA = timing.a;
      this.judgeB = timing.b;
      this.guideEnabled = timing.guide;
      this.hitEnabled = timing.hit;
      this.timingNeedsCalibration = timing.needsCalibration;
      this.serialWanted = localStorage.getItem('wmai_serial') === '1';
      this.input.panelButtons = localStorage.getItem('wmai_panelkeys') !== '0';
      try { this.scene = scenePreferences(JSON.parse(localStorage.getItem('wmai_scene') ?? 'null')); }
      catch { this.scene = scenePreferences(null); }
    } catch { /* private mode */ }
  }

  private save(k: string, v: number | string) { try { localStorage.setItem(k, String(v)); } catch { /* ignore */ } }

  /** One internal step is 0.1 arcade frame (1/600 second), independent of display FPS. */
  private get shiftA() { return this.judgeA * JUDGE_UNIT; }
  private get shiftB() { return this.judgeB * JUDGE_UNIT; }

  private changeJudge(a: number, b: number) {
    if (a || b) this.markRunSettingsChanged();
    this.judgeA = clampStep(this.judgeA + a);
    this.judgeB = clampStep(this.judgeB + b);
    this.saveJudgePreferences();
    if (this.judge) this.judge.lateSec = this.shiftB;
    this.showCard();
  }

  private saveJudgePreferences() {
    try {
      saveTimingPreferences(localStorage, {
        version: 2, a: this.judgeA, b: this.judgeB,
        guide: this.guideEnabled, hit: this.hitEnabled, needsCalibration: this.timingNeedsCalibration,
      });
    } catch { /* localStorage itself may be unavailable */ }
  }

  get timingSounds() { return { guide: this.guideEnabled, hit: this.hitEnabled }; }

  setTimingSounds(guide: boolean, hit: boolean) {
    const changed = this.guideEnabled !== guide;
    if (changed || this.hitEnabled !== hit) this.markRunSettingsChanged();
    this.guideEnabled = guide;
    this.hitEnabled = hit;
    if (!guide) this.guide.stop();
    else if (changed && this.state === 'playing') this.guide.reset(this.audio.currentTime - this.offset - this.shiftA);
    this.saveJudgePreferences();
    this.syncButtonCueControls();
  }

  get buttonCueReport() { return this.cueStats.snapshot(); }

  /** Session-only opt-in, independent of guide/hit and never a judgment-input shortcut. */
  setButtonCue(enabled: boolean): boolean {
    if (this.state !== 'ready' && this.state !== 'result') return false;
    this.buttonCueEnabled = enabled;
    this.input.onButtonPress = enabled ? press => this.playButtonCue(press) : null;
    if (!enabled) this.stopButtonCue();
    this.syncButtonCueControls();
    if (this.state === 'result' && this.resultPanel === 'calibration' && !this.latencyOpen) this.showCard();
    return true;
  }

  private syncButtonCueControls() {
    if (!this.timingOpen) return;
    const control = document.querySelector<HTMLInputElement>('.wmai-timing [aria-label="即时按键音"]');
    if (control) control.checked = this.buttonCueEnabled;
    const warning = document.querySelector<HTMLElement>('.wmai-timing [data-button-cue-warning]');
    if (warning) warning.hidden = !(this.buttonCueEnabled && this.hitEnabled);
  }

  get sceneSettings(): SceneSettings { return { ...this.scene }; }

  setSceneSettings(value: unknown) {
    this.scene = scenePreferences(value);
    this.save('wmai_scene', JSON.stringify(this.scene));
    this.applyScene();
    if (this.state === 'ready') this.renderer.renderEmptyStage();
  }

  private applyScene() {
    this.renderer.setJudgmentLineDesign(this.scene.line);
    this.hud.setBackgroundBrightness(this.scene.brightness);
    this.hud.setFeedback(this.scene.feedback);
    this.touchPanel.setEnabled(this.scene.sensors, this.scene.touchFeedback);
  }

  private changeSpeed(d: number) {
    const previous = this.speed;
    this.speed = Math.round(Math.max(SP_MIN, Math.min(SP_MAX, this.speed + d)) * 10) / 10;
    if (previous !== this.speed) this.markRunSettingsChanged();
    this.renderer.setHiSpeed(this.speed);
    this.save('wmai_speed', this.speed);
  }

  private changeOffset(d: number) { this.setOffset(this.offset + d); }

  /** Debug / automation surface: both tunings in whole 0.1 steps, and a setter for them. */
  get judgeTuning() { return { a: this.judgeA / 10, b: this.judgeB / 10 }; }

  setJudgeAB(a: number, b: number) {
    const previousA = this.judgeA, previousB = this.judgeB;
    this.judgeA = clampStep(a * 10);
    this.judgeB = clampStep(b * 10);
    if (previousA !== this.judgeA || previousB !== this.judgeB) this.markRunSettingsChanged();
    this.saveJudgePreferences();
    if (previousA !== this.judgeA && this.guideEnabled && this.state === 'playing') {
      this.guide.reset(this.audio.currentTime - this.offset - this.shiftA);
    }
    if (this.judge) this.judge.lateSec = this.shiftB;
    this.showCard();
  }

  private setOffset(sec: number) {
    const previous = this.offset;
    this.offset = Math.max(-0.3, Math.min(0.3, Math.round(sec * 1000) / 1000));
    if (previous !== this.offset) this.markRunSettingsChanged();
    this.save('wmai_offset', this.offset);
  }

  /* ──────── songs ──────── */

  /**
   * `builtin:<dir>` charts are test fixtures (see `apps/web/test/fixtures/songs`), routed from disk
   * by the browser suite. Nothing under `public/` ships a chart any more; playable songs come from
   * the library or the online catalogue.
   */
  private async loadFolder(dir: string, signal?: AbortSignal): Promise<AdxSong> {
    const res = await fetch(`/songs/${dir}/maidata.txt`, { signal });
    if (!res.ok) throw new Error(`/songs/${dir}: HTTP ${res.status}`);
    return { name: dir, maidata: await res.text(), trackUrl: `/songs/${dir}/track.mp3`, release() {} };
  }

  /** Adopt only after both parsing and audio succeed; stale/failed loads cannot re-arm a song. */
  private async play(song: AdxSong, id: string, signal: AbortSignal) {
    const set = parseMaidata(song.maidata);
    if (!set.difficulties.length) throw new Error('谱面中没有可解析的难度，请检查 maidata.txt');
    signal.throwIfAborted();
    this.loadingStage = '谱面已就绪，正在准备音频';
    this.showCard();
    await this.audio.loadTrack(song.trackUrl, signal);
    signal.throwIfAborted();
    this.current?.release();
    this.current = song;
    this.entryId = id;
    this.set = set;
    this.diffIdx = set.difficulties.length - 1;
    this.notes = this.diff.notes;
    this.judge = null;
    this.runSettings = null;
    this.runNoteCounts = null;
    this.timingReport = null;
    this.resultPanel = 'summary';
    this.calibrationGuideOpen = false;
    this.latencyOpen = false;
    this.latency.reset();
    this.cueStats.reset();
    this.touchPanel.clear();
    this.activeLatency = null;
    this.hud.setBackground(song.bgUrl ?? null);
    this.hud.setCombo(0);
    this.hud.setScore('');
    this.renderer.setIsPlaying(false);
    this.renderer.renderEmptyStage();
    this.state = 'ready';
  }

  private async refreshLibrary() {
    const [songs, scores] = await Promise.all([library.songs(), library.scores()]);
    this.scores = new Map(scores.map((s) => [`${s.songId}/${s.diff}`, s]));
    this.savedIds = new Set(songs.map((s) => s.id));
    this.entries = songs.map((rec): Entry => ({
      id: rec.id, title: rec.title, artist: rec.artist, levels: rec.levels, cover: rec.cover,
      load: async () => {
        if (rec.loose) {
          const { maidata, audio, bg } = rec.loose;
          const trackUrl = URL.createObjectURL(audio);
          const bgUrl = bg ? URL.createObjectURL(bg) : undefined;
          return {
            name: rec.name, maidata, trackUrl, bgUrl, audioBlob: audio, bgBlob: bg,
            release() { URL.revokeObjectURL(trackUrl); if (bgUrl) URL.revokeObjectURL(bgUrl); },
          };
        }
        return readAdx(await rec.bytes!.arrayBuffer(), rec.name);
      },
    }));
  }

  private initFileInput() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.adx,.zip';
    input.multiple = true;
    input.style.display = 'none';
    input.addEventListener('change', () => { if (input.files?.length) void this.openFiles([...input.files]); });
    document.body.appendChild(input);
    this.filePicker = input;

    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) void this.openFiles(files);
    });
  }

  /** Import packages into the library; the bytes stay, so they survive a reload. */
  async openFiles(files: File[]) {
    const packages = files.filter((f) => /\.(adx|zip)$/i.test(f.name));
    if (!packages.length) return;
    this.cancelCatalogRequest();
    this.stopButtonCue();
    this.touchPanel.clear();
    this.loadController?.abort();
    this.loadController = null;
    this.catalogVersion++;
    this.guide.stop();
    this.audio.stop();
    const version = ++this.importVersion;
    const back = this.state === 'loading' || this.state === 'load-error' || this.state === 'importing'
      ? 'select' : this.state;
    this.state = 'importing';
    this.hud.showCard(`<h1>导入中</h1><h2>${packages.length} 个谱面包</h2>`);
    let added = 0;
    for (const file of packages) {
      try {
        const bytes = await file.arrayBuffer();
        const song = await readAdx(bytes, file.name.replace(/\.(adx\.)?zip$/i, '').replace(/\.adx$/i, ''));
        const set = parseMaidata(song.maidata);
        const levels: Record<number, string> = {};
        for (const d of set.difficulties) levels[d.index] = d.level;
        const cover = song.bgBlob ? await makeThumb(song.bgBlob) : undefined;
        song.release();
        await library.put({
          id: await packageId(bytes, song.name), name: song.name,
          title: set.title, artist: set.artist, levels, cover,
          bytes: new Blob([bytes]), addedAt: Date.now(),
        });
        added++;
      } catch (err) {
        console.warn('[library] import failed:', file.name, err);
      }
    }
    await this.refreshLibrary();
    if (version !== this.importVersion || this.state !== 'importing') return;
    this.selIdx = added ? 1 : this.selIdx;   // newest import sits right after the built-in
    if (added || back === 'select') {
      // A navigation to the current URL does not remount the route effect.
      if (this.route.name === 'select') { this.state = 'select'; this.showCard(); }
      else this.go({ name: 'select' });
    } else if (back === 'online') await this.openOnline();
    else { this.state = back; this.showCard(); }
  }

  /* ──────── online catalogue ──────── */

  /** Resolve deep links by ID, never by downloading the entire catalogue. */
  private async onlineById(id: string, signal?: AbortSignal): Promise<CatalogEntry | null> {
    if (!id.startsWith('adxdl:')) return null;
    signal?.throwIfAborted();
    const key = id.slice('adxdl:'.length);
    const known = this.online.find(e => e.id === key) ?? this.catalog?.entries.find(e => e.id === key);
    if (known) return known;
    try { return await fetchCatalogEntry(key, signal); }
    catch (err) {
      signal?.throwIfAborted();
      throw new Error(`目录载入失败：${(err as Error).message}`);
    }
  }

  private cancelCatalogRequest() {
    if (this.catalogSearchTimer !== null) clearTimeout(this.catalogSearchTimer);
    this.catalogSearchTimer = null;
    this.catalogController?.abort();
    this.catalogController = null;
    this.onlineBusy = false;
  }

  private async openOnline() {
    this.cancelCatalogRequest();
    this.state = 'online';
    this.onlineQuery = '';
    this.online = [];
    this.onlineSel = 0;
    this.onlineNextOffset = null;
    this.showOnline('载入目录…');
    await this.requestOnlinePage();
  }

  private async requestOnlinePage(force = false, append = false) {
    if (this.state !== 'online') return;
    if (this.catalogSearchTimer !== null) clearTimeout(this.catalogSearchTimer);
    this.catalogSearchTimer = null;
    this.catalogController?.abort();
    const controller = new AbortController();
    this.catalogController = controller;
    const version = ++this.catalogVersion;
    const query = this.onlineQuery;
    const offset = append ? this.onlineNextOffset : 0;
    if (offset === null) return;
    this.onlineBusy = true;
    this.setOnlineNotice(force ? '刷新目录…' : append ? '载入更多…' : '搜索目录…');
    this.syncOnlineActions();
    try {
      const catalog = await loadCatalog(force, {
        query, offset, revision: append ? this.catalog?.revision : undefined, signal: controller.signal,
      });
      if (version !== this.catalogVersion || this.state !== 'online' || controller.signal.aborted) return;
      this.catalog = catalog;
      this.online = append ? [...this.online, ...catalog.entries] : catalog.entries;
      if (!append) this.onlineSel = 0;
      this.onlineNextOffset = catalog.nextOffset ?? null;
      this.onlineBusy = false;
      this.setOnlineNotice(catalog.stale ? '当前为缓存目录；上游暂不可用或正在更新。' : '');
      this.renderOnlineList(append);
      this.updateOnlineSummary();
    } catch (err) {
      if (version !== this.catalogVersion || this.state !== 'online' || controller.signal.aborted) return;
      if (append && (err as { code?: string }).code === 'CATALOG_CHANGED') {
        this.online = [];
        this.onlineNextOffset = null;
        await this.requestOnlinePage(false, false);
        return;
      }
      this.onlineBusy = false;
      this.setOnlineNotice(`${force ? '刷新失败' : '目录载入失败'}：${(err as Error).message}`);
      this.renderOnlineList(true);
    } finally {
      if (this.catalogController === controller) this.catalogController = null;
      if (version === this.catalogVersion && this.state === 'online') {
        this.onlineBusy = false;
        this.syncOnlineActions();
      }
    }
  }

  private setOnlineNotice(text: string) {
    const notice = this.onlineInput?.parentElement?.querySelector<HTMLElement>('.wmai-catalog-notice');
    if (notice) notice.textContent = text;
  }

  private updateOnlineSummary() {
    const card = this.onlineInput?.parentElement, cat = this.catalog;
    if (!card || !cat) return;
    const summary = card.querySelector('[data-catalog-summary]');
    if (summary) summary.textContent = `${cat.total ?? cat.entries.length} 首 · 匹配 ${cat.matched ?? cat.entries.length} 首 · 已显示 ${this.online.length} 首 · 更新于 ${cat.generatedAt.slice(0, 10)}${cat.stale ? ' · 缓存' : ''}`;
    const credit = card.querySelector('[data-catalog-credit]');
    if (credit) credit.textContent = cat.attribution;
  }

  private syncOnlineActions() {
    const more = this.onlineInput?.parentElement?.querySelector<HTMLButtonElement>('[data-act="catalogmore"]');
    if (more) more.disabled = this.onlineBusy || this.onlineNextOffset === null;
  }

  /** Rendered once; only the result list is redrawn as you type, so the field keeps focus. */
  private showOnline(notice?: string) {
    const cat = this.catalog;
    const card = this.hud.showCard(`
      <h1>在线曲库</h1><h2 data-catalog-summary>${cat ? `${cat.total ?? cat.entries.length} 首　目录更新于 ${escapeHtml(cat.generatedAt.slice(0, 10))}` : 'ADX 谱面资源'}</h2>
      <input class="wmai-search" aria-label="搜索在线曲库" placeholder="搜索标题 / 曲师 / 别名" spellcheck="false" maxlength="128" />
      <div class="wmai-catalog-notice" role="status">${escapeHtml(notice ?? '')}</div>
      <div class="wmai-list"></div>
      <div class="hint"><span class="key">↑↓</span> 选择　<span class="key">Enter</span> 开始　<span class="key">Esc</span> 返回　<span class="key">⌘/Ctrl+S</span> 收藏　<span class="key">F5</span> 刷新目录</div>
      <div class="wmai-attr"><span data-catalog-credit>${escapeHtml(cat?.attribution ?? '谱面数据来自 ADX 谱面资源，CC BY 4.0')}</span> · <a href="https://adxdls.saop.cc" target="_blank" rel="noreferrer">源站</a>；音频与曲绘直接提供</div>`);
    card?.classList.add('wmai-online-card');
    const input = card?.querySelector<HTMLInputElement>('.wmai-search') ?? null;
    this.onlineInput = input;
    this.hud.setActions([{ label: '刷新目录', act: 'catalogrefresh' }, { label: '加载更多', act: 'catalogmore' }, { label: '返回', act: 'back' }]);
    this.syncOnlineActions();
    if (!input) return;
    input.value = this.onlineQuery;
    input.addEventListener('input', () => {
      this.onlineQuery = input.value;
      if (this.catalogSearchTimer !== null) clearTimeout(this.catalogSearchTimer);
      this.catalogController?.abort();
      ++this.catalogVersion;
      this.online = [];
      this.onlineSel = 0;
      this.onlineNextOffset = null;
      this.onlineBusy = true;
      this.setOnlineNotice('搜索中…');
      this.renderOnlineList();
      this.syncOnlineActions();
      this.catalogSearchTimer = setTimeout(() => { void this.requestOnlinePage(); }, 180);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') this.onlineSel = Math.min(this.online.length - 1, this.onlineSel + 1);
      else if (e.key === 'ArrowUp') this.onlineSel = Math.max(0, this.onlineSel - 1);
      else if (e.key === 'Enter') { void this.chooseOnline(this.onlineSel); return; }
      else if (e.key === 'Escape') { this.go({ name: 'select' }); return; }
      else if (e.key === 'F5') { e.preventDefault(); void this.refreshCatalog(); return; }
      else if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void this.saveOnline(this.onlineSel); return; }
      else return;
      e.preventDefault();
      this.renderOnlineList();
    });
    input.focus();
    if (this.catalog && !notice) this.renderOnlineList();
  }

  private renderOnlineList(keepScroll = false) {
    const list = this.onlineInput?.parentElement?.querySelector<HTMLElement>('.wmai-list');
    if (!list) return;
    const scrollTop = list.scrollTop;
    // Built from escaped fields; only the fixed row skeleton below is literal markup.
    // pi-lens-ignore: no-inner-html -- per-row values escaped by escapeHtml/coverUrl
    list.innerHTML = this.online.length ? this.online.map((e, i) => `
      <div class="wmai-row${i === this.onlineSel ? ' sel' : ''}" data-i="${i}">
        <img class="cv" loading="lazy" src="${escapeHtml(coverUrl(e))}" alt=""
             onerror="this.style.visibility='hidden'">
        <span class="t">${escapeHtml(e.title)} <span class="a">${escapeHtml(e.artist)}</span></span>
        <span class="lv">${escapeHtml(entryLevels(e))}</span>
        <span class="sc">${this.savedIds.has(`adxdl:${e.id}`) ? '★' : ''}</span>
      </div>`).join('') : `<div class="wmai-empty">${this.onlineBusy ? '正在载入…' : '没有匹配的曲目'}</div>`;
    list.querySelectorAll<HTMLElement>('.wmai-row').forEach((row) => {
      row.addEventListener('click', () => void this.chooseOnline(Number(row.dataset.i)));
    });
    if (keepScroll) list.scrollTop = scrollTop;
    else list.querySelector('.wmai-row.sel')?.scrollIntoView({ block: 'nearest' });
  }

  private async refreshCatalog() {
    if (this.state !== 'online') return;
    this.onlineQuery = this.onlineInput?.value ?? this.onlineQuery;
    await this.requestOnlinePage(true);
  }

  /** Pull a catalogue entry's three files down and file them in the local library. */
  private async saveOnline(i: number) {
    if (this.onlineBusy) return;
    const version = this.catalogVersion;
    const entry = this.online[i];
    const cat = this.catalog;
    if (!entry || !cat) return;
    const id = `adxdl:${entry.id}`;
    if (this.savedIds.has(id)) { this.setOnlineNotice(`已经收藏过《${entry.title}》`); return; }

    this.setOnlineNotice(`收藏中：${entry.title}…`);
    try {
      const [maidata, audio, bg] = await Promise.all([
        fetch(entry.files.maidata).then((r) => r.text()),
        fetch(entry.files.audio).then((r) => r.blob()),
        entry.files.background
          ? fetch(entry.files.background).then((r) => r.blob()).catch(() => undefined)
          : Promise.resolve(undefined),
      ]);
      const set = parseMaidata(maidata);
      const levels: Record<number, string> = {};
      for (const d of set.difficulties) levels[d.index] = d.level;
      await library.put({
        /* same id the online run scores under, so favouriting keeps the record */
        id, name: entry.title, title: set.title || entry.title, artist: set.artist || entry.artist,
        levels, loose: { maidata, audio, bg },
        /* thumb from the blob we already have — the .webp variant has no CORS headers */
        cover: bg ? await makeThumb(bg) : undefined,
        addedAt: Date.now(),
      });
      await this.refreshLibrary();
      if (this.state === 'online') {
        this.renderOnlineList(true);
        if (version === this.catalogVersion) this.setOnlineNotice(`已收藏《${entry.title}》，离线也能玩`);
      }
    } catch (err) {
      if (this.state === 'online' && version === this.catalogVersion) this.setOnlineNotice(`收藏失败：${(err as Error).message}`);
    }
  }

  private chooseOnline(i: number) {
    if (this.onlineBusy) return;
    const entry = this.online[i];
    if (!entry) return;
    this.onlineSel = i;
    this.go({ name: 'play', id: `adxdl:${entry.id}` });
  }

  private choose(i: number) {
    const entry = this.entries[i];
    if (!entry) return;
    this.selIdx = i;
    this.go({ name: 'play', id: entry.id });
  }

  private cycleDiff(d: number) {
    const n = this.set.difficulties.length;
    this.diffIdx = (this.diffIdx + d + n) % n;
    this.notes = this.diff.notes;
  }

  /* ──────── run control ──────── */

  get resultTiming(): ResultTimingReport | null { return this.timingReport; }

  get inputLatency() { return this.latency.snapshot(); }

  /** Run-local, opt-in instrumentation; never persisted or changed during an active run. */
  setLatencyDiagnostics(enabled: boolean): boolean {
    if (this.state !== 'ready' && this.state !== 'result') return false;
    this.latencyEnabled = enabled;
    this.input.captureLatency = enabled;
    this.showCard();
    return true;
  }

  private currentRunSettings(): RunSettings {
    return {
      a: this.judgeA / 10, b: this.judgeB / 10, offsetMs: this.offset * 1000,
      speed: this.speed, guide: this.guideEnabled, hit: this.hitEnabled, buttonCue: this.buttonCueEnabled,
    };
  }

  private markRunSettingsChanged() {
    if (this.runSettings && !this.timingReport && ['playing', 'paused', 'countdown'].includes(this.state)) {
      this.runSettingsChanged = true;
    }
  }

  private keyHeadCount(): number {
    return this.notes.filter(n => n.kind === 'tap' || n.kind === 'hold' || n.kind === 'slide-head').length;
  }

  private startCalibrationTrial(goal: CalibrationGoal) {
    const setup = this.state === 'ready' && this.calibrationGuideOpen;
    const repeat = this.state === 'result' && this.resultPanel === 'calibration'
      && this.timingReport?.settings.calibrationGoal === goal;
    if ((!setup && !repeat) || this.guideEnabled || this.keyHeadCount() < 30) return;
    this.start(goal);
  }

  private start(goal?: CalibrationGoal) {
    this.stopButtonCue();
    this.cueStats.reset();
    this.runSettings = Object.freeze({ ...this.currentRunSettings(), ...(goal ? { calibrationGoal: goal } : {}) });
    this.runNoteCounts = Object.freeze({ total: this.notes.length, keys: this.keyHeadCount() });
    this.runSettingsChanged = false;
    this.runPaused = false;
    this.latency.reset();
    this.activeLatency = null;
    this.latencyOpen = false;
    this.input.captureLatency = this.latencyEnabled;
    this.timingReport = null;
    this.resultPanel = 'summary';
    this.sceneOpen = false;
    this.timingOpen = false;
    this.calibrationGuideOpen = false;
    this.guide.setEvents(guideTimes(this.diff));
    // Negative &first events can still land after music start once A/device offset is applied.
    this.guide.reset(-Infinity);
    this.hud.clearFeedback();
    this.lastFrame = 0;
    this.input.flushButtons();
    this.input.flushAreas();
    this.state = 'playing';
    this.syncTouchFeedback();
    this.endTimer = 0;
    this.consumed = new WeakSet();
    this.hitOk = new WeakSet();
    this.starGone = new WeakSet();
    this.held.clear();

    this.renderer.setConsumedFilter((note) => this.consumed.has(note));
    this.renderer.setStarConsumedFilter((note) => this.starGone.has(note));
    this.renderer.setHitFilter((note) => this.hitOk.has(note));
    this.renderer.setHeldFilter((note) => this.held.has(note));
    this.renderer.setIsPlaying(true);

    this.judge = new Session(this.notes, {
      layout: () => this.layout(),
      input: {
        isHeld: (b) => this.input.isHeld(b),
        isAreaHeld: (a) => this.input.isAreaHeld(a),
      },
      hooks: {
        onSound: (sound: HitSound) => this.playHitSound(sound),
        onConsume: (n, starHeadOnly) => {
          if (starHeadOnly) this.starGone.add(n.src);
          else this.consumed.add(n.src);
        },
        onJudgment: (n, j, early, absD) => {
          if (this.activeLatency) this.activeLatency.judgmentAt ??= performance.now();
          if (j !== 'miss') this.hitOk.add(n.src);
          this.showJudgment(j, n, early, absD);
        },
        onCombo: (c) => this.hud.setCombo(c),
        onHeldChange: (n, held) => {
          if (held) this.held.add(n.src);
          else this.held.delete(n.src);
        },
      },
    }, this.approach);

    this.judge.lateSec = this.shiftB;
    this.showCard();
    this.hud.setCombo(0);
    this.audio.play();
  }

  /** Freeze mid-run: the clock stops where it is and nothing is judged until the count-in ends. */
  private pause() {
    this.stopButtonCue();
    this.runPaused = true;
    this.guide.stop();
    this.pausedAt = this.audio.pause();
    this.held.clear();
    this.state = 'paused';
    this.touchPanel.clear();
    this.hud.clearFeedback();
    this.hud.setCombo(0);
    this.showCard();
  }

  private resume() {
    this.stopButtonCue();
    this.touchPanel.clear();
    /* rewind a beat's worth of music so the player can catch the flow again */
    this.pausedAt = Math.max(0, this.pausedAt - REWIND);
    this.state = 'countdown';
    this.countUntil = performance.now() + COUNT_IN * 1000;
    this.showCard();
  }

  private resumeNow() {
    this.input.flushButtons();
    this.input.flushAreas();
    this.lastFrame = 0;
    this.state = 'playing';
    this.syncTouchFeedback();
    this.showCard();
    this.hud.setCombo(this.judge?.currentCombo ?? 0);
    this.guide.reset(this.pausedAt - this.offset - this.shiftA);
    this.audio.play(this.pausedAt);
  }

  private finish() {
    const judge = this.judge, runCounts = this.runNoteCounts;
    if (!judge || !this.runSettings || !runCounts || this.timingReport) return;
    const total = Object.values(judge.counts).reduce((a, b) => a + b, 0);
    const complete = runCounts.total > 0 && total >= runCounts.total;
    const groups = judge.timing.byKind();
    for (const group of Object.values(groups)) Object.freeze(group);
    const keyKinds = ['tap', 'hold', 'slide-head'] as const;
    const keyHistogram = judge.timing.histogram(keyKinds);
    Object.freeze(keyHistogram.bins);
    this.timingReport = Object.freeze({
      groups: Object.freeze(groups),
      keys: Object.freeze(judge.timing.summary(keyKinds)),
      keyNoteCount: runCounts.keys,
      keyHistogram: Object.freeze(keyHistogram),
      total: Object.freeze(judge.timing.summary()), settings: this.runSettings,
      settingsChanged: this.runSettingsChanged, interrupted: this.runPaused, complete,
    });
    this.stopButtonCue();
    this.touchPanel.clear();
    this.guide.stop();
    this.audio.stop();
    this.renderer.setIsPlaying(false);
    this.hud.setCombo(0);
    this.newRecord = false;
    this.resultPanel = 'summary';
    // A same-URL result navigation need not remount React's route effect after a replay.
    this.state = 'result';
    if (this.entryId) this.go({ name: 'result', id: this.entryId });
    /* only a full run is a score */
    if (complete && this.entryId) {
      const rec = {
        songId: this.entryId, diff: this.diff.index, ach: judge.achievement(),
        clear: judge.clearType(), combo: judge.bestCombo, notes: runCounts.total, at: Date.now(),
      };
      const key = `${rec.songId}/${rec.diff}`;
      const prev = this.scores.get(key);
      library.submit(rec).then((saved) => {
        const known = this.scores.get(key);
        if (saved && (!known || rec.ach > known.ach)) this.scores.set(key, rec);
        if (this.judge !== judge) return; // A previous run's delayed save cannot decorate a new result.
        this.newRecord = saved && (!prev || rec.ach > prev.ach);
        if (this.state === 'result' && !this.latencyOpen) this.showCard();
      }).catch(() => { /* storage denied — the run still stands */ });
    }
    this.showCard();
  }

  /* ──────── frame ──────── */

  private frame() {
    if (this.state === 'calibrate') { this.updateCalibration(); return; }
    if (this.state === 'paused') { this.renderField(this.pausedAt); return; }
    if (this.state === 'ready' && serial.status === 'on') {
      /* the console readout is live; the rest of the card only redraws on changes */
      const now = performance.now();
      if (now - this.panelTick > 500) { this.panelTick = now; if (!this.sceneOpen && !this.timingOpen && !this.calibrationGuideOpen && !this.latencyOpen) this.showCard(); }
      return;
    }
    if (this.state === 'countdown') {
      const left = this.countUntil - performance.now();
      if (left <= 0) { this.resumeNow(); return; }
      this.renderField(this.pausedAt);
      this.hud.showCard(`<div class="big">${Math.ceil(left / 1000)}</div><div class="hint">准备</div>`);
      return;
    }
    if (this.state !== 'playing') return;
    const judge = this.judge;
    if (!judge) return;

    const now = performance.now();
    const dt = Math.min(0.1, (now - (this.lastFrame || now)) / 1000);
    this.lastFrame = now;
    const raw = this.audio.currentTime;
    const t = timingClocks(raw, this.offset, this.judgeA, this.judgeB).visual;
    const ctx = this.audio.context;
    if (this.guideEnabled && this.audio.playing && ctx) this.guide.update(t, this.audio.outputTime, ctx.currentTime);

    if (this.latencyEnabled) {
      for (const p of this.input.flushButtons()) this.observePress(p, 'button', now,
        () => judge.pressButton(p.value, t - (now - p.at) / 1000));
      for (const p of this.input.flushAreas()) this.observePress(p, 'area', now,
        () => judge.pressArea(p.value, t - (now - p.at) / 1000));
    } else {
      for (const p of this.input.flushButtons()) judge.pressButton(p.value, t - (now - p.at) / 1000);
      for (const p of this.input.flushAreas()) judge.pressArea(p.value, t - (now - p.at) / 1000);
    }
    judge.advance(t, dt);

    this.renderField(raw);

    this.hud.setScore(`${judge.achievement().toFixed(2)}%`);
    this.hud.setStatus(`SPEED ${this.speed.toFixed(1)}   OFFSET ${this.offsetText()}   A音押${this.stepText(this.judgeA)} B目押${this.stepText(this.judgeB)}   ${this.panelNote}`);

    if (judge.settled) {
      this.endTimer += dt;
      if (this.endTimer >= 1.5) this.finish();
    }
  }

  /** Observe, never replace, the existing timestamp-corrected synchronous judge dispatch. */
  private observePress<T>(p: Press<T>, lane: LatencySample['lane'], frameAt: number, dispatch: () => void) {
    const consumedAt = performance.now();
    const sample: LatencySample = {
      // Missing legacy metadata is rejected by the recorder, not by the judgment path.
      source: p.timing?.source as InputSource, lane, eventAt: p.timing?.eventAt ?? NaN,
      receivedAt: p.timing?.receivedAt ?? NaN, queuedAt: p.timing?.queuedAt ?? NaN,
      frameAt, consumedAt, finishedAt: consumedAt,
    };
    this.activeLatency = sample;
    try { dispatch(); }
    finally {
      this.activeLatency = null;
      sample.finishedAt = performance.now();
      this.latency.record(sample);
    }
  }

  private playHitSound(sound: HitSound) {
    const sample = this.activeLatency;
    if (!this.latencyEnabled || !sample || sample.sound) {
      if (this.latencyEnabled && !sample) this.latency.unpairedSound();
      if (this.hitEnabled) this.sfx.play(sound);
      return;
    }
    if (!this.hitEnabled) { sample.sound = { status: 'muted' }; return; }
    const calledAt = performance.now();
    const node = this.sfx.play(sound);
    const returnedAt = performance.now();
    sample.sound = {
      status: !node ? 'unavailable' : this.audio.context?.state === 'running' ? 'scheduled' : 'not-running',
      calledAt, returnedAt,
    };
  }

  /** Immediate input feedback only: no chart lookup, queue flush or JudgeSession call. */
  private playButtonCue(press: ButtonPress) {
    if (!this.buttonCueEnabled || this.state !== 'playing') return;
    const calledAt = performance.now();
    if (document.visibilityState !== 'visible' || this.audio.context?.state !== 'running') {
      this.cueStats.record(press.eventAt, calledAt, calledAt, 'not-running');
      return;
    }
    let node: AudioBufferSourceNode | undefined;
    try { node = this.buttonCue.play(); } catch { /* Never skip the original queued press. */ }
    const returnedAt = performance.now();
    this.cueStats.record(press.eventAt, calledAt, returnedAt,
      node ? 'scheduled' : this.audio.context?.state === 'running' ? 'unavailable' : 'not-running');
  }

  private stopButtonCue() {
    try { this.buttonCue.stop(); } catch { /* Feedback cleanup must not interrupt game state changes. */ }
  }

  private buttonCueSummaryHtml(): string {
    const s = this.buttonCueReport;
    const ms = (n: number | null) => n === null ? '—' : n.toFixed(1);
    return `<section class="wmai-result-settings" aria-label="即时按键音独立统计">
      <h3>即时按键音 · 独立统计</h3>
      <p>本局调度 ${s.scheduled} · 丢弃 ${s.dropped} · 失败 ${s.failed}</p>
      <p>事件→按键音调用返回 N=${s.eventToReturn.count} · P50 ${ms(s.eventToReturn.p50Ms)} / P95 ${ms(s.eventToReturn.p95Ms)} ms</p>
      <p>原始事件时间戳无效 ${s.invalidEventTimestamps} · 最近 ${s.retained}/512 次成功调用</p>
      <p>这是输入反馈，不表示命中；与判定音统计分开，也不是实际出声延迟。</p>
    </section>`;
  }

  /** Draw the field at a raw audio time, judging nothing — used while paused and counting in. */
  private renderField(raw: number) {
    if (!this.set) return;
    const { chart, timing, timeline } = this.diff;
    const t = timingClocks(raw, this.offset, this.judgeA, this.judgeB).visual;
    this.renderer.renderFrame(chart, timeline.beatFromMs(timing.toMs(t)), 4);
  }

  private showJudgment(j: Judgment, n: Playable, early: boolean, _absD: number) {
    const L = this.layout();
    const hit = n.kind === 'slide' && n.slideSegs?.length
      ? pointAlongPath(1, n.slideSegs, L)
      : n.area ? areaCenter(n.area, L) : buttonPos(n.button, L);
    const p = n.area ? hit : { x: L.cx + (hit.x - L.cx) * 0.74, y: L.cy + (hit.y - L.cy) * 0.74 };
    const name = j === 'critical' ? 'CRITICAL' : j.toUpperCase();
    const detail = j !== 'miss' && j !== 'critical' ? (early ? ' FAST' : ' LATE') : '';
    this.hud.flashJudgment(name + detail, j, p.x, p.y, hit);
  }

  /* ──────── offset calibration ──────── */

  private startCalibration() {
    if (!this.entryId) return;
    this.go({ name: 'calibrate', id: this.entryId });
  }

  /** Metronome setup; reached through the route so the card and the URL agree. */
  private beginCalibration() {
    this.stopButtonCue();
    this.touchPanel.clear();
    this.guide.stop();
    const ctx = this.audio.context;
    if (!ctx) return;
    this.audio.stop();
    this.state = 'calibrate';
    this.calib = { clicks: [], next: ctx.currentTime + 0.8, taps: [] };
    this.showCard();
  }

  private endCalibration() {
    this.calib = null;
    this.go({ name: 'play', id: this.entryId });
  }

  private applyCalibration() {
    const taps = this.calib?.taps ?? [];
    if (taps.length >= 4) this.setOffset(median(taps));
    this.endCalibration();
  }

  /** Metronome plus tap sampler, measured on the same output clock gameplay judges on. */
  private updateCalibration() {
    const ctx = this.audio.context;
    const c = this.calib;
    if (!ctx || !c) return;
    while (c.next < ctx.currentTime + 0.5) {
      this.sfx.play('tick', c.next);
      c.clicks.push(c.next);
      c.next += CALIB_INTERVAL;
      if (c.clicks.length > 32) c.clicks.shift();
    }

    const nowMs = performance.now();
    const out = this.audio.outputTime;
    for (const p of this.input.flushButtons()) {
      const at = out - (nowMs - p.at) / 1000;
      let best = Infinity;
      for (const click of c.clicks) {
        const d = at - click;
        if (Math.abs(d) < Math.abs(best)) best = d;
      }
      if (Math.abs(best) > CALIB_INTERVAL / 2) continue;
      c.taps.push(best);
      if (c.taps.length > 16) c.taps.shift();
      this.sfx.play('tap', 0, 0.45);
    }
    this.input.flushAreas();

    const n = c.taps.length;
    const med = n ? median(c.taps) * 1000 : 0;
    const spread = n > 1 ? (Math.max(...c.taps) - Math.min(...c.taps)) * 1000 : 0;
    this.hud.showCard(`
      <h1>偏移校准</h1><h2>跟着节拍点按任意判定键</h2>
      <div class="row">已采样 <b>${n}</b> 次${n ? `　中位 <b>${med >= 0 ? '+' : ''}${med.toFixed(0)}ms</b>　离散 ${spread.toFixed(0)}ms` : ''}</div>
      <div class="row">当前偏移 ${this.offset >= 0 ? '+' : ''}${(this.offset * 1000).toFixed(0)}ms</div>
      <div class="hint">${n >= 4 ? '<span class="key">Enter</span> 应用　' : '至少 4 次才能应用　'}<span class="key">Esc</span> 取消</div>`);
    this.hud.setActions([
      { label: `应用${n >= 4 ? '' : '（需 4 次）'}`, act: 'calapply', pri: n >= 4 },
      { label: '取消', act: 'calcancel' },
    ]);
  }

  /* ──────── cards ──────── */

  private showCard() {
    this.drawCard();
    /* playing has no card, just the pause button a touchscreen cannot otherwise express */
    this.hud.setPause(this.state === 'playing');
  }

  private drawCard() {
    if (this.state === 'loading' || this.state === 'load-error') {
      const failed = this.state === 'load-error';
      this.hud.showCard(`<h1>${failed ? '载入失败' : '载入中'}</h1>
        <h2>${escapeHtml(failed ? this.loadError : this.loadingStage)}</h2>
        <div class="hint">${failed ? '检查网络后重试，或返回选择其他谱面。' : '可以取消；退出后不会自动开始游玩。'}</div>`);
      this.hud.setActions([
        ...(failed ? [{ label: '重试', act: 'retryload', pri: true }] : []),
        { label: failed ? '返回' : '取消', act: 'back' },
      ]);
      return;
    }
    if (this.state === 'select') return this.showSelect();
    if (this.latencyOpen && (this.state === 'ready' || this.state === 'result')) {
      this.showLatency(); return;
    }
    if (this.state === 'ready') {
      if (this.calibrationGuideOpen) {
        this.hud.showCard(calibrationSetupHtml(this.currentRunSettings(), this.keyHeadCount()));
        const canStart = !this.guideEnabled && this.keyHeadCount() >= 30;
        this.hud.setActions([
          ...(canStart ? [{ label: '音押试跑', act: 'trialrhythm', pri: true }, { label: '目押试跑', act: 'trialvisual' }] : []),
          { label: '设备偏移', act: 'calib' }, { label: '音押 / 目押', act: 'calibrationtiming' },
          { label: '关闭', act: 'calibrationclose' },
        ]);
        return;
      }
      if (this.sceneOpen) { this.showSceneSettings(); return; }
      if (this.timingOpen) { this.showTimingSettings(); return; }
      const d = this.diff;
      const best = this.scores.get(`${this.entryId}/${d.index}`);
      this.hud.showCard(`
        <h1>${escapeHtml(this.set.title)}</h1><h2>${escapeHtml(this.set.artist)}</h2>
        <div class="row">${d.label} <b>${d.level}</b>　<span class="key">↑↓</span> 换难度</div>
        <div class="row">谱师 ${escapeHtml(d.designer || '—')}　NOTES ${d.notes.length}${
          best ? `　最佳 <b>${best.ach.toFixed(2)}%</b> ${best.clear}` : ''}</div>
        <div class="row">流速 <b>${this.speed.toFixed(1)}</b> <span class="key">←→</span>　设备偏移 <b>${this.offsetText()}</b> <span class="key">-/=</span>　<span class="key">K</span> 校准</div>
        <div class="row">A 音押 <b>${this.stepText(this.judgeA)}</b>　B 目押 <b>${this.stepText(this.judgeB)}</b>　<span class="key">音押 / 目押</span> 中调整</div>
        ${this.timingNeedsCalibration ? '<div class="wmai-timing-warning">旧 A/B 单位有误，已重置，请重新校准；旧记录未删除。</div>' : ''}
        <div class="row">手台 <b>${escapeHtml(this.panelNote)}</b> <span class="key">P</span> ${serial.status === 'on' ? '断开' : '连接'}　<span class="key">B</span> A区${this.input.panelButtons ? '当按键' : '仅感应'}</div>
        <div class="hint"><span class="key">Space</span> 开始　·　<span class="key">Esc</span> 选歌　·　游玩中 <span class="key">Esc</span> 暂停</div>`);
      this.hud.setActions([
        { label: '开始', act: 'start', pri: true },
        { label: '难度 +', act: 'diffup' }, { label: '难度 −', act: 'diffdn' },
        { label: '流速 +', act: 'spup' }, { label: '流速 −', act: 'spdn' },
        { label: '音押 / 目押', act: 'timing' },
        { label: '画面设置', act: 'scene' },
        { label: '校准', act: 'calib' }, { label: '校准向导', act: 'calibrationguide' },
        { label: '延迟诊断', act: 'latency' },
        { label: '返回', act: 'back' },
      ]);
      return;
    }
    if (this.state === 'paused') {
      const judge = this.judge;
      this.hud.showCard(`
        <h1>已暂停</h1><h2>${escapeHtml(this.set.title)}　${this.diff.label} ${this.diff.level}</h2>
        <div class="row">达成 <b>${(judge?.achievement() ?? 0).toFixed(2)}%</b>　COMBO ${judge?.currentCombo ?? 0}　MISS ${judge?.counts.miss ?? 0}</div>
        <div class="hint"><span class="key">Esc</span> 继续（倒数 3 秒，回退 1 秒）　<span class="key">R</span> 重开　<span class="key">Q</span> 退出</div>`);
      this.hud.setActions([
        { label: '继续', act: 'resume', pri: true },
        { label: '重开', act: 'restart' }, { label: '退出', act: 'quit' },
      ]);
      return;
    }
    if (this.state === 'result') {
      if (this.resultPanel === 'calibration' && this.timingReport) {
        const advice = calibrationAdvice(this.timingReport, this.currentRunSettings());
        this.hud.showCard(calibrationResultHtml(this.timingReport, advice));
        const goal = advice.goal;
        this.hud.setActions([
          { label: '返回结算', act: 'resultsummary', pri: true },
          { label: '返回待机', act: 'calibrationready' },
          ...(goal && !this.guideEnabled && this.keyHeadCount() >= 30
            ? [{ label: goal === 'rhythm' ? '音押复测' : '目押复测', act: goal === 'rhythm' ? 'trialrhythm' : 'trialvisual' }] : []),
        ]);
        return;
      }
      if (this.resultPanel !== 'summary' && this.timingReport) {
        const histogram = this.resultPanel === 'histogram';
        this.hud.showCard(histogram ? timingDistributionHtml(this.timingReport) : timingDetailsHtml(this.timingReport));
        this.hud.setActions([
          { label: '返回结算', act: 'resultsummary', pri: true },
          { label: histogram ? '判定详情' : '误差分布', act: histogram ? 'resultdetails' : 'resulthistogram' },
          { label: '再来一次', act: 'restart' },
        ]);
        return;
      }
      const judge = this.judge;
      const cnt = judge?.counts ?? { critical: 0, perfect: 0, great: 0, good: 0, miss: 0 };
      const total = Object.values(cnt).reduce((a, b) => a + b, 0);
      const resultCard = this.hud.showCard(`
        <h1>${escapeHtml(this.set.title)}</h1><h2>${this.diff.label} ${this.diff.level}</h2>
        <div class="big">${(judge?.achievement() ?? 0).toFixed(4)}%</div>
        ${this.newRecord ? '<div class="row" style="color:#ffd76a"><b>NEW RECORD</b></div>' : ''}
        <div class="row"><b>${judge?.clearType() ?? 'FAILED'}</b>　DX ${judge?.dxScore ?? 0}/${judge?.dxMax ?? 0}　COMBO ${judge?.bestCombo ?? 0}/${total}</div>
        <table>
          <tr><td>CRITICAL</td><td>${cnt.critical}</td></tr>
          <tr><td>PERFECT</td><td>${cnt.perfect}</td></tr>
          <tr><td>GREAT</td><td>${cnt.great}</td></tr>
          <tr><td>GOOD</td><td>${cnt.good}</td></tr>
          <tr><td>MISS</td><td>${cnt.miss}</td></tr>
        </table>
        ${this.timingReport ? timingSummaryHtml(this.timingReport) : ''}
        <div class="hint"><span class="key">R</span> 重开　·　点击返回选歌</div>`);
      resultCard?.classList.add('wmai-result-main-card');
      this.hud.setActions([
        { label: '再来一次', act: 'restart', pri: true },
        { label: '判定详情', act: 'resultdetails' },
        { label: '误差分布', act: 'resulthistogram' },
        { label: '校准向导', act: 'calibrationguide' },
        { label: '延迟诊断', act: 'latency' },
        { label: '返回选歌', act: 'back' },
      ]);
      return;
    }
    this.hud.showCard(null);
  }

  private showLatency() {
    const ctx = this.audio.context;
    const ms = (value: number | undefined) => typeof value === 'number' && value >= 0
      && Number.isFinite(value * 1000) ? value * 1000 : null;
    const card = this.hud.showCard(latencyHtml(this.inputLatency, this.latencyEnabled, {
      state: ctx?.state ?? 'unavailable', baseMs: ms(ctx?.baseLatency), outputMs: ms(ctx?.outputLatency),
    }));
    card?.classList.add('wmai-result-main-card');
    card?.querySelector('.wmai-result-details')?.insertAdjacentHTML('beforeend', this.buttonCueSummaryHtml());
    this.hud.setActions([
      { label: this.latencyEnabled ? '下局关闭采集' : '下局开启采集', act: 'latencytoggle', pri: !this.latencyEnabled },
      { label: '返回', act: 'latencyclose' },
    ]);
  }

  private showTimingSettings() {
    const axis = (key: 'a' | 'b', title: string, steps: number, explanation: string) => `
      <section class="wmai-tune-group">
        <h3>${title}</h3><p>${explanation}</p>
        <div class="wmai-tune-step">
          <button type="button" class="wmai-btn" data-act="j${key}dn" aria-label="${title} 减少">−</button>
          <output>${this.stepText(steps)} <small>帧 · ${this.msText(steps * JUDGE_UNIT)}</small></output>
          <button type="button" class="wmai-btn" data-act="j${key}up" aria-label="${title} 增加">＋</button>
        </div>
      </section>`;
    const card = this.hud.showCard(`<h1>音押 / 目押</h1><h2>两项可同时使用，不改变判定窗口宽度</h2>
      <div class="wmai-timing">
        ${axis('a', 'A 音押', this.judgeA, '跟音乐校准：谱面显示、正解音与判定一起移动。')}
        ${axis('b', 'B 目押', this.judgeB, '跟音符到线的位置校准：画面和正解音不动，只移动判定。')}
        <p class="wmai-tune-help">0.1 帧 ≈ 1.67ms；范围 ±2.0 帧。＋更晚，−更早。</p>
        <div class="wmai-settings">
          <label class="wmai-setting"><input type="checkbox" aria-label="正解音"${this.guideEnabled ? ' checked' : ''}> 正解音：按谱面自动提示</label>
          <label class="wmai-setting"><input type="checkbox" aria-label="击打音"${this.hitEnabled ? ' checked' : ''}> 击打音：跟随实际操作</label>
          <label class="wmai-setting"><input type="checkbox" aria-label="即时按键音"${this.buttonCueEnabled ? ' checked' : ''}> 即时按键音：空按也响</label>
        </div>
        <p class="wmai-tune-help">即时按键音只跟随八个逻辑按键，不表示命中；内区 Touch、滑条移动不响。默认关闭，仅本次会话保留。</p>
        <p class="wmai-timing-warning" data-button-cue-warning${this.buttonCueEnabled && this.hitEnabled ? '' : ' hidden'}>与击打音同时开启可能双响；如只想听即时反馈，请手动关闭击打音。不会自动改变其他设置。</p>
        ${this.buttonCueSummaryHtml()}
        <p class="wmai-tune-help">正解音为合成节拍提示，与击打音独立；只跟随 A，不跟随 B。<br>基础设备偏移 ${this.offsetText()}（另在准备页校准）。<br>快捷键：[ ] 调 A，, . 调 B。</p>
        ${this.timingNeedsCalibration ? '<p class="wmai-timing-warning">旧 A/B 使用了错误单位，已重置，请重新校准。旧记录未删除，可供回退。</p>' : ''}
      </div>`);
    card?.querySelector<HTMLInputElement>('[aria-label="即时按键音"]')?.addEventListener('change', (e) => {
      this.setButtonCue((e.target as HTMLInputElement).checked);
    });
    card?.querySelector<HTMLInputElement>('[aria-label="正解音"]')?.addEventListener('change', (e) => {
      this.setTimingSounds((e.target as HTMLInputElement).checked, this.hitEnabled);
    });
    card?.querySelector<HTMLInputElement>('[aria-label="击打音"]')?.addEventListener('change', (e) => {
      this.setTimingSounds(this.guideEnabled, (e.target as HTMLInputElement).checked);
    });
    card?.querySelectorAll('input').forEach(el => el.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).code !== 'Escape') e.stopPropagation();
    }));
    this.hud.setActions([
      { label: '完成', act: 'timingclose', pri: true },
      { label: 'A/B 归零', act: 'timingreset' },
      ...(this.timingNeedsCalibration ? [{ label: '已重新校准', act: 'timingack' }] : []),
    ]);
  }

  private showSceneSettings() {
    const { brightness, line, feedback, sensors, touchFeedback } = this.scene;
    const card = this.hud.showCard(`<h1>画面设置</h1><h2>只改变显示，不改变判定或感应区域</h2>
      <div class="wmai-settings wmai-scene-settings">
        <label class="wmai-setting">背景亮度 <output>${brightness}%</output>
          <input aria-label="背景亮度" type="range" min="0" max="40" step="1" value="${brightness}">
        </label>
        <label class="wmai-setting">判定线
          <select aria-label="判定线">
            <option value="simple"${line === 'simple' ? ' selected' : ''}>圆环与判定点</option>
            <option value="noLine"${line === 'noLine' ? ' selected' : ''}>仅判定点</option>
            <option value="blind"${line === 'blind' ? ' selected' : ''}>隐藏</option>
          </select>
        </label>
        <label class="wmai-setting"><input aria-label="击中闪圈" type="checkbox"${feedback ? ' checked' : ''}> 击中闪圈（判定成功）</label>
        <label class="wmai-setting"><input aria-label="触摸分区" type="checkbox"${sensors ? ' checked' : ''}> 内屏触摸分区 · 33 区</label>
        <label class="wmai-setting"><input aria-label="触摸反馈" type="checkbox"${touchFeedback ? ' checked' : ''}> 触摸反馈 · 空摸也亮</label>
        <p class="wmai-tune-help">游玩时触碰即亮；青色表示输入，不表示判定命中。分区显示不扩大感应范围；音效需另行开启。</p>
      </div>`);
    card?.querySelector<HTMLInputElement>('input[type="range"]')?.addEventListener('input', (e) => {
      const brightness = Number((e.target as HTMLInputElement).value);
      this.setSceneSettings({ ...this.scene, brightness });
      const out = card.querySelector('output');
      if (out) out.textContent = `${this.scene.brightness}%`;
    });
    card?.querySelector<HTMLSelectElement>('select')?.addEventListener('change', (e) => {
      this.setSceneSettings({ ...this.scene, line: (e.target as HTMLSelectElement).value });
    });
    for (const [label, key] of [['击中闪圈', 'feedback'], ['触摸分区', 'sensors'], ['触摸反馈', 'touchFeedback']] as const) {
      card?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.addEventListener('change', (e) => {
        this.setSceneSettings({ ...this.scene, [key]: (e.target as HTMLInputElement).checked });
      });
    }
    card?.querySelectorAll('input,select').forEach((el) => el.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).code !== 'Escape') e.stopPropagation();
    }));
    this.hud.setActions([{ label: '完成', act: 'sceneclose', pri: true }]);
  }

  private showSelect() {
    const rows = this.entries.map((e, i) => {
      const levels = Object.entries(e.levels).map(([, lv]) => lv).join(' / ') || '—';
      const best = [...this.scores.values()].filter((s) => s.songId === e.id)
        .sort((a, b) => b.ach - a.ach)[0];
      return `<div class="wmai-row${i === this.selIdx ? ' sel' : ''}" data-i="${i}">
        ${e.cover ? `<img class="cv" src="${e.cover}" alt="">` : '<span class="cv ph"></span>'}
        <span class="t">${escapeHtml(e.title)} <span class="a">${escapeHtml(e.artist)}</span></span>
        <span class="lv">${escapeHtml(levels)}</span>
        <span class="sc">${best ? `${best.ach.toFixed(2)}%` : ''}</span>
      </div>`;
    }).join('');
    const card = this.hud.showCard(`
      <h1>选择乐曲</h1><h2>${this.entries.length} 首　拖入 .adx 谱面包即可导入</h2>
      <div class="wmai-list">${rows || '<div class="wmai-empty">还没有谱面，拖一个 .adx 进来，或按 <span class="key">Tab</span> 去在线曲库挑一首</div>'}</div>
      <div class="hint"><span class="key">↑↓</span> 选择　<span class="key">Enter</span> 确定　<span class="key">Del</span> 删除　<span class="key">O</span> 导入　<span class="key">Tab</span> 在线曲库</div>`);
    card?.querySelectorAll<HTMLElement>('.wmai-row').forEach((row) => {
      row.addEventListener('click', () => void this.choose(Number(row.dataset.i)));
    });
    this.hud.setActions([
      { label: '导入谱面', act: 'import' },
      { label: '在线曲库', act: 'online' },
    ]);
  }

  private stepText(n: number) {
    return `${n >= 0 ? '+' : '−'}${(Math.abs(n) / 10).toFixed(1)}`;
  }

  private msText(seconds: number) {
    return `${seconds >= 0 ? '+' : '−'}${Math.abs(seconds * 1000).toFixed(2)}ms`;
  }

  private offsetText() {
    return `${this.offset >= 0 ? '+' : ''}${(this.offset * 1000).toFixed(0)}ms`;
  }
}

/** The one game instance: the routes are a thin shell around it. */
export const game = new Game();

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}

/* re-exported for the debug handle */
export { buildPlayables, chartTiming, isWifi, pointAlongPath, readAdxFile, TimingTimeline, wifiRays, areaCenter, type Area };
