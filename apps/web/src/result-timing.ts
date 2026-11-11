import type { Kind, TimingHistogram, TimingSummary } from '@wmai/gameplay';
import { timingHistogramHtml } from './timing-histogram';

/** A/B are display frames (for example +0.1), not internal tenths. */
export type RunSettings = {
  a: number;
  b: number;
  offsetMs: number;
  speed: number;
  guide: boolean;
  hit: boolean;
  /** Absent only for legacy runs before the independent button cue existed. */
  buttonCue?: boolean;
  /** Chosen before a new trial starts; absent for ordinary gameplay. */
  calibrationGoal?: 'rhythm' | 'visual';
};

export type ResultTimingReport = {
  groups: Record<Kind, TimingSummary>;
  /** The joint sample population of tap + hold + slide-head only. */
  keys: TimingSummary;
  /** All chart key heads, including missed ones, for sampling-coverage checks. */
  keyNoteCount?: number;
  /** Absent only for in-memory reports made before histogram collection was added. */
  keyHistogram?: TimingHistogram;
  total: TimingSummary;
  settings: RunSettings;
  settingsChanged: boolean;
  complete: boolean;
  /** Set by the caller when the run includes a pause or rewind. */
  interrupted?: boolean;
};

const GROUPS: readonly [Kind, string][] = [
  ['tap', 'TAP'], ['hold', 'HOLD 头'], ['slide-head', 'STAR 头'],
  ['touch', 'TOUCH'], ['touch-hold', 'TOUCH HOLD 头'], ['slide', 'SLIDE 尾'],
];

/** Round once for display; a sub-resolution negative error must not become -0.0. */
function decimal(value: number | null, signed = false): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value).toFixed(1);
  return `${Number(magnitude) === 0 ? '' : value < 0 ? '-' : signed ? '+' : ''}${magnitude}`;
}

function average(summary: TimingSummary): string {
  return summary.count > 0 ? decimal(summary.avgMs, true) : '—';
}

function sigma(summary: TimingSummary): string {
  return summary.count >= 2 ? decimal(summary.stdDevMs) : '—';
}

function warnings(report: ResultTimingReport): string {
  return [
    report.settingsChanged ? '<p class="wmai-result-warning">中途调整过设置，不宜据此校准</p>' : '',
    !report.complete ? '<p class="wmai-result-warning">未完成游玩/仅供观察，不记有效成绩</p>' : '',
  ].join('');
}

/** Small insert for an existing result card. Populations are supplied by the caller. */
export function timingSummaryHtml(report: ResultTimingReport): string {
  const { total, keys } = report;
  return `<section class="wmai-result-summary" aria-label="误差采样摘要">
    <p>按键头 N=${keys.count} · FAST ${keys.fast} / LATE ${keys.late}</p>
    <p class="wmai-result-note">采样早晚/含CP，非街机评分计数</p>
    ${keys.count === 0 ? `<p class="wmai-result-empty">${total.count === 0 ? '暂无有效误差采样' : '按键头暂无有效采样；其他类型见详情'}</p>` : ''}
    <p>AVG ${average(keys)} ms · σ ${sigma(keys)} ms</p>
    <p class="wmai-result-note">TAP / HOLD 头 / STAR 头${keys.count === 0 ? ' · 按键头暂无有效采样' : ''}</p>
    ${warnings(report)}
  </section>`;
}

/** A separate view keeps the six-kind table readable without a plot above it. */
export function timingDistributionHtml(report: ResultTimingReport): string {
  return `<h1 class="wmai-result-title">误差分布</h1>
    <h2 class="wmai-result-subtitle">按键头 · 负FAST，正LATE</h2>
    <div class="wmai-result-details" tabindex="0" role="region" aria-label="按键头误差分布">
      ${timingSummaryHtml(report)}
      ${report.interrupted ? '<p class="wmai-result-warning">本局含暂停/回退，校准时优先参考连续游玩</p>' : ''}
      ${report.keyHistogram ? timingHistogramHtml(report.keyHistogram, report.keys) : '<p class="wmai-result-note">本局未记录误差分布，重开后可查看。</p>'}
    </div>`;
}

/** Full card innerHTML; title and HUD-owned actions stay outside the scrolling body. */
export function timingDetailsHtml(report: ResultTimingReport): string {
  const s = report.settings;
  const rows = GROUPS.map(([kind, label]) => {
    const group = report.groups[kind];
    return `<tr><th scope="row">${label}</th><td>${group.count}</td><td>${group.fast}/${group.late}</td><td>${average(group)}</td><td>${sigma(group)}</td></tr>`;
  }).join('');
  return `<h1 class="wmai-result-title">判定详情</h1>
    <h2 class="wmai-result-subtitle">误差负FAST正LATE</h2>
    <div class="wmai-result-details" tabindex="0" role="region" aria-label="判定统计与开局设置">
      ${timingSummaryHtml(report)}
      <p class="wmai-result-note">全类型有效采样 N=${report.total.count}；主摘要仅统计按键头，其他类型见下表。</p>
      ${report.interrupted ? '<p class="wmai-result-warning">本局含暂停/回退，校准时优先参考连续游玩</p>' : ''}
      <table class="wmai-result-table" aria-label="六类误差采样">
        <colgroup><col class="wmai-result-kind"><col class="wmai-result-count"><col class="wmai-result-fl"><col><col></colgroup>
        <thead><tr><th scope="col">类型</th><th scope="col">N</th><th scope="col">F/L</th><th scope="col">AVG <br>(ms)</th><th scope="col">σ <br>(ms)</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="wmai-result-note">N = 有效采样数；F/L = FAST/LATE（零误差不计F/L）。MISS不采样，CP计入。</p>
      <p class="wmai-result-note">HOLD / TOUCH HOLD按头部采样，与尾部评分不同。</p>
      <p class="wmai-result-note">AVG为平均误差；σ为总体标准差，越小越集中，但样本少勿武断。N&lt;2时σ显示—。</p>
      <section class="wmai-result-settings" aria-label="开局设置快照">
        <h3>开局设置快照</h3>
        <p>开局用途：${s.calibrationGoal === 'rhythm' ? '音押试跑' : s.calibrationGoal === 'visual' ? '目押试跑' : '普通游玩（未指定校准基准）'}</p>
        <p>A ${decimal(s.a, true)} 帧 · B ${decimal(s.b, true)} 帧</p>
        <p>设备偏移 ${decimal(s.offsetMs, true)} ms · 流速 ${s.speed}</p>
        <p>正解音 ${s.guide ? '开' : '关'} · 击打音 ${s.hit ? '开' : '关'}</p>
        <p>即时按键音 ${s.buttonCue === undefined ? '未记录（旧报告无此字段；仅比较时按关兼容）' : s.buttonCue ? '开' : '关'}</p>
      </section>
    </div>`;
}
