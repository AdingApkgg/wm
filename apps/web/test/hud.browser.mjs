import { test, expect, beforeEach, afterEach } from 'vitest';
import { Hud, JUDGE_COLOR } from '../src/hud.ts';

// hud-normal and hud-reduced each execute these seven tests in a real 320px Chromium viewport.
let host;
let hud;
let canvas;
let hudStyles;

const rings = () => [...host.querySelectorAll('.wmai-hit')];
const activeRings = () => rings().filter((el) => el.classList.contains('play'));
const activeJudges = () => [...host.querySelectorAll('.wmai-judge.play')];
const nextFrame = () => new Promise(requestAnimationFrame);
const num = (value) => Number.parseFloat(value);
// Reads the live veil numbers so assertions survive equivalent-but-reformatted computed filters.
const backgroundVeil = () => {
  const style = getComputedStyle(host.querySelector('.wmai-bg'));
  return {
    opacity: num(style.opacity),
    brightness: num(/brightness\(([\d.]+)\)/.exec(style.filter)?.[1] ?? 'NaN'),
    saturation: num(/saturate\(([\d.]+)\)/.exec(style.filter)?.[1] ?? 'NaN'),
  };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  host = document.createElement('main');
  document.body.append(host);
  const existingStyles = new Set(document.head.querySelectorAll('style'));
  hud = new Hud(host);
  // Hud owns no disposal API; keep test-only cleanup here, including its injected CSS.
  hudStyles = [...document.head.querySelectorAll('style')].filter((el) => !existingStyles.has(el));
  // Same append order as Game.init: an opaque black renderer must not hide the background.
  canvas = document.createElement('canvas');
  hud.field.append(canvas);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
});

afterEach(() => {
  hud.clearFeedback();
  for (const animation of host.getAnimations({ subtree: true })) animation.cancel();
  host.remove();
  for (const style of hudStyles) style.remove();
  host = hud = canvas = hudStyles = undefined;
});

// Catches rings driven by song time, misplaced physical hits, missing FAST text or wrong color.
test('success ring is immediate, event-timed, correctly positioned and colored', async () => {
  hud.flashJudgment('PERFECT FAST', 'perfect', 30, 40, { x: 110, y: 120 });
  const ring = activeRings()[0];
  expect(ring, 'no transient success ring after flashJudgment').toBeDefined();
  expect(ring.style.left, 'ring must use physical hit point').toBe('110px');
  expect(ring.style.top).toBe('120px');
  const label = activeJudges()[0];
  expect(label).toBeDefined();
  expect(label.textContent, 'label must retain FAST').toBe('PERFECT FAST');
  expect(label.style.left, 'label must keep original position').toBe('30px');
  expect(label.style.top).toBe('40px');

  const style = getComputedStyle(ring);
  const probe = document.createElement('i');
  probe.style.color = JUDGE_COLOR.perfect;
  host.append(probe);
  expect(style.borderTopColor, 'ring must use JUDGE_COLOR').toBe(getComputedStyle(probe).color);
  probe.remove();
  const duration = parseFloat(style.animationDuration) * 1000;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    expect(duration, 'reduced ring must use a short fade').toBeGreaterThan(0);
    expect(duration).toBeLessThanOrEqual(150);
  } else {
    expect(duration).toBeGreaterThanOrEqual(180);
    expect(duration).toBeLessThanOrEqual(250);
  }
  expect(ring.getAnimations().some((animation) => animation.currentTime < 100),
    'animation must start at event time').toBe(true);
  // Real browser frames/time, deliberately independent of any game/song clock.
  await nextFrame();
  await sleep(300);
  await nextFrame();
  expect(getComputedStyle(ring).opacity, 'ring must fade out without a game clock').toBe('0');
});

// Catches backgrounds hidden by the canvas, lost clipping, translucency or broken brightness clamps.
test('background stacking, circular clip and brightness contract', () => {
  const field = getComputedStyle(hud.field);
  const bg = host.querySelector('.wmai-bg');
  const bgStyle = getComputedStyle(bg);
  const canvasStyle = getComputedStyle(canvas);
  expect(field.isolation, 'field needs isolated black composition').toBe('isolate');
  expect(field.backgroundColor).toBe('rgb(0, 0, 0)');
  expect(bgStyle.zIndex).toBe('0');
  expect(canvasStyle.zIndex).toBe('1');
  expect(getComputedStyle(host.querySelector('.wmai-hud')).zIndex).toBe('3');
  expect(canvasStyle.position).toBe('relative');
  expect(canvasStyle.mixBlendMode, 'opaque canvas must screen-blend').toBe('screen');
  expect(canvasStyle.opacity, 'canvas must not be made translucent').toBe('1');
  expect(bgStyle.clipPath, 'background must be circular').toMatch(/circle\(49\.5%/);
  expect(bgStyle.filter, 'background must not be blurred').not.toMatch(/blur/);
  // Brightness is a dimming watermark, not a white haze: the cover is darkened before it is
  // composited under the screen-blended canvas, so bright covers cannot wash out the judge ring.
  expect(backgroundVeil(), 'default brightness must dim the cover').toEqual({ opacity: 0.1, brightness: 0.45, saturation: 0.9 });
  hud.setBackgroundBrightness(100);
  expect(backgroundVeil(), 'brightness upper clamp').toEqual({ opacity: 0.18, brightness: 0.45, saturation: 0.9 });
  hud.setBackgroundBrightness(-5);
  expect(backgroundVeil(), 'brightness lower clamp').toEqual({ opacity: 0, brightness: 0.2, saturation: 0.9 });
  // Above the default the cover must get denser, never brighter, or the haze returns at high settings.
  const raised = [18, 23, 30, 40].map((value) => {
    hud.setBackgroundBrightness(value);
    return backgroundVeil();
  });
  expect(raised.map(({ brightness }) => brightness), 'brightness pinned at the default').toEqual([0.45, 0.45, 0.45, 0.45]);
  expect(raised.map(({ opacity }) => opacity), 'veil density grows monotonically').toEqual(
    [...raised.map(({ opacity }) => opacity)].sort((a, b) => a - b));
  expect(raised[1].opacity).toBeCloseTo(0.11818, 4);
  hud.setBackgroundBrightness(NaN);
  expect(backgroundVeil(), 'invalid brightness must use default').toEqual({ opacity: 0.1, brightness: 0.45, saturation: 0.9 });
  hud.setBackground(null);
  expect(bg.style.backgroundImage, 'missing background leaves black field').toBe('');
  expect(getComputedStyle(hud.field).backgroundColor).toBe('rgb(0, 0, 0)');
});

// Catches success rings on MISS and regression of the legacy four-argument hit position.
test('MISS never gets a success ring; legacy coordinates still work', () => {
  hud.clearFeedback();
  hud.flashJudgment('MISS', 'miss', 20, 25, { x: 100, y: 120 });
  expect(activeRings(), 'MISS generated a success ring').toHaveLength(0);
  expect(activeJudges()[0]?.textContent, 'MISS label missing').toBe('MISS');
  hud.flashJudgment('GREAT LATE', 'great', 50, 60);
  expect(activeRings()[0]?.style.left, 'old call must use x/y for ring').toBe('50px');
  expect(activeRings()[0]?.style.top).toBe('60px');
  expect(activeJudges().some((el) => el.textContent === 'GREAT LATE'), 'LATE label missing').toBe(true);
});

// Catches feedback toggles suppressing labels and stale animations/text surviving clear.
test('feedback toggle only disables rings; clear resets all transient feedback', () => {
  hud.clearFeedback();
  hud.flashJudgment('CRITICAL', 'critical', 40, 40);
  expect(activeRings(), 'feedback should default to enabled').toHaveLength(1);
  hud.setFeedback(false);
  expect(activeRings(), 'disable must clear only rings').toHaveLength(0);
  expect(activeJudges()).toHaveLength(1);
  hud.flashJudgment('GOOD FAST', 'good', 40, 40);
  expect(activeRings()).toHaveLength(0);
  expect(activeJudges(), 'disabled feedback must retain labels').toHaveLength(2);
  hud.clearFeedback();
  expect(activeJudges(), 'clear must stop all transient animations').toHaveLength(0);
  expect(activeRings()).toHaveLength(0);
  expect([...host.querySelectorAll('.wmai-judge')].every((el) => !el.textContent),
    'clear must discard stale text').toBe(true);
  hud.setFeedback(true);
  hud.flashJudgment('CRITICAL', 'critical', 90, 80);
  expect(activeRings(), 'feedback must re-enable').toHaveLength(1);
});

// Catches per-hit DOM allocation or replacement of the preallocated feedback pool.
test('animation DOM pool is bounded under bursts and reuses nodes', () => {
  hud.clearFeedback();
  const original = rings();
  expect(original.length, 'expected small preallocated ring pool').toBeGreaterThan(0);
  expect(original.length).toBeLessThanOrEqual(32);
  const count = host.querySelectorAll('*').length;
  for (let i = 0; i < 1000; i++) hud.flashJudgment('CRITICAL', 'critical', i % 200, i % 200);
  expect(host.querySelectorAll('*').length, 'burst grew DOM').toBe(count);
  expect(rings()).toHaveLength(original.length);
  for (const [i, ring] of rings().entries()) {
    expect(ring, 'burst replaced pooled nodes').toBe(original[i]);
  }
  expect(activeRings().length, 'active animations exceed pool').toBeLessThanOrEqual(original.length);
  hud.clearFeedback();
});

// Catches sub-44px touch targets and horizontal overflow on a genuinely narrow viewport.
test('settings controls are >=44px and narrow card does not overflow', () => {
  expect(innerWidth, 'expected a genuine 320px viewport').toBe(320);
  const card = hud.showCard(`<h1>画面设置</h1><div class="wmai-settings">
    <label class="wmai-setting">背景亮度 <input type="range" min="0" max="40" value="18"></label>
    <label class="wmai-setting">反馈 <select><option>开启额外命中闪圈</option></select></label>
    <label class="wmai-setting">开关 <input type="checkbox" checked></label>
  </div>`);
  const controls = card.querySelectorAll('input,select');
  expect(controls).toHaveLength(3);
  for (const el of controls) {
    const rect = el.getBoundingClientRect();
    expect(rect.height, `${el.type} touch target height`).toBeGreaterThanOrEqual(44);
    expect(rect.width, `${el.type} touch target width`).toBeGreaterThanOrEqual(44);
    expect(rect.left, 'control overflows viewport').toBeGreaterThanOrEqual(0);
    expect(rect.right, 'control overflows viewport').toBeLessThanOrEqual(innerWidth);
  }
  expect(document.documentElement.scrollWidth, 'page has horizontal overflow').toBeLessThanOrEqual(innerWidth);
  expect(card.scrollWidth, 'settings overflow card').toBeLessThanOrEqual(card.clientWidth);
  hud.showCard(null);
});

// Catches reduced-motion transforms/long fades AND accidentally disabling normal-mode motion.
test('motion preference preserves normal animation or short transform-free fades for ring and text', () => {
  hud.clearFeedback();
  hud.flashJudgment('PERFECT LATE', 'perfect', 60, 70);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const [index, el] of [activeRings()[0], activeJudges()[0]].entries()) {
    expect(el, 'missing motion feedback').toBeDefined();
    const duration = parseFloat(getComputedStyle(el).animationDuration);
    const animations = el.getAnimations();
    expect(animations).toHaveLength(1);
    const frames = animations[0].effect.getKeyframes();
    expect(frames.length, 'feedback must have animation keyframes').toBeGreaterThanOrEqual(2);
    expect(frames.at(-1).opacity, 'feedback must end transparent').toBe('0');
    if (reduced) {
      expect(duration, 'reduced motion fade must run').toBeGreaterThan(0);
      expect(duration, 'reduced motion fade must be short').toBeLessThanOrEqual(0.15);
      expect(frames.every((frame) => !frame.transform || frame.transform === 'none'),
        'reduced motion must not animate transform').toBe(true);
    } else {
      if (index === 0) {
        expect(duration).toBeGreaterThanOrEqual(0.18);
        expect(duration).toBeLessThanOrEqual(0.25);
      } else {
        expect(duration, 'normal judgment pop must not become a short fade').toBe(0.5);
      }
      const transforms = frames.map((frame) => frame.transform).filter((value) => value && value !== 'none');
      expect(new Set(transforms).size, 'normal feedback must animate transform').toBeGreaterThan(1);
    }
  }
});
