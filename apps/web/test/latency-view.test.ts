import { describe, expect, test, vi } from 'vitest';
import type { LatencySnapshot } from '../src/input-latency';
import { latencyHtml, type AudioLatencyInfo } from '../src/latency-view';

function snapshot(): LatencySnapshot {
  const empty = () => ({ count: 0, p50Ms: null, p95Ms: null, maxMs: null });
  return {
    capacity: 512, total: 0, retained: 0, invalid: 0,
    invalidEventTimestamps: 0, unpairedSounds: 0,
    sources: { keyboard: 0, pointer: 0, serial: 0 },
    lanes: { button: 0, area: 0 },
    outcomes: { scheduled: 0, unavailable: 0, 'not-running': 0, muted: 0 },
    metrics: {
      handler: empty(), queueWait: empty(), frameDispatch: empty(),
      eventToConsume: empty(), dispatch: empty(), dispatchToSound: empty(),
      soundCall: empty(), eventToSoundReturn: empty(), judgmentCallback: empty(),
    },
  };
}
const unknownAudio: AudioLatencyInfo = { state: 'unknown', baseMs: null, outputMs: null };
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const text = (node: Node) => node.textContent!.replace(/\s+/g, ' ').trim();
const render = (s = snapshot(), enabled = true, audio = unknownAudio) => parse(latencyHtml(s, enabled, audio));
function metricRows(doc: Document): string[][] {
  return Array.from(doc.querySelectorAll('table[aria-label="延迟指标"] tbody tr'), row =>
    Array.from(row.querySelectorAll('th, td'), text));
}
function populated(): LatencySnapshot {
  const s = snapshot();
  s.total = 530;
  s.retained = 512;
  s.invalid = 2;
  s.invalidEventTimestamps = 3;
  s.unpairedSounds = 4;
  s.sources = { keyboard: 300, pointer: 200, serial: 12 };
  s.lanes = { button: 400, area: 112 };
  s.metrics = {
    handler: { count: 512, p50Ms: 0.25, p95Ms: 0.75, maxMs: 1.25 },
    queueWait: { count: 512, p50Ms: 8, p95Ms: 15.25, maxMs: 23 },
    frameDispatch: { count: 512, p50Ms: 0, p95Ms: 0.25, maxMs: 0.75 },
    eventToConsume: { count: 509, p50Ms: 9, p95Ms: 17, maxMs: 25 },
    dispatch: { count: 512, p50Ms: 0.5, p95Ms: 1, maxMs: 2 },
    dispatchToSound: { count: 7, p50Ms: 0.25, p95Ms: 0.5, maxMs: 1 },
    soundCall: { count: 7, p50Ms: 0.125, p95Ms: 0.25, maxMs: 0.5 },
    eventToSoundReturn: { count: 6, p50Ms: 9.5, p95Ms: 18, maxMs: 26 },
    judgmentCallback: { count: 10, p50Ms: 0.25, p95Ms: 2, maxMs: 4 },
  };
  s.outcomes = { scheduled: 4, unavailable: 1, 'not-running': 1, muted: 1 };
  return s;
}

describe('latencyHtml in a real browser DOMParser', () => {
  // Catches fabricated zeroes, missing populations and a non-scrollable result body.
  test('empty collection keeps all nine metric populations unknown rather than zero ms', () => {
    const doc = render();
    expect(doc.querySelector('h1')?.textContent).toBe('延迟诊断');
    expect(text(doc.body)).toContain('采集下一局：开');
    expect(text(doc.body)).toContain('暂无消费样本');
    expect(text(doc.body)).toContain('最近最多 512 条消费条目');
    expect(text(doc.body)).toContain('累计消费 0');
    expect(text(doc.body)).toContain('窗口保留 0');
    expect(metricRows(doc)).toHaveLength(9);
    for (const row of metricRows(doc)) expect(row.slice(1)).toEqual(['0', '—', '—', '—']);
    expect(Array.from(doc.querySelectorAll('table[aria-label="延迟指标"] thead th'), text))
      .toEqual(['指标', 'N', 'P50 (ms)', 'P95 (ms)', 'MAX (ms)']);
    expect(doc.querySelector('.wmai-result-details[tabindex="0"][role="region"]')).not.toBeNull();
    expect(doc.querySelector('table.wmai-result-table')).not.toBeNull();
  });

  // Catches mixed-up stages/units, recomputed populations, rounding and coverage arithmetic.
  test('renders supplied populations and independent stage distributions in milliseconds', () => {
    const doc = render(populated());
    expect(metricRows(doc)).toEqual([
      ['入队→帧采样', '512', '8.0', '15.3', '23.0'],
      ['事件→音效调用返回', '6', '9.5', '18.0', '26.0'],
      ['消费调用耗时', '512', '0.5', '1.0', '2.0'],
      ['入口→入队', '512', '0.3', '0.8', '1.3'],
      ['帧采样→消费', '512', '0.0', '0.3', '0.8'],
      ['事件→消费', '509', '9.0', '17.0', '25.0'],
      ['消费→音效调用', '7', '0.3', '0.5', '1.0'],
      ['音效调用耗时', '7', '0.1', '0.3', '0.5'],
      ['消费→判定回调', '10', '0.3', '2.0', '4.0'],
    ]);
    const output = text(doc.body);
    for (const value of ['累计消费 530', '窗口保留 512', '无效条目 2', '旧样本已覆盖 16',
      '键盘 300', '指针 200', '串口 12', '按钮 400', '区域 112', '无效事件时间戳 3',
      '孤立音效回调 4', '等帧等待']) expect(output).toContain(value);
    expect(text(doc.querySelector('[aria-label="本局累计"]')!)).toContain('累计消费 530');
    expect(text(doc.querySelector('[aria-label="本局累计"]')!)).toContain('孤立音效回调 4');
    expect(text(doc.querySelector('[aria-label="窗口统计"]')!)).toContain('键盘 300');
    expect(text(doc.querySelector('[aria-label="窗口统计"]')!)).toContain('无效事件时间戳 3');
    expect(text(doc.querySelector('[aria-label="窗口音效回调"]')!)).toContain('已调度 4');
  });

  // Catches treating all consumed inputs as successful audio or synthesizing a zero duration.
  test('unsuccessful SFX and inputs with no sound callback do not fabricate audio measurements', () => {
    const s = snapshot();
    s.total = s.retained = 8;
    s.outcomes = { scheduled: 0, unavailable: 2, 'not-running': 1, muted: 3 };
    const doc = render(s);
    const output = text(doc.body);
    for (const value of ['已调度 0', '无节点 2', '上下文未运行 1', '击打音关闭 3']) {
      expect(output).toContain(value);
    }
    for (const row of metricRows(doc).filter(row => ['消费→音效调用', '音效调用耗时', '事件→音效调用返回'].includes(row[0]))) {
      expect(row.slice(1)).toEqual(['0', '—', '—', '—']);
    }
    expect(output).toContain('未触发回调不代表丢音');
    expect(output).toContain('未触发 onSound 的条目不代表音效失败');
    expect(output).toContain('返回音频节点且 context running');
  });

  // Catches hiding the previous snapshot when the next-run switch is disabled.
  test('switching next-run collection off leaves the supplied previous run readable', () => {
    const s = populated();
    const doc = render(s, false);
    expect(text(doc.body)).toContain('采集下一局：关');
    expect(text(doc.body)).toContain('累计消费 530');
    expect(metricRows(doc)).toEqual(metricRows(render(s, true)));
  });

  // Catches null-as-zero, seconds conversion, and base/output summation.
  test('shows unknown browser reports separately from real reported zero ms', () => {
    const unknown = render();
    expect(text(unknown.querySelector('[aria-label="浏览器音频报告"]')!))
      .toContain('baseLatency — ms');
    expect(text(unknown.querySelector('[aria-label="浏览器音频报告"]')!))
      .toContain('outputLatency — ms');
    const reported = render(snapshot(), true, { state: 'running', baseMs: 0, outputMs: 12.25 });
    const audio = text(reported.querySelector('[aria-label="浏览器音频报告"]')!);
    expect(audio).toContain('状态 running');
    expect(audio).toContain('baseLatency 0.0 ms');
    expect(audio).toContain('outputLatency 12.3 ms');
    expect(audio).not.toContain('总延迟');
  });

  // Catches NaN/Infinity leakage, negative zero and scientific notation conversion overflow.
  test('formats finite outliers safely and rejects non-finite values without inventing zero', () => {
    const s = snapshot();
    s.metrics.handler = { count: 3, p50Ms: 1e-7, p95Ms: 1e21, maxMs: 1.7e308 };
    s.metrics.soundCall = { count: 2, p50Ms: Number.NaN, p95Ms: Number.POSITIVE_INFINITY, maxMs: null };
    s.metrics.queueWait = { count: 1, p50Ms: -0, p95Ms: -0.001, maxMs: 0 };
    const doc = render(s, true, { state: 'unknown', baseMs: Number.NaN, outputMs: Infinity });
    const rows = new Map(metricRows(doc).map(([label, ...values]) => [label, values]));
    expect(rows.get('入口→入队')).toEqual(['3', '0.0', '1e+21', '1.7e+308']);
    expect(rows.get('入队→帧采样')).toEqual(['1', '0.0', '0.0', '0.0']);
    expect(rows.get('音效调用耗时')).toEqual(['2', '—', '—', '—']);
    expect(text(doc.body)).not.toMatch(/NaN|Infinity|-0\.0/);
  });

  // Catches accidentally interpolating an untrusted browser state as markup/attributes.
  test('escapes audio state as text rather than creating executable DOM', () => {
    const state = '<img src=x onerror="alert(1)"> & \'quoted\'';
    const doc = render(snapshot(), true, { state, baseMs: null, outputMs: null });
    expect(text(doc.body)).toContain(state);
    expect(doc.querySelector('img, script, [onerror]')).toBeNull();
  });

  // Catches moving critical measurement limitations inside collapsed fine print.
  test('keeps physical-latency limitations visible and correlation rules in the report', () => {
    const doc = render();
    const visible = doc.body.cloneNode(true) as HTMLElement;
    visible.querySelectorAll('details').forEach(node => node.remove());
    const output = text(visible);
    for (const value of ['软件调度不等于实际出声', '设备扫描', 'USB', '系统输入', '耳机出声',
      '串口起点为 JS 收到边沿', '不相加', '0 ms 是报告值', '零物理延迟',
      '少量开销', '合成测试不是实机听感证据']) expect(output).toContain(value);
    expect(text(doc.body)).toContain('不假设 onJudgment 先于 onSound');
    expect(text(doc.body)).toContain('帧推进孤立音效不计入关联样本');
  });

  // Catches snapshot mutation, DOM writes, persistence and unsolicited audio initialization.
  test('is repeatable pure HTML with no writes, playback or view-owned action controls', () => {
    const s = populated();
    Object.values(s.metrics).forEach(Object.freeze);
    Object.freeze(s.metrics);
    Object.freeze(s.sources);
    Object.freeze(s.lanes);
    Object.freeze(s.outcomes);
    Object.freeze(s);
    const audio = Object.freeze({ state: 'suspended', baseMs: 0, outputMs: null });
    const body = document.body.innerHTML;
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const create = vi.spyOn(document, 'createElement');
    const context = vi.spyOn(window, 'AudioContext');
    let html: string;
    try {
      html = latencyHtml(s, false, audio);
      expect(latencyHtml(s, false, audio)).toBe(html);
      expect(document.body.innerHTML).toBe(body);
      expect(storage).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(context).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
    const doc = parse(html!);
    expect(doc.querySelector('button, input, select, textarea, audio, video, script, iframe, [autoplay], [onclick]'))
      .toBeNull();
  });
});
