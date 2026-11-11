import { describe, expect, test } from 'vitest';
import type { TimingSummary } from '@wmai/gameplay';
import * as resultTiming from '../src/result-timing';
import {
  timingDetailsHtml, timingSummaryHtml, type ResultTimingReport, type RunSettings,
} from '../src/result-timing';

const empty = (): TimingSummary => ({
  count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null,
});
const settings: RunSettings = { a: 0.1, b: -0.2, offsetMs: 12.5, speed: 7.5, guide: true, hit: false };
function report(): ResultTimingReport {
  return {
    groups: {
      tap: empty(), hold: empty(), 'slide-head': empty(), touch: empty(), 'touch-hold': empty(), slide: empty(),
    },
    keys: empty(), total: empty(), settings: { ...settings }, settingsChanged: false, complete: true,
  };
}
// HTML is the public boundary: parse only the simple generated headings/table cells.
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
function rows(html: string): string[][] {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) => text(cell[1])),
  );
}

// Catches mixing Touch/Slide samples into the main calibration population.
describe('compact timing summary', () => {
  test('uses the same key-head population for counts, FAST/LATE, AVG and sigma', () => {
    const r = report();
    r.total = { count: 17, fast: 6, late: 8, onTime: 3, avgMs: 99, stdDevMs: 88 };
    r.keys = { count: 5, fast: 2, late: 2, onTime: 1, avgMs: -2.25, stdDevMs: 3.25 };
    const html = timingSummaryHtml(r);
    const output = text(html);
    expect(output).toContain('按键头 N=5');
    expect(output).toContain('FAST 2 / LATE 2');
    expect(output).not.toContain('N=17');
    expect(output).not.toContain('FAST 6');
    expect(output).toContain('采样早晚/含CP');
    expect(output).toContain('非街机评分计数');
    expect(output).toContain('按键头 N=5');
    expect(output).toContain('TAP / HOLD 头 / STAR 头');
    expect(output).toContain('AVG -2.3 ms');
    expect(output).toContain('σ 3.3 ms');
    expect(output).not.toContain('99.0');
    expect(output).not.toContain('88.0');
    expect(html).not.toMatch(/<(?:button|input)\b/);
  });

  test('separates an empty key-head subset from a nonempty total', () => {
    const r = report();
    r.total = { count: 1, fast: 0, late: 1, onTime: 0, avgMs: 20, stdDevMs: null };
    const output = text(timingSummaryHtml(r));
    expect(output).not.toContain('N=1');
    expect(output).toContain('FAST 0 / LATE 0');
    expect(output).toContain('按键头 N=0');
    expect(output).toContain('按键头暂无有效采样');
    expect(output).toContain('AVG —');
    expect(output).not.toContain('AVG 0.0');
  });
});

// Catches missing/reordered kinds, wrong units, omitted counts, and lost error signs.
describe('timing details', () => {
  test('renders the six head/tail kinds in five columns with actual sample values', () => {
    const r = report();
    r.groups = {
      tap: { count: 3, fast: 1, late: 2, onTime: 0, avgMs: 2.25, stdDevMs: 1.25 },
      hold: { count: 2, fast: 2, late: 0, onTime: 0, avgMs: -6.25, stdDevMs: 2.25 },
      'slide-head': { count: 1, fast: 0, late: 1, onTime: 0, avgMs: 4, stdDevMs: 0 },
      touch: { count: 2, fast: 0, late: 0, onTime: 2, avgMs: 0, stdDevMs: 0 },
      'touch-hold': empty(),
      slide: { count: 4, fast: 1, late: 3, onTime: 0, avgMs: 12.5, stdDevMs: 9.5 },
    };
    r.total = { count: 12, fast: 4, late: 6, onTime: 2, avgMs: 4, stdDevMs: 8 };
    const html = timingDetailsHtml(r);
    expect(html).toMatch(/<h1\b[^>]*>判定详情<\/h1>/);
    expect(text(html.match(/<h2\b[^>]*>(.*?)<\/h2>/s)![1])).toBe('误差负FAST正LATE');
    expect(rows(html)).toEqual([
      ['类型', 'N', 'F/L', 'AVG (ms)', 'σ (ms)'],
      ['TAP', '3', '1/2', '+2.3', '1.3'],
      ['HOLD 头', '2', '2/0', '-6.3', '2.3'],
      ['STAR 头', '1', '0/1', '+4.0', '—'],
      ['TOUCH', '2', '0/0', '0.0', '0.0'],
      ['TOUCH HOLD 头', '0', '0/0', '—', '—'],
      ['SLIDE 尾', '4', '1/3', '+12.5', '9.5'],
    ]);
    expect(text(html)).toContain('MISS不采样');
    expect(text(html)).toContain('CP计入');
    expect(text(html)).toContain('HOLD / TOUCH HOLD按头部采样，与尾部评分不同');
    expect(text(html)).toContain('总体标准差');
    expect(text(html)).toContain('越小越集中');
    expect(text(html)).toContain('样本少勿武断');
    expect(text(html)).toContain('F/L = FAST/LATE');
    expect(html).not.toMatch(/<(?:button|input)\b/);
  });

  test('zero samples show an explicit empty state rather than a fabricated zero-millisecond average', () => {
    const r = report();
    for (const render of [timingSummaryHtml, timingDetailsHtml]) {
      const output = text(render(r));
      expect(output).toContain('暂无有效误差采样');
      expect(output).not.toMatch(/(?:AVG|σ)\s*[+-]?0\.0/);
      expect(output).not.toContain('null');
    }
    for (const row of rows(timingDetailsHtml(r)).slice(1)) {
      expect(row.slice(1)).toEqual(['0', '0/0', '—', '—']);
    }
  });

  test('sigma is unavailable for a single sample even if a caller supplies zero', () => {
    const r = report();
    r.keys = r.total = { count: 1, fast: 1, late: 0, onTime: 0, avgMs: -1, stdDevMs: 0 };
    const output = text(timingSummaryHtml(r));
    expect(output).toContain('AVG -1.0 ms');
    expect(output).toContain('σ —');
    expect(output).not.toContain('σ 0.0');
  });

  test('rounding near zero does not invent a negative zero', () => {
    const r = report();
    r.keys = r.total = { count: 2, fast: 1, late: 1, onTime: 0, avgMs: -0.001, stdDevMs: 0.001 };
    expect(text(timingSummaryHtml(r))).toContain('AVG 0.0 ms');
    expect(text(timingSummaryHtml(r))).not.toContain('-0.0');
  });
});

describe('distribution panel', () => {
  test('old in-memory reports without histogram data do not invent empty observations', () => {
    const render = resultTiming.timingDistributionHtml;
    expect(typeof render).toBe('function');
    const r = report();
    r.keys = { count: 2, fast: 1, late: 1, onTime: 0, avgMs: 0, stdDevMs: 20 };
    const html = render(r);
    expect(text(html)).toContain('本局未记录误差分布');
    expect(html).not.toContain('<svg');
    expect(text(html)).toContain('按键头 N=2');
  });

  test('plots the frozen key histogram with partial, changed and paused-run warnings', () => {
    const render = resultTiming.timingDistributionHtml;
    expect(typeof render).toBe('function');
    const r = report();
    r.keys = r.total = { count: 1, fast: 0, late: 0, onTime: 1, avgMs: 0, stdDevMs: null };
    const bins = Array(72).fill(0);
    bins[36] = 1;
    r.keyHistogram = { count: 1, minMs: -150, maxMs: 150, bins, underflow: 0, overflow: 0 };
    Object.freeze(bins);
    Object.freeze(r.keyHistogram);
    r.complete = false;
    r.settingsChanged = r.interrupted = true;
    const html = render(r);
    expect(html).toMatch(/<h1\b[^>]*>误差分布<\/h1>/);
    expect(html).toContain('<svg');
    expect(text(html)).toContain('仅1个样本');
    expect(text(html)).toContain('暂停/回退');
    expect(text(html)).toContain('中途调整');
    expect(text(html)).toContain('未完成游玩');
    expect(r.keyHistogram.bins[36]).toBe(1);
  });
});

// Catches reading globals/current settings, treating display frames as internal tenths,
// dropping boolean choices, or mutating the snapshot while formatting it.
describe('run snapshot and validity', () => {
  test('details warn only when the caller marks the run as interrupted', () => {
    const r = report();
    const warning = '本局含暂停/回退，校准时优先参考连续游玩';
    expect(text(timingDetailsHtml(r))).not.toContain(warning);
    r.interrupted = false;
    expect(text(timingDetailsHtml(r))).not.toContain(warning);
    r.interrupted = true;
    expect(text(timingDetailsHtml(r))).toContain(warning);
    expect(text(timingSummaryHtml(r))).not.toContain(warning);
    expect(r.complete).toBe(true);
  });

  test('details show the pre-run calibration purpose without relabelling ordinary play', () => {
    const r = report();
    expect(text(timingDetailsHtml(r))).toContain('开局用途：普通游玩');
    expect(r.settings.calibrationGoal).toBeUndefined();
    r.settings.calibrationGoal = 'rhythm';
    expect(text(timingDetailsHtml(r))).toContain('开局用途：音押试跑');
    r.settings.calibrationGoal = 'visual';
    expect(text(timingDetailsHtml(r))).toContain('开局用途：目押试跑');
  });

  test('details display only the supplied start-of-run snapshot with units and audio choices', () => {
    const r = report();
    Object.freeze(r.settings);
    const output = text(timingDetailsHtml(r));
    expect(output).toContain('开局设置快照');
    expect(output).toContain('A +0.1 帧');
    expect(output).toContain('B -0.2 帧');
    expect(output).toContain('设备偏移 +12.5 ms');
    expect(output).toContain('流速 7.5');
    expect(output).toContain('正解音 开');
    expect(output).toContain('击打音 关');
    expect(r.settings).toEqual(settings);
    const other = report();
    other.settings = { a: -1.2, b: 1.3, offsetMs: -8, speed: 4, guide: false, hit: true };
    const second = text(timingDetailsHtml(other));
    expect(second).toContain('A -1.2 帧');
    expect(second).toContain('B +1.3 帧');
    expect(second).toContain('设备偏移 -8.0 ms');
    expect(second).toContain('流速 4');
    expect(second).toContain('正解音 关');
    expect(second).toContain('击打音 开');
  });

  test.each([true, false])('details display buttonCue=%s from a readonly start snapshot', (buttonCue) => {
    const r = report();
    r.settings.buttonCue = buttonCue;
    Object.freeze(r.settings);
    Object.freeze(r);
    const before = JSON.stringify(r);
    const html = timingDetailsHtml(r);
    expect(text(html)).toContain(`即时按键音 ${buttonCue ? '开' : '关'}`);
    expect(text(html)).not.toContain('旧报告');
    expect(html).not.toMatch(/<(?:button|input|select|textarea|form|a)\b|\bonclick\s*=|\bdata-act\s*=/);
    expect(JSON.stringify(r)).toBe(before);
  });

  test('legacy details disclose the missing cue field without inventing a recorded choice', () => {
    const r = report();
    Object.freeze(r.settings);
    Object.freeze(r);
    const before = JSON.stringify(r);
    const output = text(timingDetailsHtml(r));
    expect(output).toContain('即时按键音 未记录');
    expect(output).toContain('旧报告无此字段');
    expect(output).toContain('仅比较时按关兼容');
    expect(output).not.toMatch(/即时按键音 [开关]/);
    expect(r.settings).not.toHaveProperty('buttonCue');
    expect(JSON.stringify(r)).toBe(before);
  });

  test.each([timingSummaryHtml, timingDetailsHtml])('%p warns on changed settings and incomplete play independently', (render) => {
    const r = report();
    expect(text(render(r))).not.toContain('不宜据此校准');
    expect(text(render(r))).not.toContain('不记有效成绩');
    r.settingsChanged = true;
    expect(text(render(r))).toContain('中途调整过设置，不宜据此校准');
    expect(text(render(r))).not.toContain('不记有效成绩');
    r.settingsChanged = false;
    r.complete = false;
    expect(text(render(r))).not.toContain('不宜据此校准');
    expect(text(render(r))).toContain('未完成游玩/仅供观察，不记有效成绩');
    r.settingsChanged = true;
    expect(text(render(r))).toContain('中途调整过设置，不宜据此校准');
    expect(text(render(r))).toContain('未完成游玩/仅供观察，不记有效成绩');
  });
});
