import type { RunSettings, ResultTimingReport } from './result-timing';
import type { CalibrationAdvice, CalibrationBlock } from './calibration-advice';

const BLOCK_TEXT: Record<CalibrationBlock, string> = {
  unlabelled: '普通局未指定试跑用途，不可事后补标签；请开局前选择音押或目押试跑。',
  incomplete: '本局未完成，请完整连续试跑后再评估。',
  interrupted: '本局有暂停或回退，参考条件被打断，请连续试跑。',
  'settings-changed': '本局中途变更过设置，无法在固定条件下比较，请保持设置重测。',
  'guide-enabled': '正解音开启，会混入另一听觉基准；请手动关闭正解音再试跑。',
  'few-samples': '有效按键头采样不足30，请选择熟悉且有足够按键头的谱面重测。',
  'low-coverage': '按键头有效采样不足90%，为防止MISS截尾使均值失真，先提高完整命中覆盖率。',
  unstable: '总体σ>30ms，误差尚不稳定；先固定其他条件、熟悉谱面再复测。',
  'large-bias': '|AVG|>30ms，偏差过大；先检查设备与谱面、设备偏移基准，不直接调整A/B。',
  'invalid-data': '元数据缺失或不可信，不能据此提出调整；请在固定设置下重新试跑。',
  'current-settings-changed': '当前设置与开局不同，禁止将旧建议套用到新设置；请按当前设置重新试跑。',
};

function decimal(value: number | null | undefined, signed = false): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value).toFixed(1);
  return `${Number(magnitude) === 0 ? '' : value < 0 ? '-' : signed ? '+' : ''}${magnitude}`;
}

function validCount(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function count(value: number | undefined): string {
  return validCount(value) ? String(value) : '—';
}

function protocol(settings: RunSettings): string {
  switch (settings.calibrationGoal) {
    case 'rhythm': return '音押试跑（评估A）';
    case 'visual': return '目押试跑（评估B）';
    default: return '普通局（未指定，不可事后指定）';
  }
}

function snapshotHtml(settings: RunSettings, title: string): string {
  return `<section class="wmai-cal-guide-snapshot" aria-label="${title}">
    <h3>${title}</h3>
    <p>A ${decimal(settings.a, true)} 帧 · B ${decimal(settings.b, true)} 帧</p>
    <p>设备偏移 ${decimal(settings.offsetMs, true)} ms · 流速 ${decimal(settings.speed)}</p>
    <p>正解音 ${settings.guide ? '开' : '关'} · 击打音 ${settings.hit ? '开' : '关'}</p>
    <p>即时按键音 ${settings.buttonCue === undefined ? '未记录（旧报告无此字段；仅比较时按关兼容）' : settings.buttonCue ? '开' : '关'}</p>
  </section>`;
}

function safetyHtml(): string {
  return `<section class="wmai-cal-guide-safety" aria-label="建议的限制">
    <h3>只作保守参考</h3>
    <p>wmai保守筛查阈值，非机台标准：N&gt;=30、有效采样&gt;=90%、σ&lt;=30ms、|AVG|&lt;=30ms。</p>
    <p>仅统计按键头 TAP / HOLD 头 / STAR 头，不使用Touch或Slide尾。MISS不采样，覆盖率门槛用于防止MISS截尾；CP计入。</p>
    <p>这些条件不能证明设备延迟，也不保证准确。设备偏移测量含个人按法，不是硬件延迟真值。</p>
    <p>仅手动一格后复测；一格为±0.1显示帧，约±1.667ms，不是0.5ms。不会自动修改A/B、设备偏移、声音或流速。</p>
    <p>wmai额外设计的文字向导，并非Majplay自带自动调参。</p>
  </section>`;
}

function axesHtml(): string {
  return `<section class="wmai-cal-guide-axes" aria-label="两个不同参考轴">
    <section class="wmai-cal-guide-axis">
      <h3>A 音押</h3>
      <p>音押试跑跟音乐，不拿视觉或正解音作主基准，评估A；固定B与设备偏移。</p>
    </section>
    <section class="wmai-cal-guide-axis">
      <h3>B 目押</h3>
      <p>目押试跑跟画面触线，保持A与设备偏移不变，评估B。</p>
    </section>
  </section>`;
}

function cardHtml(subtitle: string, label: string, body: string): string {
  return `<h1 class="wmai-result-title">校准向导</h1>
    <h2 class="wmai-result-subtitle">${subtitle}</h2>
    <div class="wmai-result-details wmai-cal-guide-body" tabindex="0" role="region" aria-label="${label}">
      ${body}
    </div>`;
}

/** Full card innerHTML. The caller owns trial eligibility, navigation and every action. */
export function calibrationSetupHtml(settings: RunSettings, keyNoteCount: number): string {
  const blockers: string[] = [];
  if (settings.guide) blockers.push('正解音开启，请手动关闭后再开始。');
  if (!validCount(keyNoteCount)) blockers.push('按键头总数缺失或不可信，请重新选择谱面。');
  else if (keyNoteCount < 30) blockers.push('按键头不足30，请选择至少有30个按键头的谱面。');
  const eligibility = blockers.length
    ? `<h3>暂不能启动试跑</h3><ul>${blockers.map((reason) => `<li>${reason}</li>`).join('')}</ul>`
    : '<h3>可以选择音押试跑或目押试跑</h3><p>先选用途，再开始新局；这不是对测量准确性的保证。</p>';

  return cardHtml('先分清 A 音押 / B 目押', '校准准备与试跑协议', `
    ${axesHtml()}
    <section class="wmai-cal-guide-outcome${blockers.length ? ' wmai-cal-guide-warning' : ''}" aria-label="试跑准备状态">
      ${eligibility}
      <p>当前谱面按键头总数 ${count(keyNoteCount)}；正解音 ${settings.guide ? '开' : '关'}。不会自动关闭正解音。</p>
    </section>
    <section class="wmai-cal-guide-protocol" aria-label="试跑顺序">
      <h3>先固定基准，再分两次试跑</h3>
      <ol>
        <li>固定设备与输出（显示、音频输出及连接方式），先用现有节拍器核对设备偏移。该测量包含个人按法，不是硬件延迟真值。</li>
        <li>选择熟悉、有至少30个按键头的谱面，手动关闭正解音，保持其他设置。击打音可以保留，固定其他条件即可。</li>
        <li>开局前选择音押试跑，跟音乐评估A；只手动调整一格，再以同样条件复测。</li>
        <li>开局前选择目押试跑，跟画面触线评估B；保持A与设备偏移不变，只手动调整B一格后复测。</li>
      </ol>
      <p>普通局不可事后补标签；每次试跑都在开局前选择用途。不要同时调整两个轴，也不要用另一轴补偿。</p>
    </section>
    ${snapshotHtml(settings, '当前设置（开始前核对）')}
    ${safetyHtml()}`);
}

function outcomeHtml(advice: CalibrationAdvice): string {
  const axis = advice.axis === 'A' || advice.axis === 'B' ? advice.axis : '（未指定）';
  let body: string;
  switch (advice.status) {
    case 'blocked':
      body = `<h3>本局不提供调整建议</h3><ul>${(advice.reasons.length ? advice.reasons : ['invalid-data'] as const)
        .map((reason) => `<li>${BLOCK_TEXT[reason] ?? BLOCK_TEXT['invalid-data']}</li>`).join('')}</ul>`;
      break;
    case 'hold':
      body = '<h3>已接近零，先保持</h3><p>保持选定轴、另一轴和设备偏移不变，以相同条件复测；这不代表校准已经完成。</p>';
      break;
    case 'limit':
      body = `<h3>选定轴${axis}已到边界</h3><p>先核查设备基准与谱面，不要用另一轴补偿；保持设置并重新确认试跑条件。</p>`;
      break;
    case 'step':
      body = `<h3>下次只试一格</h3>
        <p class="wmai-cal-guide-candidate">下次可手动将${axis}从${decimal(advice.current, true)}帧改到${decimal(advice.candidate, true)}帧，仅一格±0.1帧 / ±1.67ms，另一轴和设备偏移保持不变。</p>
        <p>保持声音、流速等其他条件，再进行同用途试跑复测；建议不自动应用，仍需多次复测确认。</p>`;
      break;
  }
  return `<section class="wmai-cal-guide-outcome${advice.status === 'blocked' || advice.status === 'limit' ? ' wmai-cal-guide-warning' : ''}" aria-label="本局文字建议">${body}</section>`;
}

/** Pure presentation: raw statistics/snapshot come from report; policy comes from advice. */
export function calibrationResultHtml(report: ResultTimingReport, advice: CalibrationAdvice): string {
  const { keys, keyNoteCount } = report;
  const validSamples = validCount(keys.count);
  const avg = validSamples && keys.count > 0 ? decimal(keys.avgMs, true) : '—';
  const sigma = validSamples && keys.count >= 2 && keys.stdDevMs !== null && keys.stdDevMs >= 0
    ? decimal(keys.stdDevMs) : '—';
  const coverage = validSamples && validCount(keyNoteCount) && keyNoteCount > 0 && keys.count <= keyNoteCount
    ? `${decimal(keys.count / keyNoteCount * 100)}%` : '—';

  return cardHtml('本局记录与下一次手动复测', '校准试跑报告与限制', `
    <section class="wmai-cal-guide-protocol" aria-label="本局试跑协议">
      <h3>本局用途：${protocol(report.settings)}</h3>
      <p>用途以开局快照为准，不可事后指定。音押跟音乐评估A；目押跟画面触线评估B，保持A与设备偏移不变。</p>
    </section>
    <section class="wmai-cal-guide-stats" aria-label="原始按键头统计">
      <h3>原始按键头 N=${count(keys.count)}</h3>
      <p>AVG ${avg} ms · σ ${sigma} ms</p>
      <p>按键头总数 ${count(keyNoteCount)} · 有效采样覆盖率 ${coverage}</p>
      <p>误差负值为FAST、正值为LATE；σ为总体标准差，N&lt;2时不显示σ。总数包含MISS，缺失或不可信的覆盖率显示—。</p>
    </section>
    ${outcomeHtml(advice)}
    ${snapshotHtml(report.settings, '开局设置快照')}
    ${safetyHtml()}`);
}
