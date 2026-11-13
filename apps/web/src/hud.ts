/**
 * The HUD is plain DOM over the engine's canvas: crisp text at any DPR, real fonts, and no
 * second renderer to keep in sync.
 */
import type { Judgment } from '@wmai/gameplay';

const CSS = `
.wmai-root { position:fixed; inset:0; display:grid; place-items:center; background:#07070f;
  font-family:"SF Pro Display","Helvetica Neue",system-ui,"PingFang SC",sans-serif; color:#eef;
  overscroll-behavior:none; -webkit-tap-highlight-color:transparent; touch-action:manipulation;
  padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
.wmai-field { position:relative; isolation:isolate; background:#000;
  width:min(100vw,100dvh); height:min(100vw,100dvh); }
/* Screen makes only the renderer's black backdrop transparent to the DOM image below.
   The canvas stays opaque, and remote images never enter its bitmap. */
.wmai-field canvas { position:relative; z-index:1; mix-blend-mode:screen;
  width:100%; height:100%; display:block; touch-action:none; }
/* The cover sits under a screen-blended canvas, so a bright cover would wash the judge ring
   into white haze. Darken it into a watermark and keep only a low opacity on top. */
.wmai-bg { position:absolute; inset:0; z-index:0; background-size:cover; background-position:center;
  opacity:.1; filter:brightness(.45) saturate(.9); clip-path:circle(49.5%); pointer-events:none; }
.wmai-hud { position:absolute; inset:0; z-index:3; pointer-events:none; }
.wmai-combo { position:absolute; left:50%; top:37%; transform:translate(-50%,-50%);
  font-size:clamp(28px,7cqw,64px); font-weight:800; letter-spacing:.04em; text-shadow:0 2px 12px #000a;
  opacity:0; transition:opacity .12s; }
.wmai-combo.on { opacity:.95; }
.wmai-score { position:absolute; right:2%; top:2%; font-size:clamp(16px,3.4cqw,30px); font-weight:700;
  font-variant-numeric:tabular-nums; text-shadow:0 2px 8px #000a; }
.wmai-status { position:absolute; left:2%; top:2%; font-size:clamp(10px,1.8cqw,14px); color:#8aa; }
.wmai-judge { position:absolute; transform:translate(-50%,-50%); font-size:clamp(11px,2cqw,17px);
  font-weight:800; letter-spacing:.05em; text-shadow:0 1px 6px #000c; opacity:0; }
.wmai-judge.play { animation:rdxpop .5s ease-out forwards; }
.wmai-hit { position:absolute; width:clamp(24px,5cqw,44px); aspect-ratio:1;
  box-sizing:border-box; border:1.5px solid currentColor; border-radius:50%;
  transform:translate(-50%,-50%); opacity:0; pointer-events:none; }
.wmai-hit.play { animation:wmai-hit .22s ease-out forwards; }
@keyframes wmai-hit { 0%{opacity:.9; transform:translate(-50%,-50%) scale(.8)}
  100%{opacity:0; transform:translate(-50%,-50%) scale(1.18)} }
@keyframes rdxpop { 0%{opacity:1; transform:translate(-50%,-50%) scale(.8)}
  25%{transform:translate(-50%,-58%) scale(1.06)} 100%{opacity:0; transform:translate(-50%,-72%) scale(1)} }
@keyframes wmai-fade { from{opacity:.9} to{opacity:0} }
@media (prefers-reduced-motion:reduce) {
  .wmai-hit.play, .wmai-judge.play { animation:wmai-fade .1s ease-out forwards; }
}
.wmai-panel { position:absolute; inset:0; display:grid; place-items:center; pointer-events:auto;
  grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr); }
.wmai-card { background:#0d0d1acc; backdrop-filter:blur(14px); border:1px solid #ffffff1a;
  border-radius:18px; padding:clamp(14px,3cqw,30px) clamp(18px,4cqw,44px); text-align:center;
  box-shadow:0 24px 60px #000a; max-width:86%; user-select:none; }
/* Touch controls. They repeat what the keys do, so a phone needs no keyboard at all. */
.wmai-acts { display:flex; gap:.5em; justify-content:center; flex-wrap:wrap; margin-top:.9em; }
.wmai-btn { min-height:44px; min-width:64px; padding:.5em .9em; border-radius:12px; cursor:pointer;
  border:1px solid #ffffff26; background:#ffffff14; color:#eef; font:inherit; font-weight:700;
  font-size:clamp(12px,1.9cqw,16px); backdrop-filter:blur(8px); touch-action:manipulation; }
.wmai-btn:active { transform:scale(.96); background:#ffffff2e; }
.wmai-btn.pri { background:#2f6fd0; border-color:#6cf8; }
/* Optional scene settings: wrap within the existing card, including on small phones. */
.wmai-settings { display:grid; gap:.5em; width:100%; min-width:0; text-align:left; }
.wmai-scene-settings { max-height:min(65dvh,calc(100dvh - 190px)); overflow-y:auto;
  overscroll-behavior:contain; }
.wmai-setting { display:flex; flex-wrap:wrap; align-items:center; gap:.4em .8em;
  min-width:0; min-height:44px; overflow-wrap:anywhere; }
.wmai-setting > * { min-width:0; max-width:100%; }
.wmai-settings input, .wmai-settings select { box-sizing:border-box; min-height:44px;
  min-width:44px; max-width:100%; margin:0; accent-color:#ffe14d; touch-action:manipulation; }
.wmai-settings input[type=range] { flex:1 1 120px; width:100%; }
.wmai-settings input[type=checkbox] { width:44px; height:44px; flex:none; }
.wmai-settings select { flex:1 1 120px; width:100%; padding:.4em .6em; border-radius:10px;
  border:1px solid #ffffff26; background:#0d0d1a; color:#eef; font:inherit; }
.wmai-settings :focus-visible { outline:2px solid #ffe14d; outline-offset:2px; }
/* Timing is two named reference axes, not one combined offset slider. */
.wmai-timing { width:min(410px,65cqw); max-height:min(62dvh,calc(100dvh - 190px),570px); overflow-y:auto;
  text-align:left; overscroll-behavior:contain; scrollbar-width:thin; }
.wmai-tune-group { padding:.7em 0; border-bottom:1px solid #ffffff1a; }
.wmai-tune-group h3 { font-size:clamp(14px,2.3cqw,18px); margin-bottom:.25em; }
.wmai-tune-group p, .wmai-tune-help { font-size:clamp(11px,1.8cqw,14px); color:#9ab; line-height:1.6; }
.wmai-tune-step { display:grid; grid-template-columns:44px minmax(0,1fr) 44px;
  align-items:center; gap:.5em; margin-top:.6em; }
.wmai-tune-step .wmai-btn { min-width:44px; padding:.4em; }
.wmai-tune-step output { text-align:center; font-size:clamp(20px,3cqw,28px);
  font-weight:800; font-variant-numeric:tabular-nums; color:#eef; }
.wmai-tune-step output small { display:block; font-size:11px; font-weight:500; color:#9ab; }
.wmai-tune-help { margin:.7em 0; }
.wmai-timing .wmai-setting { font-size:clamp(11px,1.8cqw,14px); }
.wmai-timing-warning { color:#ffd76a; background:#ffd76a0a; border-left:2px solid #ffd76a;
  padding:.5em .7em; margin-top:.7em; font-size:clamp(11px,1.8cqw,14px); line-height:1.5;
  text-align:left; overflow-wrap:anywhere; }
.wmai-pause { position:absolute; right:max(2%,env(safe-area-inset-right)); bottom:max(5%,env(safe-area-inset-bottom));
  display:none; place-items:center; width:46px; height:46px; border-radius:50%; pointer-events:auto;
  border:1px solid #ffffff2a; background:#0d0d1abb; backdrop-filter:blur(8px); color:#eef;
  font-size:15px; cursor:pointer; z-index:4; }
.wmai-pause.on { display:grid; }
.wmai-card h1 { font-size:clamp(17px,3.4cqw,30px); font-weight:800; margin-bottom:.15em; }
.wmai-card h2 { font-size:clamp(12px,2cqw,17px); font-weight:500; color:#9ab; margin-bottom:1em; }
.wmai-card .row { font-size:clamp(11px,1.9cqw,16px); line-height:1.85; color:#cde; }
.wmai-card .key { color:#6cf; font-weight:700; }
.wmai-card .big { font-size:clamp(26px,6cqw,54px); font-weight:800; font-variant-numeric:tabular-nums;
  margin:.15em 0; letter-spacing:.01em; }
.wmai-card .hint { margin-top:1em; font-size:clamp(10px,1.7cqw,14px); color:#78a; }
.wmai-search { width:100%; margin:.2em 0 .1em; padding:.5em .8em; border-radius:10px;
  border:1px solid #ffffff22; background:#ffffff0d; color:#eef; outline:none;
  font:inherit; font-size:clamp(11px,2cqw,16px); }
.wmai-search:focus { border-color:#6cf8; background:#ffffff14; }
.wmai-online-card { display:flex; flex-direction:column; box-sizing:border-box;
  max-height:calc(100dvh - 28px); overflow-y:auto; overscroll-behavior:contain; }
.wmai-online-card > :not(.wmai-list) { flex-shrink:0; }
.wmai-online-card .wmai-list { flex:0 1 auto; min-height:44px; }
.wmai-online-card .wmai-search { box-sizing:border-box; min-height:44px; }
.wmai-online-card .wmai-btn:disabled { opacity:.45; cursor:default; }
.wmai-catalog-notice { color:#ffd76a; font-size:clamp(11px,1.8cqw,14px); line-height:1.5; overflow-wrap:anywhere; }
.wmai-online-card .wmai-attr { overflow-wrap:anywhere; }
.wmai-attr { margin-top:.7em; font-size:clamp(9px,1.5cqw,12px); color:#5a7; }
.wmai-attr a { color:#6cf; }
.wmai-list { max-height:46cqw; overflow-y:auto; margin:.5em -.4em; text-align:left;
  scrollbar-width:thin; scrollbar-color:#ffffff33 transparent; }
.wmai-row { display:flex; gap:.7em; align-items:baseline; padding:.4em .7em; border-radius:10px;
  cursor:pointer; font-size:clamp(10px,1.8cqw,15px); }
.wmai-row:hover { background:#ffffff0d; }
.wmai-row.sel { background:#2f6fd033; outline:1px solid #6cf5; }
.wmai-row .cv { width:2.3em; height:2.3em; border-radius:6px; object-fit:cover; flex:none;
  background:#ffffff10; align-self:center; }
.wmai-row .cv.ph { display:inline-block; }
.wmai-row .t { flex:1; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.wmai-row .a { color:#89a; font-size:.85em; }
.wmai-row .lv { color:#9cf; font-variant-numeric:tabular-nums; }
.wmai-row .sc { color:#ffd76a; font-variant-numeric:tabular-nums; min-width:5.2em; text-align:right; }
.wmai-empty { color:#78a; padding:.8em 0; }
.wmai-card table { margin:.6em auto 0; border-collapse:collapse; font-variant-numeric:tabular-nums; }
.wmai-card td { padding:.12em .7em; font-size:clamp(10px,1.8cqw,15px); }
.wmai-card td:first-child { color:#89a; text-align:right; }
.wmai-card td:last-child { text-align:left; font-weight:700; }
/* Result timing: the details body scrolls; the main card also fits short landscape windows. */
.wmai-result-main-card { box-sizing:border-box; max-height:calc(100dvh - 24px);
  overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin; }
.wmai-card .wmai-result-title { margin:0 0 .2em; }
.wmai-card .wmai-result-subtitle { margin:0 0 .7em; }
.wmai-result-details { box-sizing:border-box; width:min(540px,68cqw); max-width:100%;
  max-height:min(60dvh,calc(100dvh - 190px)); overflow-y:auto; overflow-x:hidden;
  text-align:left; overscroll-behavior:contain; scrollbar-width:thin; scrollbar-color:#ffffff33 transparent; }
.wmai-result-summary, .wmai-result-settings { font-size:clamp(11px,1.8cqw,14px);
  line-height:1.5; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
.wmai-result-summary { margin:.6em 0; }
.wmai-result-summary p, .wmai-result-settings p { margin:.3em 0; }
.wmai-result-note { font-size:clamp(11px,1.7cqw,13px); color:#9ab; line-height:1.5; margin:.6em 0; }
.wmai-result-empty { color:#6cf; }
.wmai-result-warning { color:#ffd76a; border-left:2px solid #ffd76a; padding:.25em .5em; text-align:left; }
.wmai-result-settings { margin-top:.7em; border-top:1px solid #ffffff1a; padding-top:.5em; }
.wmai-result-settings h3 { font-size:inherit; color:#6cf; margin:0 0 .3em; }
.wmai-card .wmai-result-table { width:100%; table-layout:fixed; margin:.6em 0; }
.wmai-result-kind { width:30%; }
.wmai-result-count { width:12%; }
.wmai-result-fl { width:20%; }
.wmai-card .wmai-result-table th, .wmai-card .wmai-result-table td {
  padding:.4em .12em; font-size:clamp(11px,1.7cqw,13px); line-height:1.4; text-align:center;
  overflow-wrap:anywhere; border-bottom:1px solid #ffffff12; font-weight:500; }
.wmai-card .wmai-result-table thead th { color:#6cf; font-weight:700; }
.wmai-card .wmai-result-table tbody th { color:#cde; text-align:left; }
.wmai-result-details:focus-visible { outline:1px solid #6cf; outline-offset:2px; }
.wmai-latency-details summary { box-sizing:border-box; min-height:44px; padding-block:12px; cursor:pointer; }
/* Static error distribution; all sizing stays inside its result subpanel. */
.wmai-hist-chart { width:100%; max-width:100%; min-width:0; margin:0; text-align:left;
  font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
.wmai-hist-svg { display:block; width:100%; max-width:100%; height:auto; font:inherit; font-size:20px; }
@container (max-width:480px) { .wmai-hist-svg { font-size:27px; } }
.wmai-hist-tick { fill:#b9c9dd; }
.wmai-hist-axis { fill:none; stroke:#ffffff36; stroke-width:1; vector-effect:non-scaling-stroke; }
.wmai-hist-bar { fill:currentColor; }
.wmai-hist-fast { color:#66ccff; }
.wmai-hist-late { color:#ff7fb0; }
.wmai-hist-zero { stroke:#eeeeffb3; stroke-width:1; vector-effect:non-scaling-stroke; }
.wmai-hist-avg { stroke:#ffd76a; stroke-width:1.6; stroke-dasharray:6 5; vector-effect:non-scaling-stroke; }
.wmai-hist-caption { font-size:clamp(11px,1.8cqw,14px); line-height:1.55; color:#b9c9dd; }
.wmai-hist-caption p { margin:.45em 0; }
.wmai-hist-stats { color:#eef; }
.wmai-hist-mean { color:#ffd76a; }
.wmai-hist-state { color:#eef; border-left:2px solid #66ccff; padding-left:.6em; }
.wmai-hist-overflow { display:flex; flex-wrap:wrap; gap:.2em 1em; }
.wmai-hist-overflow > span { min-width:0; max-width:100%; }
/* Calibration guide: two references, text-only recommendations, existing result scrolling. */
.wmai-cal-guide-body { min-width:0; color:#cde; font-size:clamp(12px,1.8cqw,14px);
  line-height:1.65; overflow-wrap:anywhere; word-break:normal; white-space:normal;
  font-variant-numeric:tabular-nums; }
.wmai-cal-guide-body * { box-sizing:border-box; min-width:0; max-width:100%; }
.wmai-cal-guide-body h3 { margin:0 0 .35em; font-size:1em; font-weight:700; color:#eef; }
.wmai-cal-guide-body p { margin:.4em 0; }
.wmai-cal-guide-body ul, .wmai-cal-guide-body ol { margin:.5em 0; padding-left:1.5em; }
.wmai-cal-guide-body li { margin:.45em 0; padding-left:.1em; }
.wmai-cal-guide-axes { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.9em; }
.wmai-cal-guide-axis { border-top:2px solid #6cf; padding-top:.5em; }
.wmai-cal-guide-axis h3 { color:#6cf; font-size:1.15em; }
.wmai-cal-guide-outcome { margin:.9em 0; padding:.65em .8em; border-left:2px solid #6cf;
  background:#66ccff0a; color:#eef; }
.wmai-cal-guide-warning { border-left-color:#ffd76a; background:#ffd76a0a; }
.wmai-cal-guide-warning h3 { color:#ffd76a; }
.wmai-cal-guide-candidate { color:#eef; font-weight:700; }
.wmai-cal-guide-protocol, .wmai-cal-guide-stats, .wmai-cal-guide-snapshot,
.wmai-cal-guide-safety { margin:.9em 0 0; padding-top:.7em; border-top:1px solid #ffffff1a; }
.wmai-cal-guide-snapshot h3 { color:#6cf; }
.wmai-cal-guide-safety { color:#9ab; }
@container (max-width:480px) {
  .wmai-cal-guide-axes { grid-template-columns:minmax(0,1fr); gap:.6em; }
}
`;

export const JUDGE_COLOR: Record<Judgment, string> = {
  critical: '#ffe14d', perfect: '#ffab3d', great: '#ff5f96', good: '#4fb6ff', miss: '#7b8290',
};

export class Hud {
  readonly field: HTMLDivElement;
  private layer: HTMLDivElement;
  private bg: HTMLDivElement;
  private combo: HTMLDivElement;
  private score: HTMLDivElement;
  private status: HTMLDivElement;
  private panel: HTMLDivElement | null = null;
  private judges: HTMLDivElement[] = [];
  private judgeAt = 0;
  private hits: HTMLDivElement[] = [];
  private hitAt = 0;
  private feedbackEnabled = true;
  private pauseBtn: HTMLButtonElement;
  private acts: HTMLDivElement;
  /** Fired with the `data-act` of whatever button was tapped, e.g. `start`, `back`. */
  onAction: (act: string) => void = () => {};

  constructor(host: HTMLElement) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    host.classList.add('wmai-root');
    this.field = div('wmai-field', host);
    /* container queries let the HUD scale with the playfield, not the viewport */
    this.field.style.containerType = 'inline-size';
    this.bg = div('wmai-bg', this.field);
    this.layer = div('wmai-hud', this.field);
    this.combo = div('wmai-combo', this.layer);
    this.score = div('wmai-score', this.layer);
    this.status = div('wmai-status', this.layer);
    // Fixed pools: heavy chords replace the oldest feedback instead of growing the DOM.
    // Rings precede labels so they cannot obscure FAST/LATE text at the same point.
    for (let i = 0; i < 16; i++) this.hits.push(div('wmai-hit', this.layer));
    for (let i = 0; i < 10; i++) this.judges.push(div('wmai-judge', this.layer));
    this.acts = div('wmai-acts', this.layer);
    this.pauseBtn = document.createElement('button');
    this.pauseBtn.className = 'wmai-pause';
    this.pauseBtn.type = 'button';
    this.pauseBtn.textContent = '❚❚';
    this.pauseBtn.setAttribute('aria-label', '暂停');
    this.pauseBtn.dataset.act = 'pause';
    this.field.appendChild(this.pauseBtn);

    /* one delegated listener: cards are rebuilt all the time, buttons come and go with them */
    this.layer.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act) { e.stopPropagation(); this.onAction(act); return; }
      if (target.classList.contains('wmai-panel')) this.onAction('backdrop');
    });
    this.pauseBtn.addEventListener('click', () => this.onAction('pause'));
  }

  setPause(on: boolean) { this.pauseBtn.classList.toggle('on', on); }

  /** Buttons under a card: `{ label, act }`, where `act` comes back through `onAction`. */
  setActions(list: { label: string; act: string; pri?: boolean }[]) {
    this.acts.replaceChildren(...list.map((a) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `wmai-btn${a.pri ? ' pri' : ''}`;
      b.textContent = a.label;
      b.dataset.act = a.act;
      return b;
    }));
  }

  setBackground(url: string | null) {
    this.bg.style.backgroundImage = url ? `url(${JSON.stringify(url)})` : '';
  }

  /** Background intensity in percent (0–40); non-finite input restores the 18% default.
   * The cover is darkened before compositing, so the flat white haze that hid the judge ring
   * never comes back: brightness only ramps up to the default and above it only opacity grows. */
  setBackgroundBrightness(value: number) {
    const percent = Number.isFinite(value) ? Math.max(0, Math.min(40, value)) : 18;
    const t = Math.min(percent, 18) / 18;
    const opacity = t * 0.1 + (Math.max(percent, 18) - 18) / 22 * 0.08;
    const brightness = 0.2 + t * 0.25;
    this.bg.style.opacity = opacity.toFixed(4);
    this.bg.style.filter = `brightness(${brightness.toFixed(3)}) saturate(.9)`;
  }

  /** Toggle only the extra success rings; judgment labels always remain enabled. */
  setFeedback(enabled: boolean) {
    this.feedbackEnabled = enabled;
    if (!enabled) for (const el of this.hits) el.classList.remove('play');
  }

  /** Stop transient feedback when starting, pausing, or leaving a song. */
  clearFeedback() {
    for (const el of this.judges) {
      el.classList.remove('play');
      el.textContent = '';
    }
    for (const el of this.hits) el.classList.remove('play');
    this.judgeAt = this.hitAt = 0;
  }

  setCombo(n: number) {
    this.combo.textContent = n > 1 ? String(n) : '';
    this.combo.classList.toggle('on', n > 1);
  }

  setScore(text: string) { this.score.textContent = text; }
  setStatus(text: string) { this.status.textContent = text; }

  /** Event-time feedback, in field-relative pixels. Optional hit separates the physical
   * hit point from the label position; legacy calls use x/y for both. */
  flashJudgment(text: string, judgment: Judgment, x: number, y: number, hit?: { x: number; y: number }) {
    const el = this.judges[this.judgeAt];
    this.judgeAt = (this.judgeAt + 1) % this.judges.length;
    const ring = this.feedbackEnabled && judgment !== 'miss' ? this.hits[this.hitAt] : null;
    el.classList.remove('play');
    el.textContent = text;
    el.style.color = JUDGE_COLOR[judgment];
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    if (ring) {
      this.hitAt = (this.hitAt + 1) % this.hits.length;
      ring.classList.remove('play');
      ring.style.color = JUDGE_COLOR[judgment];
      ring.style.left = `${hit?.x ?? x}px`;
      ring.style.top = `${hit?.y ?? y}px`;
    }
    // Flush once after both resets: CSS animations start now, not at note/song time.
    void el.offsetWidth;
    el.classList.add('play');
    ring?.classList.add('play');
  }

  /** Centre card; pass null to clear it. Returns the card so callers can wire up rows. */
  showCard(html: string | null): HTMLDivElement | null {
    if (this.panel) { this.panel.remove(); this.panel = null; }
    this.setActions([]);
    this.setPause(false);
    if (html === null) return null;
    this.panel = div('wmai-panel', this.layer);
    const card = div('wmai-card', this.panel);
    // Card markup is a fixed internal template; callers escape every dynamic field themselves.
    // pi-lens-ignore: no-inner-html -- fixed internal template, dynamic fields escaped by callers
    card.innerHTML = html;
    /* actions live under the card, not inside it, so a card redraw cannot lose them */
    card.appendChild(this.acts);
    card.querySelector('.wmai-row.sel')?.scrollIntoView({ block: 'nearest' });
    return card;
  }
}

function div(cls: string, parent: HTMLElement): HTMLDivElement {
  const el = document.createElement('div');
  el.className = cls;
  parent.appendChild(el);
  return el;
}
