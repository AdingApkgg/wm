import type { LatencyMetric, LatencySnapshot } from './input-latency';

/** Browser-provided values already normalized to ms; null means unreported. */
export interface AudioLatencyInfo {
  state: string;
  baseMs: number | null;
  outputMs: number | null;
}

const METRICS: readonly [LatencyMetric, string][] = [
  ['queueWait', '入队→帧采样'],
  ['eventToSoundReturn', '事件→音效调用返回'],
  ['dispatch', '消费调用耗时'],
  ['handler', '入口→入队'],
  ['frameDispatch', '帧采样→消费'],
  ['eventToConsume', '事件→消费'],
  ['dispatchToSound', '消费→音效调用'],
  ['soundCall', '音效调用耗时'],
  ['judgmentCallback', '消费→判定回调'],
];

function decimal(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  const rounded = ms.toFixed(1);
  return rounded === '-0.0' ? '0.0' : rounded;
}

function escapeText(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  };
  return value.replace(/[&<>"']/g, char => entities[char]);
}

/** Result-card inner HTML only. Collection, navigation and audio remain caller-owned. */
export function latencyHtml(snapshot: LatencySnapshot, enabled: boolean, audio: AudioLatencyInfo): string {
  const s = snapshot;
  const rows = METRICS.map(([key, label]) => {
    const metric = s.metrics[key];
    const cells = [metric.p50Ms, metric.p95Ms, metric.maxMs]
      .map(value => `<td>${decimal(metric.count > 0 ? value : null)}</td>`).join('');
    return `<tr><th scope="row">${label}</th><td>${metric.count}</td>${cells}</tr>`;
  }).join('');
  return `<h1 class="wmai-result-title">延迟诊断</h1>
    <h2 class="wmai-result-subtitle">采集下一局：${enabled ? '开' : '关'}</h2>
    <div class="wmai-result-details wmai-latency-details" tabindex="0" role="region" aria-label="延迟诊断报告">
      <p class="wmai-result-summary">窗口保留 ${s.retained} / ${s.capacity} 条消费记录</p>
      <p class="wmai-result-note wmai-result-warning">软件调度不等于实际出声。</p>
      ${s.retained === 0 ? '<p class="wmai-result-note">暂无消费样本；开启采集后游玩下一局可查看。</p>' : ''}
      <div class="wmai-latency-table-scroll" style="overflow-x:auto" tabindex="0" role="region" aria-label="延迟指标表格">
        <table class="wmai-result-table" aria-label="延迟指标">
          <colgroup><col style="width:40%"><col style="width:12%"><col><col><col></colgroup>
          <thead><tr><th scope="col">指标</th><th scope="col">N</th><th scope="col">P50 <br>(ms)</th><th scope="col">P95 <br>(ms)</th><th scope="col">MAX <br>(ms)</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <section class="wmai-result-summary" aria-label="本局累计">
        <p>本局累计消费 ${s.total} · 无效条目 ${s.invalid}</p>
        <p>本局累计孤立音效回调 ${s.unpairedSounds}</p>
      </section>
      <section class="wmai-result-summary" aria-label="窗口统计">
        <p>窗口：最近最多 ${s.capacity} 条消费条目</p>
        <p>窗口保留 ${s.retained} · 旧样本已覆盖 ${s.total - s.invalid - s.retained}</p>
        <p>窗口来源：键盘 ${s.sources.keyboard} · 指针 ${s.sources.pointer} · 串口 ${s.sources.serial}</p>
        <p>窗口输入：按钮 ${s.lanes.button} · 区域 ${s.lanes.area}</p>
        <p>同一次物理输入可派生多条消费记录，不代表按键次数。</p>
        <p>窗口无效事件时间戳 ${s.invalidEventTimestamps}</p>
      </section>
      <p class="wmai-result-warning">软件调度不等于实际出声；不含设备扫描、USB、系统输入及耳机出声。串口起点为 JS 收到边沿。</p>
      <p class="wmai-result-note">N 为各指标有效样本数；P50 / P95 为经验最近秩分位数，MAX 为最大值，— 表示无有效值。入队→帧采样为等帧等待。</p>
      <p class="wmai-result-note">每条消费只计首个同步音效调用；未触发回调不代表丢音。计时精度受浏览器限制。</p>
      <section class="wmai-result-settings" aria-label="窗口音效回调">
        <h3>窗口音效回调</h3>
        <p>已调度 ${s.outcomes.scheduled} · 无节点 ${s.outcomes.unavailable}</p>
        <p>上下文未运行 ${s.outcomes['not-running']} · 击打音关闭 ${s.outcomes.muted}</p>
      </section>
      <section class="wmai-result-settings" aria-label="浏览器音频报告">
        <h3>浏览器音频报告</h3>
        <p>状态 ${escapeText(audio.state)}</p>
        <p>baseLatency ${decimal(audio.baseMs)} ms</p>
        <p>outputLatency ${decimal(audio.outputMs)} ms</p>
      </section>
      <p class="wmai-result-warning">baseLatency / outputLatency 分开报告，不相加为实测结论；0 ms 是报告值，不是零物理延迟。</p>
      <p class="wmai-result-note">此诊断有少量开销；合成测试不是实机听感证据。</p>
      <details class="wmai-result-note">
        <summary>采样与关联细则</summary>
        <p>来源、按钮/区域、音效回调与指标均基于保留窗口；累计消费、无效条目、孤立音效为本局累计。旧样本已覆盖 = 累计消费 − 无效条目 − 窗口保留。</p>
        <p>已调度指返回音频节点且 context running；无节点为 unavailable，上下文未运行为 not-running，击打音关闭为 muted。未触发 onSound 的条目不代表音效失败。</p>
        <p>音效相关耗时仅采集成功调度且时间有效的关联回调；不假设 onJudgment 先于 onSound。帧推进孤立音效不计入关联样本。</p>
        <p>入口指 JS 处理函数入口，帧采样指 Game 帧推进的时钟采样；消费调用与音效调用耗时都只覆盖同步调用，事件时间戳无效时不计入事件起点的指标。</p>
        <p>采集下一局的开关不清空当前报告；此页只读取传入快照。</p>
      </details>
    </div>`;
}
