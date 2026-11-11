import { describe, expect, test } from 'vitest';
import type { TimingSummary } from '@wmai/gameplay';
import type { CalibrationAdvice } from '../src/calibration-advice';
import type { ResultTimingReport, RunSettings } from '../src/result-timing';
import { calibrationResultHtml, calibrationSetupHtml } from '../src/calibration-guide';

type Settings = RunSettings & { calibrationGoal?: 'rhythm' | 'visual' };
type Report = ResultTimingReport & { keyNoteCount?: number };
const settings = (): Settings => ({
  a: 0.3, b: -0.2, offsetMs: 12.5, speed: 7.5, guide: false, hit: true,
  calibrationGoal: 'rhythm',
});
const empty = (): TimingSummary => ({
  count: 0, fast: 0, late: 0, onTime: 0, avgMs: null, stdDevMs: null,
});
function report(): Report {
  return {
    groups: { tap: empty(), hold: empty(), 'slide-head': empty(), touch: empty(), 'touch-hold': empty(), slide: empty() },
    keys: { count: 36, fast: 12, late: 24, onTime: 0, avgMs: 3.25, stdDevMs: 8.25 },
    total: { count: 99, fast: 30, late: 69, onTime: 0, avgMs: 88, stdDevMs: 77 },
    settings: settings(), settingsChanged: false, complete: true, interrupted: false, keyNoteCount: 40,
  };
}
const advice = (changes: Partial<CalibrationAdvice> = {}): CalibrationAdvice => ({
  status: 'step', goal: 'rhythm', axis: 'A', reasons: [], sampleCount: 36,
  avgMs: 3.25, stdDevMs: 8.25, current: 0.3, candidate: 0.4, deltaSteps: 1,
  ...changes,
});

// Parse the produced HTML in native Browser Mode, without mocking the DOM or views.
async function inspect(html: string) {
  const document = new DOMParser().parseFromString(`<main>${html}</main>`, 'text/html');
  const text = (selector: string) => Array.from(document.querySelectorAll(selector), el => el.textContent ?? '')
    .join('').replace(/\s+/g, ' ').trim();
  return {
    text: text('main'), h1: text('h1'), h2: text('h2'), outcome: text('.wmai-cal-guide-outcome'),
    candidates: document.querySelectorAll('.wmai-cal-guide-candidate').length,
    regions: Array.from(document.querySelectorAll('.wmai-result-details'), el => ({
      role: el.getAttribute('role'), tabindex: el.getAttribute('tabindex'), label: el.getAttribute('aria-label'),
    })),
    controls: document.querySelectorAll('button, input, select, textarea, form, a, [data-act], [onclick], [role="button"]').length,
  };
}

// Catches losing the scroll/focus contract or slipping application actions into a view.
async function expectCard(html: string) {
  const output = await inspect(html);
  expect(output.h1).toBe('校准向导');
  expect(output.h2.length).toBeGreaterThan(0);
  expect(output.regions).toHaveLength(1);
  expect(output.regions[0].role).toBe('region');
  expect(output.regions[0].tabindex).toBe('0');
  expect(output.regions[0].label).toBeTruthy();
  expect(output.controls).toBe(0);
  return output;
}

describe('setup: separate the two references before play', () => {
  test('explains the ordered manual protocol without changing the supplied settings', async () => {
    const s = Object.freeze(settings());
    const out = await expectCard(calibrationSetupHtml(s, 40));
    expect(out.text).toContain('A 音押');
    expect(out.text).toContain('B 目押');
    expect(out.text).toContain('固定设备与输出');
    expect(out.text).toContain('现有节拍器');
    expect(out.text).toContain('个人按法');
    expect(out.text).toContain('不是硬件延迟真值');
    expect(out.text).toContain('熟悉');
    expect(out.text).toContain('关闭正解音');
    expect(out.text).toContain('跟音乐');
    expect(out.text).toContain('不拿视觉或正解音作主基准');
    expect(out.text).toContain('跟画面触线');
    expect(out.text).toContain('保持A与设备偏移不变');
    expect(out.text).toContain('开局前');
    expect(out.text).toContain('不可事后补标签');
    expect(out.text).toContain('击打音可以保留');
    expect(out.text).toContain('固定其他条件');
    expect(out.text).toContain('仅手动一格后复测');
    expect(out.text).toContain('不会自动修改A/B、设备偏移、声音或流速');
    expect(out.text).toContain('wmai额外设计');
    expect(out.text).toContain('并非Majplay自带自动调参');
    expect(s).toEqual(settings());
  });

  test.each([
    [true, 40, '正解音开启'],
    [false, 29, '按键头不足30'],
    [false, Number.NaN, '按键头总数缺失或不可信'],
    [false, Number.POSITIVE_INFINITY, '按键头总数缺失或不可信'],
    [false, -1, '按键头总数缺失或不可信'],
    [false, 30.5, '按键头总数缺失或不可信'],
  ])('guide=%s, heads=%s explicitly refuses startup', async (guide, count, reason) => {
    const s = Object.freeze({ ...settings(), guide });
    const out = await inspect(calibrationSetupHtml(s, count));
    expect(out.outcome).toContain('暂不能启动试跑');
    expect(out.outcome).toContain(reason);
    expect(out.text).toContain('不会自动关闭正解音');
    expect(s.guide).toBe(guide);
  });

  test('shows both refusal reasons together and admits exactly 30 heads with guide off', async () => {
    const blocked = await inspect(calibrationSetupHtml({ ...settings(), guide: true }, 29));
    expect(blocked.outcome).toContain('正解音开启');
    expect(blocked.outcome).toContain('按键头不足30');
    const allowed = await inspect(calibrationSetupHtml(settings(), 30));
    expect(allowed.outcome).toContain('可以选择音押试跑或目押试跑');
    expect(allowed.outcome).not.toContain('暂不能');
  });
});

describe('button cue snapshot evidence is readonly', () => {
  test.each([true, false])('both views display buttonCue=%s without adding a startup gate', async (buttonCue) => {
    const r = report();
    r.settings.buttonCue = buttonCue;
    Object.freeze(r.settings);
    Object.freeze(r.keys);
    Object.freeze(r);
    const a = Object.freeze(advice());
    const before = JSON.stringify({ r, a });
    const setup = await expectCard(calibrationSetupHtml(r.settings, 40));
    const result = await expectCard(calibrationResultHtml(r, a));
    for (const out of [setup, result]) {
      expect(out.text).toContain(`即时按键音 ${buttonCue ? '开' : '关'}`);
      expect(out.text).not.toContain('旧报告');
      expect(out.text).toContain('正解音 关');
      expect(out.text).toContain('击打音 开');
    }
    expect(setup.outcome).toContain('可以选择音押试跑或目押试跑');
    expect(setup.outcome).not.toContain('暂不能');
    expect(result.outcome).toContain('A从+0.3帧改到+0.4帧');
    expect(result.text).toContain('AVG +3.3 ms');
    expect(result.text).toContain('σ 8.3 ms');
    expect(JSON.stringify({ r, a })).toBe(before);
  });

  test('missing cue metadata is disclosed, never fabricated or backfilled', async () => {
    const r = report();
    Object.freeze(r.settings);
    Object.freeze(r);
    const before = JSON.stringify(r);
    for (const html of [calibrationSetupHtml(r.settings, 40), calibrationResultHtml(r, advice())]) {
      const out = await expectCard(html);
      expect(out.text).toContain('即时按键音 未记录');
      expect(out.text).toContain('旧报告无此字段');
      expect(out.text).toContain('仅比较时按关兼容');
      expect(out.text).not.toMatch(/即时按键音 [开关]/);
    }
    expect(r.settings).not.toHaveProperty('buttonCue');
    expect(JSON.stringify(r)).toBe(before);
  });
});

// Catches presenting screening as an official standard, or omitting the MISS safeguard.
test('both views disclose the conservative screening limits and the sampled population', async () => {
  for (const html of [calibrationSetupHtml(settings(), 40), calibrationResultHtml(report(), advice())]) {
    const out = await expectCard(html);
    for (const phrase of ['wmai保守筛查阈值', '非机台标准', 'N>=30', '有效采样>=90%', 'σ<=30ms', '|AVG|<=30ms', '不能证明设备延迟', '不保证准确', 'TAP / HOLD 头 / STAR 头', '不使用Touch或Slide尾', 'MISS不采样']) {
      expect(out.text).toContain(phrase);
    }
  }
});

describe('result: report the run that actually happened', () => {
  test('uses raw keys, head coverage and the frozen start snapshot, not total or advice statistics', async () => {
    const r = report();
    Object.freeze(r.settings);
    Object.freeze(r.keys);
    Object.freeze(r);
    const out = await expectCard(calibrationResultHtml(r, advice({ sampleCount: 31, avgMs: 22, stdDevMs: 11 })));
    expect(out.text).toContain('本局用途：音押试跑（评估A）');
    expect(out.text).toContain('原始按键头 N=36');
    expect(out.text).toContain('AVG +3.3 ms');
    expect(out.text).toContain('σ 8.3 ms');
    expect(out.text).toContain('按键头总数 40');
    expect(out.text).toContain('有效采样覆盖率 90.0%');
    expect(out.text).toContain('开局设置快照');
    for (const phrase of ['A +0.3 帧', 'B -0.2 帧', '设备偏移 +12.5 ms', '流速 7.5', '正解音 关', '击打音 开']) expect(out.text).toContain(phrase);
    expect(out.text).not.toMatch(/N=99|AVG \+88|σ 77|N=31|AVG \+22/);
  });

  test.each([
    ['visual', '目押试跑（评估B）'],
    [undefined, '普通局（未指定，不可事后指定）'],
  ] as const)('protocol comes from the run snapshot: %s', async (goal, label) => {
    const r = report();
    r.settings.calibrationGoal = goal;
    const out = await inspect(calibrationResultHtml(r, advice({ status: 'blocked', goal: null, axis: null, reasons: ['unlabelled'], candidate: null })));
    expect(out.text).toContain(`本局用途：${label}`);
    expect(out.controls).toBe(0);
  });

  test.each([
    [undefined, '—'], [0, '—'], [35, '—'], [Number.POSITIVE_INFINITY, '—'], [40.5, '—'], [50, '72.0%'],
  ])('does not fabricate valid coverage for head total %s', async (heads, want) => {
    const r = report();
    r.keyNoteCount = heads;
    const out = await inspect(calibrationResultHtml(r, advice({ status: 'blocked', candidate: null })));
    expect(out.text).toContain(`有效采样覆盖率 ${want}`);
    expect(out.text).not.toMatch(/NaN|Infinity/);
  });

  test('unavailable or sub-resolution numbers never masquerade as measured zero or negative zero', async () => {
    const r = report();
    r.keys = { ...empty(), count: 0, avgMs: Number.NaN, stdDevMs: Number.POSITIVE_INFINITY };
    r.settings = { a: -0.001, b: -0, offsetMs: Number.NaN, speed: Number.POSITIVE_INFINITY, guide: true, hit: false };
    const out = await inspect(calibrationResultHtml(r, advice({ status: 'blocked', candidate: null })));
    expect(out.text).toContain('AVG — ms');
    expect(out.text).toContain('σ — ms');
    expect(out.text).toContain('A 0.0 帧');
    expect(out.text).toContain('B 0.0 帧');
    expect(out.text).toContain('设备偏移 — ms');
    expect(out.text).toContain('流速 —');
    expect(out.text).toContain('正解音 开');
    expect(out.text).toContain('击打音 关');
    expect(out.text).not.toMatch(/NaN|Infinity|-0\.0/);
    r.keys = { ...empty(), count: 1, avgMs: -0.001, stdDevMs: 0 };
    const single = await inspect(calibrationResultHtml(r, advice({ status: 'hold', candidate: null })));
    expect(single.text).toContain('AVG 0.0 ms');
    expect(single.text).toContain('σ — ms');
  });
});

// Each case catches a dropped/mislabelled refusal code. A stale target must never leak.
describe('advice states are text only', () => {
  const reasons = [
    ['unlabelled', '普通局未指定试跑用途'],
    ['incomplete', '未完成'],
    ['interrupted', '暂停或回退'],
    ['settings-changed', '中途变更'],
    ['guide-enabled', '正解音开启'],
    ['few-samples', '不足30'],
    ['low-coverage', '不足90%'],
    ['unstable', '总体σ>30ms'],
    ['large-bias', '|AVG|>30ms'],
    ['invalid-data', '缺失或不可信'],
    ['current-settings-changed', '当前设置与开局不同'],
  ] as const;
  test.each(reasons)('blocked %s explains why without offering a candidate', async (reason, phrase) => {
    const out = await expectCard(calibrationResultHtml(report(), advice({ status: 'blocked', reasons: [reason], current: 8.7, candidate: 8.8 })));
    expect(out.outcome).toContain(phrase);
    expect(out.outcome).not.toMatch(/8\.8|下次可手动|候选/);
    expect(out.candidates).toBe(0);
    if (reason === 'low-coverage') expect(out.outcome).toContain('MISS截尾');
    if (reason === 'large-bias') expect(out.outcome).toContain('设备与谱面');
    if (reason === 'current-settings-changed') expect(out.outcome).toContain('禁止将旧建议套用到新设置');
  });

  test('blocked renders every reason instead of stopping at the first', async () => {
    const out = await inspect(calibrationResultHtml(report(), advice({ status: 'blocked', reasons: ['incomplete', 'interrupted', 'settings-changed'] })));
    expect(out.outcome).toContain('未完成');
    expect(out.outcome).toContain('暂停或回退');
    expect(out.outcome).toContain('中途变更');
  });

  test('hold asks for no adjustment and hides the candidate', async () => {
    const out = await inspect(calibrationResultHtml(report(), advice({ status: 'hold', candidate: 8.8 })));
    expect(out.outcome).toContain('已接近零，先保持');
    expect(out.candidates).toBe(0);
    expect(out.outcome).not.toMatch(/8\.8|下次可手动/);
  });

  test('limit keeps the other axis out of compensation', async () => {
    const out = await inspect(calibrationResultHtml(report(), advice({ status: 'limit', axis: 'B', goal: 'visual', candidate: 8.8 })));
    expect(out.outcome).toContain('选定轴B已到边界');
    expect(out.candidates).toBe(0);
    expect(out.outcome).toContain('核查设备基准');
    expect(out.outcome).toContain('不要用另一轴补偿');
    expect(out.outcome).not.toMatch(/8\.8|下次可手动/);
  });

  test.each([
    ['rhythm', 'A', 0.3, 0.4, 1, 'A从+0.3帧改到+0.4帧'],
    ['visual', 'B', -0.2, -0.3, -1, 'B从-0.2帧改到-0.3帧'],
  ] as const)('step for %s uses display frames and only one selected axis', async (goal, axis, current, candidate, deltaSteps, phrase) => {
    const r = report();
    r.settings.calibrationGoal = goal;
    const out = await inspect(calibrationResultHtml(r, advice({ goal, axis, current, candidate, deltaSteps })));
    expect(out.candidates).toBe(1);
    expect(out.outcome).toContain(`下次可手动将${phrase}`);
    expect(out.outcome).toContain('仅一格±0.1帧 / ±1.67ms');
    expect(out.outcome).toContain('另一轴和设备偏移保持不变');
    expect(out.outcome).toContain('复测');
    expect(out.outcome).not.toMatch(/0\.5\s*ms|校准成功|已应用/);
    expect(out.controls).toBe(0);
  });
});
