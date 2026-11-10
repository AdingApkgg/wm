// Isolated real-browser checks: node --test apps/web/test/hud.browser.mjs
// Requires bun and Chromium; builds only hud.ts into a disposable temp directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function browserChecks() {
  const { Hud, JUDGE_COLOR } = await import('./hud.js');
  const results = [];
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const host = document.createElement('main');
  document.body.append(host);
  const hud = new Hud(host);
  // Same append order as Game.init; the renderer's black canvas must not hide the image.
  const canvas = document.createElement('canvas');
  hud.field.append(canvas);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const rings = () => [...host.querySelectorAll('.wmai-hit')];
  const activeRings = () => rings().filter((el) => el.classList.contains('play'));
  const activeJudges = () => [...host.querySelectorAll('.wmai-judge.play')];
  const run = async (name, fn) => {
    try { await fn(); results.push({ name, ok: true }); }
    catch (error) { results.push({ name, ok: false, error: error.message }); }
  };

  await run('success ring is immediate, event-timed, correctly positioned and colored', async () => {
    hud.flashJudgment('PERFECT FAST', 'perfect', 30, 40, { x: 110, y: 120 });
    const ring = activeRings()[0];
    check(ring, 'no transient success ring after flashJudgment');
    check(ring.style.left === '110px' && ring.style.top === '120px', 'ring must use physical hit point');
    const label = activeJudges()[0];
    check(label.textContent === 'PERFECT FAST' && label.style.left === '30px' && label.style.top === '40px', 'label must keep original position and FAST');
    const style = getComputedStyle(ring);
    const probe = document.createElement('i');
    probe.style.color = JUDGE_COLOR.perfect;
    host.append(probe);
    check(style.borderTopColor === getComputedStyle(probe).color, 'ring must use JUDGE_COLOR');
    probe.remove();
    const duration = parseFloat(style.animationDuration) * 1000;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      check(duration > 0 && duration <= 150, 'reduced ring must use a short fade');
    } else {
      check(duration >= 180 && duration <= 250, `ring duration ${duration}ms outside 180-250ms`);
    }
    check(ring.getAnimations().some((a) => a.currentTime < 100), 'animation must start at event time');
    // Real browser frames/time, deliberately independent of any game/song clock.
    await new Promise(requestAnimationFrame);
    await sleep(300);
    await new Promise(requestAnimationFrame);
    check(getComputedStyle(ring).opacity === '0', 'ring must fade out without a game clock');
  });

  await run('background stacking, circular clip and brightness contract', () => {
    const field = getComputedStyle(hud.field);
    const bg = host.querySelector('.wmai-bg');
    const bgStyle = getComputedStyle(bg);
    const canvasStyle = getComputedStyle(canvas);
    check(field.isolation === 'isolate' && field.backgroundColor === 'rgb(0, 0, 0)', 'field needs isolated black composition');
    check(bgStyle.zIndex === '0' && canvasStyle.zIndex === '1' && getComputedStyle(host.querySelector('.wmai-hud')).zIndex === '3', 'expected bg/canvas/hud z-index 0/1/3');
    check(canvasStyle.position === 'relative' && canvasStyle.mixBlendMode === 'screen' && canvasStyle.opacity === '1', 'opaque canvas must screen-blend, not be made translucent');
    check(/circle\(49\.5%/.test(bgStyle.clipPath) && bgStyle.filter === 'none', 'background must be circular without blur');
    check(bgStyle.opacity === '0.18', 'default brightness must be 18%');
    hud.setBackgroundBrightness(100);
    check(getComputedStyle(bg).opacity === '0.4', 'brightness upper clamp');
    hud.setBackgroundBrightness(-5);
    check(getComputedStyle(bg).opacity === '0', 'brightness lower clamp');
    hud.setBackgroundBrightness(23);
    check(getComputedStyle(bg).opacity === '0.23', 'brightness percentage');
    hud.setBackgroundBrightness(NaN);
    check(getComputedStyle(bg).opacity === '0.18', 'invalid brightness must use default');
    hud.setBackground(null);
    check(bg.style.backgroundImage === '' && field.backgroundColor === 'rgb(0, 0, 0)', 'missing background leaves black field');
  });

  await run('MISS never gets a success ring; legacy coordinates still work', () => {
    hud.clearFeedback();
    hud.flashJudgment('MISS', 'miss', 20, 25, { x: 100, y: 120 });
    check(activeRings().length === 0, 'MISS generated a success ring');
    check(activeJudges()[0]?.textContent === 'MISS', 'MISS label missing');
    hud.flashJudgment('GREAT LATE', 'great', 50, 60);
    check(activeRings()[0]?.style.left === '50px' && activeRings()[0]?.style.top === '60px', 'old call must use x/y for ring');
    check(activeJudges().some((el) => el.textContent === 'GREAT LATE'), 'LATE label missing');
  });

  await run('feedback toggle only disables rings; clear resets all transient feedback', () => {
    hud.clearFeedback();
    hud.flashJudgment('CRITICAL', 'critical', 40, 40);
    check(activeRings().length === 1, 'feedback should default to enabled');
    hud.setFeedback(false);
    check(activeRings().length === 0 && activeJudges().length === 1, 'disable must clear only rings');
    hud.flashJudgment('GOOD FAST', 'good', 40, 40);
    check(activeRings().length === 0 && activeJudges().length === 2, 'disabled feedback must retain labels');
    hud.clearFeedback();
    check(activeJudges().length === 0 && activeRings().length === 0, 'clear must stop all transient animations');
    check([...host.querySelectorAll('.wmai-judge')].every((el) => !el.textContent), 'clear must discard stale text');
    hud.setFeedback(true);
    hud.flashJudgment('CRITICAL', 'critical', 90, 80);
    check(activeRings().length === 1, 'feedback must re-enable');
  });

  await run('animation DOM pool is bounded under bursts and reuses nodes', () => {
    hud.clearFeedback();
    const original = rings();
    check(original.length > 0 && original.length <= 32, 'expected small preallocated ring pool');
    const count = host.querySelectorAll('*').length;
    for (let i = 0; i < 1000; i++) hud.flashJudgment('CRITICAL', 'critical', i % 200, i % 200);
    check(host.querySelectorAll('*').length === count, 'burst grew DOM');
    check(rings().every((el, i) => el === original[i]), 'burst replaced pooled nodes');
    check(activeRings().length <= original.length, 'active animations exceed pool');
    hud.clearFeedback();
  });

  await run('settings controls are >=44px and narrow card does not overflow', () => {
    check(innerWidth === 320, `expected a genuine 320px viewport, got ${innerWidth}`);
    const card = hud.showCard(`<h1>画面设置</h1><div class="wmai-settings">
      <label class="wmai-setting">背景亮度 <input type="range" min="0" max="40" value="18"></label>
      <label class="wmai-setting">反馈 <select><option>开启额外命中闪圈</option></select></label>
      <label class="wmai-setting">开关 <input type="checkbox" checked></label>
    </div>`);
    const controls = card.querySelectorAll('input,select');
    for (const el of controls) {
      const rect = el.getBoundingClientRect();
      check(rect.height >= 44 && rect.width >= 44, `${el.type} touch target ${rect.width}x${rect.height} is too small`);
      check(rect.left >= 0 && rect.right <= innerWidth, 'control overflows viewport');
    }
    check(document.documentElement.scrollWidth <= innerWidth, 'page has horizontal overflow');
    check(card.scrollWidth <= card.clientWidth, 'settings overflow card');
    hud.showCard(null);
  });

  await run('reduced motion uses only a short fade for both ring and text', () => {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    hud.clearFeedback();
    hud.flashJudgment('PERFECT LATE', 'perfect', 60, 70);
    for (const el of [activeRings()[0], activeJudges()[0]]) {
      check(el, 'missing reduced-motion feedback');
      const style = getComputedStyle(el);
      check(parseFloat(style.animationDuration) <= 0.15, 'reduced motion fade must be short');
      const frames = el.getAnimations()[0].effect.getKeyframes();
      check(frames.every((frame) => !frame.transform || frame.transform === 'none'), 'reduced motion must not animate transform');
    }
  });
  return results;
}

// Tiny CDP transport using Node's built-in WebSocket; no Playwright dependency.
function connect(url) {
  const socket = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const reply = pending.get(message.id);
    if (!reply) return;
    pending.delete(message.id);
    if (message.error) reply.reject(new Error(JSON.stringify(message.error)));
    else reply.resolve(message.result);
  });
  return {
    socket,
    async call(method, params = {}, sessionId) {
      if (socket.readyState === WebSocket.CONNECTING) await once(socket, 'open');
      return new Promise((resolve, reject) => {
        const commandId = ++id;
        pending.set(commandId, { resolve, reject });
        socket.send(JSON.stringify({ id: commandId, method, params, sessionId }));
      });
    },
  };
}

test('isolated HUD browser regression checks (normal + reduced motion, 320px viewport)', { timeout: 20000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wmai-hud-'));
  let browser;
  let cdp;
  try {
    const entry = fileURLToPath(new URL('../src/hud.ts', import.meta.url));
    const build = spawnSync('bun', ['build', entry, '--target=browser', `--outdir=${dir}`], { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    const fixture = join(dir, 'index.html');
    writeFileSync(fixture, '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body>');
    browser = spawn(process.env.CHROMIUM || 'chromium', [
      '--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files',
      '--no-proxy-server', '--remote-debugging-port=0', `--user-data-dir=${join(dir, 'profile')}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const endpoint = await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Chromium did not start: ${stderr}`)), 5000);
      browser.once('error', reject);
      browser.stderr.on('data', (chunk) => {
        stderr += chunk;
        const url = stderr.match(/DevTools listening on (ws:\/\/\S+)/)?.[1];
        if (url) { clearTimeout(timer); resolve(url); }
      });
    });
    cdp = connect(endpoint);
    for (const reduced of [false, true]) {
      const { targetId } = await cdp.call('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.call('Target.attachToTarget', { targetId, flatten: true });
      await cdp.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: true }, sessionId);
      await cdp.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] }, sessionId);
      await cdp.call('Page.navigate', { url: pathToFileURL(fixture).href }, sessionId);
      // Wait for the destination execution context before evaluating the async checks.
      for (let i = 0; i < 100; i++) {
        const ready = await cdp.call('Runtime.evaluate', { expression: `location.href === ${JSON.stringify(pathToFileURL(fixture).href)} && document.readyState === 'complete'`, returnByValue: true }, sessionId);
        if (ready.result.value) break;
        await delay(10);
      }
      const response = await cdp.call('Runtime.evaluate', {
        expression: `(${browserChecks.toString()})()`, awaitPromise: true, returnByValue: true,
      }, sessionId);
      assert.ok(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
      for (const result of response.result.value) {
        await t.test(`${reduced ? 'reduced' : 'normal'}: ${result.name}`, () => {
          assert.ok(result.ok, result.error);
        });
      }
      await cdp.call('Target.closeTarget', { targetId });
    }
  } finally {
    cdp?.socket.close();
    if (browser && browser.exitCode === null) {
      browser.kill();
      await once(browser, 'exit');
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
