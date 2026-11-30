import { browserTests, check } from './support/browser-tests.ts';

const test = browserTests({
  path: '/play/builtin%3Ajudgetest', state: 'ready',
  setup: async p => {
    await p.evaluate(async () => {
      const { TouchPanelView } = await new Function('return import("/src/touch-panel.ts")')();
      // Function bodies are not transformed by Vite, so a bare alias needs the `/@id/` prefix.
      const geometry = await new Function('return import("/@id/@wmai/gameplay")')();
      const host = document.createElement('div');
      host.id = 'touch-panel-fixture';
      host.className = 'wmai-field'; // Must not inherit the field's canvas sizing/stacking rules.
      Object.assign(host.style, { position: 'fixed', inset: '0', width: '390px', height: '600px',
        zIndex: '10000', background: '#071421', margin: '0' });
      const canvas = document.createElement('canvas');
      Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', zIndex: '1' });
      host.append(canvas); document.body.append(host);
      const view = new TouchPanelView(host);
      const L = { cx: 195, cy: 290, radius: 166 };
      view.setLayout(L);
      const svg = host.querySelector('svg');
      const f = window.__touch = { view, host, canvas, svg, L, ...geometry };
      f.shape = area => svg.querySelector(`[data-area="${area}"]`);
      f.fill = area => +getComputedStyle(f.shape(area)).fillOpacity;
      f.stroke = area => +getComputedStyle(f.shape(area)).strokeOpacity;
      f.assert = (ok, message) => { if (!ok) throw new Error(message); };
      f.frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  },
});

test('native SVG: exactly 32 existing pad polygons + C circle; true centres, labels and transparent stacking', async p => {
  await p.evaluate(() => {
    const f = window.__touch, { svg, host, L } = f;
    const shapes = [...svg.querySelectorAll('[data-area]')];
    f.assert(svg instanceof SVGSVGElement && svg.classList.contains('wmai-touch-panel'), 'missing native panel SVG');
    f.assert(svg.getAttribute('aria-hidden') === 'true', 'decorative panel must be aria-hidden');
    const css = getComputedStyle(svg), rect = svg.getBoundingClientRect(), h = host.getBoundingClientRect();
    f.assert(css.position === 'absolute' && css.zIndex === '2' && css.pointerEvents === 'none', 'wrong stacking/input transparency');
    f.assert(rect.x === h.x && rect.y === h.y && rect.width === h.width && rect.height === h.height, 'SVG must cover host, not match canvas CSS');
    f.assert(shapes.length === 33 && new Set(shapes.map(s => s.dataset.area)).size === 33, 'expected 33 unique shape-only data-area values');
    for (const { area, poly } of f.pads(L)) {
      const shape = f.shape(area);
      f.assert(shape instanceof SVGPolygonElement && shape.points.numberOfItems * 2 === poly.length, `${area}: not a native polygon`);
      for (let n = 0; n < poly.length / 2; n++) {
        const pt = shape.points.getItem(n);
        f.assert(Math.abs(pt.x - poly[n * 2]) < 0.0001 && Math.abs(pt.y - poly[n * 2 + 1]) < 0.0001, `${area}: invented/rounded geometry`);
      }
      const centre = f.areaCenter(area, L);
      f.assert(shape.isPointInFill(new DOMPoint(centre.x, centre.y)), `${area}: real centre outside native geometry`);
    }
    const c = f.shape('C');
    f.assert(c instanceof SVGCircleElement && c.cx.baseVal.value === L.cx && c.cy.baseVal.value === L.cy
      && Math.abs(c.r.baseVal.value - L.radius * f.C_R) < 0.0001, 'C must use C_R and layout centre');
    const labels = [...svg.querySelectorAll('text')];
    f.assert(labels.length === 33, 'expected discreet labels for all 33 sensors');
    for (const label of labels) {
      const pos = f.areaCenter(label.textContent, L);
      f.assert(!label.hasAttribute('data-area') && Math.abs(label.x.baseVal.getItem(0).value - pos.x) < 0.0001
        && Math.abs(label.y.baseVal.getItem(0).value - pos.y) < 0.0001, 'label not at actual sensor centre');
    }
    f.assert(shapes.every(s => s.dataset.held === 'false') && f.fill('A1') === 0 && f.stroke('A1') > 0, 'outlines/feedback must default on, no fake held fill');
    // Native containment agrees with gameplay even in the real gaps (not a new partition).
    for (let y = 110; y <= 470; y += 13) for (let x = 15; x <= 375; x += 13) {
      const actual = shapes.filter(s => s.isPointInFill(new DOMPoint(x, y))).map(s => s.dataset.area);
      const expected = f.areaAt(x, y, L);
      f.assert(actual.length === Number(expected !== null) && (!expected || actual[0] === expected), 'native SVG filled a gap or changed pad geometry');
    }
  });
  const centre = await p.evaluate(() => {
    const f = window.__touch, r = f.canvas.getBoundingClientRect();
    const x = r.left + f.L.cx, y = r.top + f.L.cy;
    f.assert(document.elementFromPoint(x, y) === f.canvas, 'panel intercepted actual hit testing');
    f.canvas.addEventListener('pointerdown', e => { window.__touch.clicked = e.isTrusted; });
    return { x, y };
  });
  await p.mouse.click(centre.x, centre.y);
  check(await p.evaluate(() => window.__touch.clicked), 'trusted pointer did not click through SVG to canvas');
  await p.locator('#touch-panel-fixture').screenshot({ path: '/tmp/wmai-touch-view-outlines.png' });
  await p.evaluate(() => {
    for (const area of ['A1', 'B3', 'C']) window.__touch.view.setHeld(area, true);
  });
  await p.locator('#touch-panel-fixture').screenshot({ path: '/tmp/wmai-touch-view-held.png' });
});

test('synchronous held, C1/C2 normalization, same-task short tap, finite fade and reentry cancellation', async p => {
  await p.evaluate(async () => {
    const f = window.__touch, v = f.view;
    v.setHeld('C1', true);
    f.assert(f.shape('C').dataset.held === 'true' && f.fill('C') > 0.1, 'C1 held not synchronous');
    v.setHeld('C2', false);
    f.assert(f.shape('C').dataset.held === 'false' && f.fill('C') > 0.1, 'same-task C release is imperceptible');
    v.setHeld('A1', true);
    f.assert(f.shape('A1').dataset.held === 'true' && f.fill('A1') > 0.1, 'held was deferred');
    v.setHeld('A1', false);
    f.assert(f.shape('A1').dataset.held === 'false' && f.fill('A1') > 0.1, 'same-task short tap lost');
    f.assert(f.svg.getAnimations({ subtree: true }).every(a => a.effect.getTiming().iterations === 1), 'infinite feedback animation');
    await f.frame();
    f.assert(f.fill('A1') > 0.05, 'short tap did not survive a painted frame');
  });
  await p.waitForFunction(() => window.__touch.fill('A1') === 0 && window.__touch.fill('C') === 0);
  await p.evaluate(() => {
    const f = window.__touch, v = f.view;
    v.setHeld('B3', true); v.setHeld('B3', false); v.setHeld('B3', true);
    f.assert(f.svg.getAnimations({ subtree: true }).length === 0, 'reentry did not cancel old fade');
  });
  await p.waitForTimeout(400);
  await p.evaluate(() => {
    const f = window.__touch;
    f.assert(f.fill('B3') > 0.1 && f.shape('B3').dataset.held === 'true', 'old fade erased current hold');
    f.view.setHeld('B3', false);
  });
  await p.waitForFunction(() => window.__touch.fill('B3') === 0 && window.__touch.svg.getAnimations({ subtree: true }).length === 0);
});

test('independent toggles retain raw held; disable/clear immediately cancel residue without fake replay', async p => {
  await p.evaluate(() => {
    const f = window.__touch, v = f.view;
    v.setEnabled(false, true);
    f.assert(f.fill('A2') === 0 && f.stroke('A2') === 0, 'outline off not independent');
    v.setHeld('A2', true);
    f.assert(f.fill('A2') > 0.1 && f.stroke('A2') > 0, 'outline off disabled feedback');
    v.setEnabled(false, false);
    f.assert(f.shape('A2').dataset.held === 'true' && f.fill('A2') === 0 && f.stroke('A2') === 0, 'feedback off lost raw hold or left highlight');
    v.setEnabled(true, false);
    f.assert(f.fill('A2') === 0 && f.stroke('A2') > 0, 'feedback off also hid outlines');
    v.setEnabled(true, true);
    f.assert(f.fill('A2') > 0.1 && f.svg.getAnimations({ subtree: true }).length === 0, 'reenabling did not restore real hold, or faked pulse');
    v.setHeld('A2', false); v.setEnabled(true, false);
    f.assert(f.fill('A2') === 0 && f.svg.getAnimations({ subtree: true }).length === 0, 'disable left release residue');
    v.setHeld('D4', true); v.setHeld('D4', false); v.setEnabled(true, true);
    f.assert(f.fill('D4') === 0 && f.svg.getAnimations({ subtree: true }).length === 0, 'disabled tap replayed on enable');
    v.setHeld('E4', true); v.setHeld('C', true); v.setHeld('C', false);
    const count = f.svg.querySelectorAll('*').length, points = f.shape('E4').getAttribute('points');
    v.clear();
    f.assert(f.svg.querySelectorAll('*').length === count && f.shape('E4').getAttribute('points') === points, 'clear removed layout');
    f.assert([...f.svg.querySelectorAll('[data-area]')].every(s => s.dataset.held === 'false' && +getComputedStyle(s).fillOpacity === 0), 'clear left held or fade');
    f.assert(f.stroke('E4') > 0 && f.svg.getAnimations({ subtree: true }).length === 0, 'clear removed outlines or retained animations');
    v.setEnabled(false, true); v.setHeld('B2', true); v.clear();
    f.assert(f.stroke('B2') === 0 && f.fill('B2') === 0, 'clear changed outline preference');
    v.setEnabled(true, true);
    f.assert(f.fill('B2') === 0, 'clear retained raw held');
    v.setHeld('B2', false);
    f.assert(f.svg.getAnimations({ subtree: true }).length === 0, 'redundant release fabricated a pulse');
  });
});

test('pulse=false lifecycle resync shows sustained holds and silently releases without replay', async p => {
  await p.evaluate(() => {
    const f = window.__touch, v = f.view;
    v.setHeld('C2', true, false);
    f.assert(f.shape('C').dataset.held === 'true' && f.fill('C') > 0.1
      && f.svg.getAnimations({ subtree: true }).length === 0, 'resync did not show actual hold synchronously');
    v.setHeld('C1', false, false);
    f.assert(f.shape('C').dataset.held === 'false' && f.fill('C') === 0
      && f.svg.getAnimations({ subtree: true }).length === 0, 'silent resync fabricated release pulse');
    v.setHeld('A7', true); v.setHeld('A7', false);
    v.setHeld('A7', true, false);
    f.assert(f.fill('A7') > 0.1 && f.svg.getAnimations({ subtree: true }).length === 0, 'resync did not cancel stale pulse');
    v.setHeld('A7', false, false);
    f.assert(f.fill('A7') === 0 && f.svg.getAnimations({ subtree: true }).length === 0, 'resync left feedback residue');
    v.setHeld('A7', true); v.setHeld('A7', false); v.setHeld('A7', false, false);
    f.assert(f.fill('A7') === 0 && f.svg.getAnimations({ subtree: true }).length === 0, 'same-state silent resync retained old pulse');
  });
});

test('resize updates exact geometry without losing holds/fades or growing DOM under rapid input', async p => {
  await p.evaluate(() => {
    const f = window.__touch, v = f.view;
    const nodes = [...f.svg.querySelectorAll('*')];
    v.setHeld('D3', true); v.setHeld('E8', true); v.setHeld('E8', false);
    const L = { cx: 165, cy: 220, radius: 135 };
    Object.assign(f.host.style, { width: '330px', height: '480px' }); v.setLayout(L);
    f.assert(f.shape('D3').dataset.held === 'true' && f.fill('D3') > 0.1 && f.fill('E8') > 0, 'resize lost active feedback');
    for (let n = 0; n < 250; n++) {
      const area = `ABDE`[n % 4] + (n % 8 + 1);
      v.setHeld(area, true); v.setHeld(area, false);
      v.setLayout(n % 2 ? f.L : L);
    }
    v.setLayout(L);
    f.assert(nodes.length === f.svg.querySelectorAll('*').length && nodes.every(node => node.isConnected), 'input/resize grew or rebuilt DOM');
    f.assert(f.svg.getAnimations({ subtree: true }).length <= 33, 'unbounded release animations');
    for (const { area, poly } of f.pads(L)) {
      const points = f.shape(area).points;
      poly.forEach((coord, i) => f.assert(Math.abs((i % 2 ? points.getItem(i >> 1).y : points.getItem(i >> 1).x) - coord) < 0.0001, 'resize geometry stale'));
    }
    f.assert(f.shape('C').cx.baseVal.value === L.cx && Math.abs(f.shape('C').r.baseVal.value - L.radius * f.C_R) < 0.0001, 'circle resize stale');
    v.clear();
    f.assert(f.svg.getAnimations({ subtree: true }).length === 0 && f.svg.querySelectorAll('[data-area]').length === 33, 'clear leaked animations or geometry');
  });
});

test('reduced motion is a short opacity-only fade, no expansion; outline toggle preserves feedback', async p => {
  await p.emulateMedia({ reducedMotion: 'reduce' });
  await p.evaluate(() => {
    const f = window.__touch, v = f.view;
    v.setHeld('B5', true); v.setHeld('B5', false); v.setEnabled(false, true);
    f.assert(f.fill('B5') > 0.1, 'outline toggle erased independent release feedback');
    const animations = f.svg.getAnimations({ subtree: true });
    f.assert(animations.length > 0, 'reduced motion erased short-tap perception');
    for (const a of animations) {
      const timing = a.effect.getTiming();
      f.assert(timing.duration <= 400 && timing.iterations === 1, 'reduced motion fade unbounded');
      for (const k of a.effect.getKeyframes()) {
        f.assert(!('transform' in k) && !('scale' in k) && !('r' in k), 'reduced motion expands sensor');
      }
    }
    v.setEnabled(true, true);
  });
  await p.waitForFunction(() => window.__touch.fill('B5') === 0 && window.__touch.svg.getAnimations({ subtree: true }).length === 0);
  await p.evaluate(() => window.__touch.assert(window.__touch.stroke('B5') > 0, 'fade erased restored outline'));
});
