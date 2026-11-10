import type { TimingHistogram, TimingSummary } from '@wmai/gameplay';

const LEFT = 52;
const RIGHT = 524;
const TOP = 52;
const BASE = 216;

/** Display precision matches the timing summary; coordinates retain the unrounded mean. */
function meanLabel(value: number): string {
  const magnitude = Math.abs(value).toFixed(1);
  return `${Number(magnitude) === 0 ? '' : value < 0 ? '-' : '+'}${magnitude}`;
}

/** Pure view of the caller's matching key-head snapshots; never re-bins or mutates them. */
export function timingHistogramHtml(hist: TimingHistogram, summary: TimingSummary): string {
  const peak = hist.count > 0 ? Math.max(0, ...hist.bins) : 0;
  const width = RIGHT - LEFT;
  const x = (ms: number) => LEFT + (ms - hist.minMs) / (hist.maxMs - hist.minMs) * width;
  const step = width / hist.bins.length;
  const bars = peak > 0 ? hist.bins.map((count, index) => {
    if (count <= 0) return '';
    // Divide first: count * plotHeight can overflow even with finite sample counts.
    const height = (count / peak) * (BASE - TOP);
    const midpoint = hist.minMs + (index + 0.5) * (hist.maxMs - hist.minMs) / hist.bins.length;
    return `<rect class="wmai-hist-bar ${midpoint < 0 ? 'wmai-hist-fast' : 'wmai-hist-late'}" x="${LEFT + index * step}" y="${BASE - height}" width="${step - 0.7}" height="${height}"/>`;
  }).join('') : '';
  const avg = hist.count > 0 && summary.count > 0 && summary.avgMs !== null && Number.isFinite(summary.avgMs)
    ? summary.avgMs : null;
  const avgInRange = avg !== null && avg >= hist.minMs && avg <= hist.maxMs;
  const avgLine = avgInRange
    ? `<line class="wmai-hist-avg" x1="${x(avg!)}" x2="${x(avg!)}" y1="${TOP}" y2="${BASE}"/>` : '';
  const state = hist.count === 0 ? '暂无有效误差采样'
    : peak === 0 ? '范围内无样本，采样均在显示范围外' : '';

  return `<figure class="wmai-hist-chart">
    <svg class="wmai-hist-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 260" role="img" aria-label="按键头误差直方图，72桶，横轴误差毫秒，纵轴次数">
      <text class="wmai-hist-tick" x="${LEFT}" y="28" text-anchor="start">次数 · 峰值 ${peak}</text>
      <path class="wmai-hist-axis" d="M ${LEFT} ${TOP} V ${BASE} H ${RIGHT}"/>
      ${bars}
      <line class="wmai-hist-zero" x1="${x(0)}" x2="${x(0)}" y1="${TOP}" y2="${BASE}"/>
      ${avgLine}
      <text class="wmai-hist-tick" x="44" y="222" text-anchor="end">0</text>
      <text class="wmai-hist-tick" x="${LEFT}" y="246" text-anchor="start">-150 ms</text>
      <text class="wmai-hist-tick" x="${x(0)}" y="246" text-anchor="middle">0</text>
      <text class="wmai-hist-tick" x="${RIGHT}" y="246" text-anchor="end">+150 ms</text>
    </svg>
    <figcaption class="wmai-hist-caption">
      <p class="wmai-hist-stats">N=${hist.count} · <span class="wmai-hist-mean">AVG ${avg === null ? '—' : meanLabel(avg)} ms${avg !== null && !avgInRange ? '（超出显示范围，不画线）' : ''}</span></p>
      ${state ? `<p class="wmai-hist-state">${state}</p>` : ''}
      ${hist.count === 1 ? '<p class="wmai-hist-state">仅1个样本，不能判断稳定性</p>' : ''}
      <p class="wmai-hist-legend"><span class="wmai-hist-fast">负区间（早）</span> / <span class="wmai-hist-late">非负区间（零或晚）</span>；按区间着色，非判定档位。浅白零线，金色虚线 AVG。</p>
      <p class="wmai-hist-note">0 ms归入右侧桶，不计FAST/LATE。</p>
      <p class="wmai-hist-note">72桶 · 每桶约4.17 ms · N含溢出</p>
      <p class="wmai-hist-overflow"><span>左溢出 ${hist.underflow}（&lt;-150 ms）</span><span>右溢出 ${hist.overflow}（&gt;+150 ms）</span></p>
    </figcaption>
  </figure>`;
}
