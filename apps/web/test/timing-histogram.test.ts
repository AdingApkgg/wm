import { describe, expect, test } from 'bun:test';
import type { TimingHistogram, TimingSummary } from '@wmai/gameplay';
import { timingHistogramHtml } from '../src/timing-histogram';

// Local fixtures intentionally do not load the gameplay aggregator at runtime.
function histogram(entries: [number, number][] = [], underflow = 0, overflow = 0): TimingHistogram {
  const bins = Array<number>(72).fill(0);
  for (const [index, count] of entries) bins[index] = count;
  return { minMs: -150, maxMs: 150, bins, underflow, overflow,
    count: entries.reduce((sum, [, count]) => sum + count, underflow + overflow) };
}
function summary(count: number, avgMs: number | null): TimingSummary {
  return { count, avgMs, fast: 0, late: count, onTime: 0, stdDevMs: count >= 2 ? 1 : null };
}
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
type Attributes = Record<string, string>;
function elements(html: string, tag: string, className: string): Attributes[] {
  return [...html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'g'))]
    .map((match) => Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/g)]
      .map((attr) => [attr[1], attr[2]])))
    .filter((attrs) => attrs.class?.split(' ').includes(className));
}
const bars = (html: string) => elements(html, 'rect', 'wmai-hist-bar');
const average = (html: string) => elements(html, 'line', 'wmai-hist-avg');
const zero = (html: string) => elements(html, 'line', 'wmai-hist-zero')[0];
function axisTexts(html: string): { attrs: Attributes; value: string }[] {
  return [...html.matchAll(/<text\b([^>]*)>(.*?)<\/text>/gs)].map((match) => ({
    attrs: Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/g)]
      .map((attr) => [attr[1], attr[2]])), value: text(match[2]),
  }));
}

// Catches fabricated samples/averages and division by zero on an empty plot.
describe('timing histogram states', () => {
  test('N=0 has an explicit empty state, no bars and no AVG line', () => {
    const html = timingHistogramHtml(histogram(), summary(0, null));
    expect(text(html)).toContain('N=0');
    expect(text(html)).toContain('暂无有效误差采样');
    expect(text(html)).toContain('AVG —');
    expect(bars(html)).toHaveLength(0);
    expect(average(html)).toHaveLength(0);
    expect(html).not.toMatch(/NaN|Infinity/);
  });

  test('one sample can draw a bar but cannot imply stability', () => {
    const html = timingHistogramHtml(histogram([[36, 1]]), summary(1, 1));
    expect(bars(html)).toHaveLength(1);
    expect(Number(bars(html)[0].height)).toBeGreaterThan(0);
    expect(text(html)).toContain('仅1个样本，不能判断稳定性');
    expect(text(html)).toContain('N=1');
  });

  test('all out-of-range samples retain N and separate real overflow counts without edge bars', () => {
    const html = timingHistogramHtml(histogram([], 2, 3), summary(5, 180));
    expect(text(html)).toContain('N=5');
    expect(text(html)).toContain('范围内无样本');
    expect(text(html)).not.toContain('暂无有效误差采样');
    expect(text(html)).toContain('左溢出 2');
    expect(text(html)).toContain('右溢出 3');
    expect(text(html)).toContain('AVG +180.0 ms');
    expect(text(html)).toContain('超出显示范围');
    expect(bars(html)).toHaveLength(0);
    expect(average(html)).toHaveLength(0);
    expect(html).not.toMatch(/NaN|Infinity/);
  });
});

// Catches equal-height/count-based scaling, dropped bins and overflow folded into edges.
describe('histogram SVG geometry', () => {
  test('nonempty bins use the actual peak for proportional heights and distinct positions', () => {
    const html = timingHistogramHtml(histogram([[0, 2], [35, 4], [36, 8], [71, 1]], 3, 2), summary(20, 3));
    const drawn = bars(html);
    expect(drawn).toHaveLength(4);
    const heights = drawn.map((bar) => Number(bar.height));
    expect(heights.every((height) => height > 0)).toBe(true);
    expect(heights[0] / heights[2]).toBeCloseTo(0.25, 5);
    expect(heights[1] / heights[2]).toBeCloseTo(0.5, 5);
    expect(heights[3] / heights[2]).toBeCloseTo(0.125, 5);
    const reference = zero(html);
    expect(Number(drawn[2].y)).toBeCloseTo(Number(reference.y1), 5);
    expect(Number(drawn[2].y) + heights[2]).toBeCloseTo(Number(reference.y2), 5);
    expect(new Set(drawn.map((bar) => bar.x)).size).toBe(4);
    expect(drawn[0].class).toContain('wmai-hist-fast');
    expect(drawn[1].class).toContain('wmai-hist-fast');
    expect(drawn[2].class).toContain('wmai-hist-late');
    expect(drawn[3].class).toContain('wmai-hist-late');
    expect(text(html)).toContain('峰值 8');
    expect(text(html)).toContain('N=20');
  });

  test('AVG uses the actual signed mean rather than a bucket center', () => {
    const html = timingHistogramHtml(histogram([[35, 1], [36, 1]]), summary(2, 1.25));
    const ticks = axisTexts(html);
    const left = Number(ticks.find((tick) => tick.value === '-150 ms')!.attrs.x);
    const right = Number(ticks.find((tick) => tick.value === '+150 ms')!.attrs.x);
    const line = average(html)[0];
    expect(Number(line.x1)).toBeCloseTo(left + (right - left) * 121 / 240, 5);
    expect(line.x1).toBe(line.x2);
    expect(Number(zero(html).x1)).toBeCloseTo((left + right) / 2, 5);
    expect(text(html)).toContain('AVG +1.3 ms');
    const negative = timingHistogramHtml(histogram([[35, 2]]), summary(2, -1.25));
    expect(Number(average(negative)[0].x1)).toBeCloseTo(left + (right - left) * 119 / 240, 5);
    expect(text(negative)).toContain('AVG -1.3 ms');
  });

  test.each([-150, 0, 150])('AVG at %p ms is in range, including both endpoints', (avgMs) => {
    const html = timingHistogramHtml(histogram([[0, 1], [71, 1]]), summary(2, avgMs));
    expect(average(html)).toHaveLength(1);
    const axis = axisTexts(html).find((tick) => avgMs === 0
      ? tick.value === '0' && tick.attrs['text-anchor'] === 'middle'
      : tick.value === `${avgMs > 0 ? '+' : ''}${avgMs} ms`)!;
    expect(Number(average(html)[0].x1)).toBeCloseTo(Number(axis.attrs.x), 5);
  });

  test.each([null, NaN, Infinity, -Infinity, -150.01, 150.01])('no fabricated in-range AVG for %p', (avgMs) => {
    const html = timingHistogramHtml(histogram([[36, 2]]), summary(2, avgMs));
    expect(average(html)).toHaveLength(0);
    expect(text(html)).toContain(avgMs !== null && Number.isFinite(avgMs) ? '超出显示范围' : 'AVG —');
    expect(html).not.toMatch(/NaN|Infinity/);
  });

  test('all 72 occupied bins remain distinct and above zero height', () => {
    const hist = histogram();
    hist.bins.fill(1);
    hist.count = 72;
    const drawn = bars(timingHistogramHtml(hist, summary(72, 0)));
    expect(drawn).toHaveLength(72);
    expect(new Set(drawn.map((bar) => bar.x)).size).toBe(72);
    expect(drawn.every((bar) => Number(bar.height) > 0 && Number(bar.width) > 0)).toBe(true);
  });

  test('zero N suppresses even a supplied finite AVG', () => {
    const html = timingHistogramHtml(histogram(), summary(0, 15));
    expect(average(html)).toHaveLength(0);
    expect(text(html)).toContain('AVG —');
  });

  test('huge peaks and tiny ratios never overflow SVG coordinates', () => {
    const html = timingHistogramHtml(histogram([[0, 1], [36, Number.MAX_VALUE]]), summary(Number.MAX_VALUE, 0));
    expect(html).not.toMatch(/NaN|Infinity/);
    expect(bars(html)).toHaveLength(2);
    for (const bar of bars(html)) {
      for (const key of ['x', 'y', 'width', 'height']) expect(Number.isFinite(Number(bar[key]))).toBe(true);
      expect(Number(bar.height)).toBeGreaterThan(0);
    }
    expect(Number(bars(html)[1].y)).toBeCloseTo(Number(zero(html).y1), 5);
  });
});

// Catches ambiguous colors/units and endpoint text extending outside the mobile viewBox.
test('accessible static SVG explains 72 buckets, axes, direction and overflow even when zero', () => {
  const html = timingHistogramHtml(histogram([[0, 1], [71, 1]]), summary(2, 0));
  const output = text(html);
  expect(output).toContain('72桶');
  expect(output).toContain('每桶约4.17 ms');
  expect(output).toContain('次数');
  expect(output).toContain('峰值 1');
  expect(output).toContain('FAST');
  expect(output).toContain('LATE');
  expect(output).toContain('负区间');
  expect(output).toContain('非负区间');
  expect(output).toContain('按区间着色');
  expect(output).toContain('左溢出 0');
  expect(output).toContain('右溢出 0');
  expect(html).toMatch(/<svg\b[^>]*viewBox="0 0 [\d.]+ [\d.]+"/);
  expect(html).toMatch(/<svg\b[^>]*role="img"[^>]*aria-label="[^"]+"/);
  expect(html).not.toMatch(/<(?:button|canvas|input|script|animate)\b|\bon\w+=/);
  const ticks = axisTexts(html);
  expect(ticks.find((tick) => tick.value === '-150 ms')!.attrs['text-anchor']).toBe('start');
  expect(ticks.find((tick) => tick.value === '+150 ms')!.attrs['text-anchor']).toBe('end');
  expect(ticks.some((tick) => tick.value === '0')).toBe(true);
  expect(elements(html, 'line', 'wmai-hist-zero')).toHaveLength(1);
});

test('a zero-error sample explains its nonnegative bucket without claiming a LATE count', () => {
  const stats = { ...summary(1, 0), fast: 0, late: 0, onTime: 1 };
  const html = timingHistogramHtml(histogram([[36, 1]]), stats);
  expect(bars(html)).toHaveLength(1);
  expect(text(html)).toContain('非负区间');
  expect(text(html)).toContain('0 ms归入右侧桶，不计FAST/LATE');
  expect(stats).toMatchObject({ fast: 0, late: 0, onTime: 1 });
});

test('rendering accepts frozen snapshots without mutation', () => {
  const hist = histogram([[0, 1], [71, 1]], 2, 3);
  const original = structuredClone(hist);
  Object.freeze(hist.bins);
  Object.freeze(hist);
  const stats = Object.freeze(summary(7, -0.001));
  const html = timingHistogramHtml(hist, stats);
  expect(hist).toEqual(original);
  expect(text(html)).toContain('AVG 0.0 ms');
  expect(text(html)).not.toContain('-0.0');
});
