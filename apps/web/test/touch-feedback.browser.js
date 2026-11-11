import { browserTests, check } from './support/browser-tests.ts';

const test = browserTests({ path: '/play/builtin%3Ademo', state: 'ready' });

const prepare = async (p, chart = ',,,,,,,,,E') => {
  await p.evaluate(async chart => {
    const { parseMaidata } = await new Function('return import("/@fs/home/i/wmai/packages/gameplay/src/chart.ts")')();
    const geometry = await new Function('return import("/@fs/home/i/wmai/packages/gameplay/src/areas.ts")')();
    const g = window.wmai;
    const f = window.__touch = { raw: 0, geometry };
    f.assert = (ok, message) => { if (!ok) throw new Error(message); };
    f.shape = area => document.querySelector(`.wmai-touch-panel [data-area="${area}"]`);
    f.read = area => {
      const s = f.shape(area), css = getComputedStyle(s);
      return { held: s.dataset.held === 'true', fill: Number(css.fillOpacity), stroke: Number(css.strokeOpacity),
        animations: s.getAnimations().length };
    };
    f.pointer = (type, area, pointerId = 71, stamp) => {
      const r = g.canvas.getBoundingClientRect(), pos = geometry.areaCenter(area, g.layout());
      const event = new PointerEvent(type, { pointerId, pointerType: 'touch', bubbles: true, cancelable: true,
        clientX: r.left + pos.x, clientY: r.top + pos.y });
      if (stamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: stamp });
      g.canvas.dispatchEvent(event);
      return event.timeStamp;
    };
    f.key = (type, code = 'KeyW', stamp) => {
      const event = new KeyboardEvent(type, { code, bubbles: true });
      if (stamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: stamp });
      window.dispatchEvent(event);
      return event.timeStamp;
    };
    f.clean = () => [...document.querySelectorAll('.wmai-touch-panel [data-area]')].every(s =>
      s.dataset.held === 'false' && Number(getComputedStyle(s).fillOpacity) === 0 && s.getAnimations().length === 0);
    g.set = parseMaidata(`&title=Touch feedback integration fixture\n&wholebpm=120\n&inote_5=(120){4}${chart}`);
    g.diffIdx = 0; g.notes = g.diff.notes;
    // Explicitly controlled transport only: real Input queues, Session and Game.frame remain intact.
    g.audio.stop(); g.audio.play = async () => {};
    Object.defineProperty(g.audio, 'currentTime', { configurable: true, get: () => f.raw });
    g.start();
    // Suppress autonomous transport between test tasks; transactions restore playing before input.
    g.state = 'paused';
  }, chart);
};

for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 360 }, { width: 1280, height: 800 }]) {
  test(`scene settings remain bounded and every control reachable at ${viewport.width}x${viewport.height}`, async p => {
    await p.locator('[data-act="scene"]').tap();
    for (const name of ['触摸分区', '触摸反馈', '击中闪圈']) {
      check(await p.getByRole('checkbox', { name, exact: true }).isChecked(), `${name} must default checked`);
    }
    const bounds = await p.locator('.wmai-card').evaluate(card => {
      const r = card.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight };
    });
    check(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= bounds.width && bounds.bottom <= bounds.height,
      `scene card escapes viewport: ${JSON.stringify(bounds)}`);
    check((await p.locator('.wmai-card').innerText()).includes('音效需另行开启'), 'scene explanation was removed');
    const controls = p.locator('.wmai-card input, .wmai-card select, .wmai-card button');
    check(await controls.count() === 6, 'expected brightness, line, three checkboxes, and Done');
    for (const control of await controls.all()) {
      await control.scrollIntoViewIfNeeded();
      const target = await control.evaluate(el => {
        const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { label: el.getAttribute('aria-label') || el.textContent, width: r.width, height: r.height,
          reachable: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && (hit === el || el.contains(hit)) };
      });
      check(target.width >= 44 && target.height >= 44 && target.reachable,
        `scene control must be reachable and >=44px: ${JSON.stringify(target)}`);
    }
    await p.locator('[data-act="sceneclose"]').tap();
    check(await p.evaluate(() => !window.wmai.sceneOpen && window.wmai.state === 'ready'), 'Done inaccessible');
  }, { viewport });
}

// Real Game/Input/Session; only the chart is a fixture. These are synchronous
// integration semantics, NOT a latency benchmark or hardware measurement.
test('ready DOM contains all 33 idle touch sensor shapes', async p => {
  const panel = p.locator('svg.wmai-touch-panel');
  check(await panel.count() === 1, 'missing ready SVG .wmai-touch-panel');
  const shapes = await panel.locator('[data-area]').evaluateAll(nodes => nodes.map(node => ({
    area: node.getAttribute('data-area'), held: node.getAttribute('data-held'), tag: node.localName,
  })));
  const expected = ['C', ...['A', 'B', 'D', 'E'].flatMap(ring =>
    Array.from({ length: 8 }, (_, i) => `${ring}${i + 1}`))].sort();
  check(JSON.stringify(shapes.map(s => s.area).sort()) === JSON.stringify(expected),
    'touch panel must contain exactly A1–A8, B1–B8, C, D1–D8, E1–E8');
  check(shapes.every(s => ['path', 'polygon', 'circle'].includes(s.tag) && s.held === 'false'),
    'ready touch regions must be idle SVG shapes with data-held="false"');
});

test('empty-chart center pointer down marks C held before the next RAF or judgment', async p => {
  const immediate = await p.evaluate(async () => {
    const { parseMaidata } = await new Function('return import("/@fs/home/i/wmai/packages/gameplay/src/chart.ts")')();
    const g = window.wmai;
    g.set = parseMaidata('&title=Touch feedback empty fixture\n&wholebpm=120\n&inote_5=(120){4}E');
    g.diffIdx = 0; g.notes = g.diff.notes;
    g.start();
    // No await from start through the held snapshot: RAF cannot interleave.
    const frame = g.lastFrame, counts = JSON.stringify(g.judge.counts);
    const r = g.canvas.getBoundingClientRect(), L = g.layout();
    const pointer = type => g.canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 73, pointerType: 'touch', bubbles: true, cancelable: true,
      clientX: r.left + L.cx, clientY: r.top + L.cy,
    }));
    try {
      pointer('pointerdown');
      return {
        state: g.state, notes: g.notes.length,
        inputHeld: g.input.isAreaHeld('C'),
        queued: g.input.areaQueue.some(press => press.value === 'C'),
        held: document.querySelector('.wmai-touch-panel [data-area="C"]')?.getAttribute('data-held'),
        beforeRAF: g.lastFrame === frame,
        unchangedJudgment: JSON.stringify(g.judge.counts) === counts,
      };
    } finally { pointer('pointerup'); }
  });
  check(immediate.state === 'playing' && immediate.notes === 0, 'fixture must use real playing Game with an empty chart');
  check(immediate.inputHeld && immediate.queued, 'center pointer did not reach real Input C or preserve its queue');
  check(immediate.beforeRAF && immediate.unchangedJudgment, 'input was not observed before RAF/judgment');
  check(immediate.held === 'true', 'C shape must become data-held="true" synchronously on empty press, before RAF');
});

test('empty pointer moves, overlapping sources, C aliases and failing callbacks preserve real queues', async p => {
  await prepare(p);
  await p.evaluate(() => {
    const g = window.wmai, f = window.__touch, i = g.input;
    g.state = 'playing';
    try {
      const before = JSON.stringify(g.judge.counts), frame = g.lastFrame;
      f.pointer('pointerdown', 'C');
      f.assert(f.read('C').held && f.read('C').fill > 0, 'empty C press must paint immediately');
      for (const [old, next] of [['C', 'B2'], ['B2', 'E3'], ['E3', 'D4']]) {
        f.pointer('pointermove', next);
        f.assert(!f.read(old).held && f.read(old).fill > 0 && f.read(old).animations === 1,
          `${old} must fade after pointer crosses to ${next}`);
        f.assert(f.read(next).held && f.read(next).fill > 0, `${next} not immediately painted`);
      }
      f.pointer('pointermove', 'D4'); // Same region is not a new queued press.
      f.pointer('pointercancel', 'D4');
      f.assert(i.areaQueue.map(p => p.value).join() === 'C,B2,E3,D4' && i.buttonQueue.length === 0,
        'moves changed queue ordering or invented button presses');
      f.key('keydown'); f.key('keydown');
      f.pointer('pointerdown', 'A1', 81); f.pointer('pointerdown', 'B1', 82);
      i.panelDown('A1', 0);
      f.key('keyup');
      f.assert(f.read('A1').held && f.read('B1').held, 'keyboard release erased independent pointers/panel');
      f.pointer('pointerup', 'A1', 81);
      f.assert(f.read('A1').held, 'pointer release erased panel hold');
      i.panelClear();
      f.assert(!f.read('A1').held && f.read('B1').held, 'panel clear released wrong source');
      f.pointer('pointerleave', 'B1', 82);
      i.panelDown('C1', 0); i.panelDown('C2', 17);
      i.panelUp('C1');
      f.assert(f.read('C').held && f.read('C').fill > 0, 'C alias refcount released early');
      f.pointer('pointerdown', 'C', 83); i.panelUp('C2');
      f.assert(f.read('C').held, 'panel alias release erased pointer C');
      f.pointer('pointerup', 'C', 83);
      f.assert(!f.read('C').held && f.read('C').fill > 0, 'rapid C release must remain briefly visible');
      const notify = i.onAreaChange, queued = i.areaQueue.length;
      i.onAreaChange = (...args) => { notify(...args); throw new Error('intentional feedback callback failure'); };
      try {
        f.key('keydown', 'KeyE', 19); f.key('keyup', 'KeyE');
        f.pointer('pointerdown', 'E8', 84, 23); f.pointer('pointerup', 'E8', 84);
        i.panelDown('D8', 0); i.panelUp('D8');
      } finally { i.onAreaChange = notify; }
      f.assert(i.areaQueue.slice(queued).map(p => `${p.value}:${p.at}`).join() === 'A2:19,B2:19,E8:23,D8:0',
        'callback failure lost queue entries or replaced raw timestamps');
      f.assert(i.areaQueue.filter(p => p.value === 'C').length === 3 && i.buttonQueue.length === 4,
        'source overlap/alias refs/repeats changed original queue multiplicity');
      f.assert(g.lastFrame === frame && JSON.stringify(g.judge.counts) === before,
        'feedback consumed input or synchronously judged an empty chart');
    } finally { g.state = 'paused'; }
  });
});

test('all 33 real pointer and panel centers immediately paint the same addressed region', async p => {
  await prepare(p);
  await p.evaluate(() => {
    const g = window.wmai, f = window.__touch;
    const areas = ['C', ...f.geometry.pads(g.layout()).map(p => p.area)];
    g.state = 'playing';
    try {
      for (const area of areas) {
        f.pointer('pointerdown', area);
        f.assert(g.input.isAreaHeld(area) && f.read(area).held && f.read(area).fill > 0, `${area} pointer missed actual sensor`);
        f.pointer('pointerup', area);
        f.assert(!f.read(area).held && f.read(area).animations === 1, `${area} pointer did not release`);
      }
      for (const area of areas) {
        g.input.panelDown(area, 0);
        f.assert(g.input.isAreaHeld(area) && f.read(area).held && f.read(area).fill > 0, `${area} serial input missed sensor`);
        g.input.panelUp(area);
      }
      f.assert(g.input.areaQueue.map(p => p.value).join() === [...areas, ...areas].join(), '33-region display changed original area queue');
      f.assert(g.input.buttonQueue.length === 24 && g.judge.bestCombo === 0, 'display changed native outer-ring/panel button mapping or judged early');
    } finally { g.state = 'paused'; }
  });
});

test('trusted browser multitouch and keyboard drive the same immediate held view', async p => {
  await prepare(p);
  const positions = await p.evaluate(() => {
    const g = window.wmai, f = window.__touch;
    g.state = 'playing';
    window.__trustedTouch = [];
    g.canvas.addEventListener('pointerdown', e => {
      window.__trustedTouch.push({ trusted: e.isTrusted, type: e.pointerType,
        held: ['C', 'B3'].filter(a => f.read(a).held && f.read(a).fill > 0) });
    });
    const r = g.canvas.getBoundingClientRect();
    return ['C', 'B3'].map((area, id) => {
      const pos = f.geometry.areaCenter(area, g.layout());
      return { x: r.left + pos.x, y: r.top + pos.y, id: id + 1 };
    });
  });
  const cdp = await p.context().newCDPSession(p);
  let active = false;
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: positions });
    active = true;
    check(await p.evaluate(() => window.__trustedTouch.length === 2 && window.__trustedTouch.every(x => x.trusted && x.type === 'touch')
      && window.__trustedTouch.at(-1).held.join() === 'C,B3'), 'native multitouch did not paint both pads in its input task');
    // CDP names the changed/released contact here, not the remaining finger.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [positions[0]] });
    check(await p.evaluate(() => !window.__touch.read('C').held && window.__touch.read('B3').held), 'one native finger released the other');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    active = false;
    await p.keyboard.down('w');
    check(await p.evaluate(() => ['A1', 'B1'].every(a => window.__touch.read(a).held && window.__touch.read(a).fill > 0)),
      'trusted keyboard did not paint its two sensor regions');
    await p.keyboard.up('w');
  } finally {
    if (active) await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await cdp.detach();
    await p.evaluate(() => { window.wmai.state = 'paused'; });
  }
});

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`rapid down/up stays visible then fully fades (${reducedMotion})`, async p => {
    await p.emulateMedia({ reducedMotion });
    await prepare(p);
    const visual = await p.evaluate(() => {
      const g = window.wmai, f = window.__touch;
      g.state = 'playing';
      f.pointer('pointerdown', 'C'); f.pointer('pointerup', 'C');
      g.state = 'paused';
      return f.read('C');
    });
    check(!visual.held && visual.fill > 0 && visual.animations === 1, 'same-task tap vanished on release');
    await p.waitForFunction(() => window.__touch.read('C').animations === 0 && window.__touch.read('C').fill === 0);
    check(await p.evaluate(() => window.__touch.clean()), 'release left held/fill/animation residue');
  });
}

test('scene defaults/persistence and independent grid/feedback switches never enable sounds', async p => {
  const before = await p.evaluate(() => ({ sounds: window.wmai.timingSounds, cue: window.wmai.buttonCueEnabled }));
  await p.locator('[data-act="scene"]').tap();
  await p.getByRole('checkbox', { name: '触摸分区', exact: true }).uncheck();
  await p.getByRole('checkbox', { name: '触摸反馈', exact: true }).uncheck();
  check(await p.getByRole('checkbox', { name: '击中闪圈', exact: true }).isChecked(), 'touch settings changed legacy hit flash');
  await p.reload();
  await p.waitForFunction(() => window.wmai?.state === 'ready');
  check(await p.evaluate(() => !window.wmai.sceneSettings.sensors && !window.wmai.sceneSettings.touchFeedback
    && window.wmai.sceneSettings.feedback), 'touch preferences did not persist independently');
  check(JSON.stringify(await p.evaluate(() => ({ sounds: window.wmai.timingSounds, cue: window.wmai.buttonCueEnabled }))) === JSON.stringify(before),
    'touch preferences changed sound settings');
  await prepare(p);
  const result = await p.evaluate(() => {
    const g = window.wmai, f = window.__touch, calls = [];
    const create = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function (...args) { calls.push('source'); return create.apply(this, args); };
    const sounds = JSON.stringify({ sounds: g.timingSounds, cue: g.buttonCueEnabled, feedback: g.sceneSettings.feedback });
    g.state = 'playing';
    try {
      f.pointer('pointerdown', 'C');
      f.assert(f.read('C').held && f.read('C').fill === 0 && f.read('C').stroke === 0, 'off switches must retain raw hold but not paint');
      g.setSceneSettings({ ...g.sceneSettings, sensors: true });
      f.assert(f.read('C').fill === 0 && f.read('C').stroke > 0, 'grid enabled input feedback');
      g.setSceneSettings({ ...g.sceneSettings, sensors: false, touchFeedback: true });
      f.assert(f.read('C').held && f.read('C').fill > 0, 'feedback-only mode failed to paint current hold');
      f.pointer('pointerup', 'C');
      f.assert(f.read('C').animations === 1, 'release did not start fade');
      g.setSceneSettings({ ...g.sceneSettings, touchFeedback: false });
      f.assert(f.clean(), 'turning feedback off failed to cancel residue');
      g.setSceneSettings({ ...g.sceneSettings, sensors: true, touchFeedback: true });
      f.assert(f.clean(), 're-enabling feedback replayed a released press');
      f.key('keydown'); f.key('keyup');
      g.input.panelDown('A2', 0); g.input.panelUp('A2');
      f.assert(sounds === JSON.stringify({ sounds: g.timingSounds, cue: g.buttonCueEnabled, feedback: g.sceneSettings.feedback }),
        'visual switches changed guide/hit/cue/legacy flash flags');
      return { sources: calls.length, areas: g.input.areaQueue.map(p => p.value), cue: g.buttonCueReport.total };
    } finally { AudioContext.prototype.createBufferSource = create; g.state = 'paused'; }
  });
  check(result.sources === 0 && result.cue === 0, 'input-only feedback created audio nodes');
  check(result.areas.join() === 'C,A1,B1,A2', 'view switches flushed/duplicated original input');
});

test('all four visual combinations preserve raw queues, frame dispatch, hold/slide score and timing', async p => {
  await prepare(p, '1h[1:1]/2-4[4:1],,,,,,,,,3,4b,E');
  const runs = await p.evaluate(() => {
    const g = window.wmai, f = window.__touch, results = [];
    const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
    let clock = 10000, sources = 0;
    const create = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function (...args) { sources++; return create.apply(this, args); };
    Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
    try {
      for (const [sensors, touchFeedback] of [[false, false], [true, false], [false, true], [true, true]]) {
        g.setSceneSettings({ ...g.sceneSettings, sensors, touchFeedback });
        g.setJudgeAB(0.3, -0.2); g.offset = 0.021;
        clock = 10000; sources = 0;
        g.start(); g.state = 'paused';
        const judge = g.judge, events = [], advances = [], judgments = [], queues = [];
        const soundFlags = JSON.stringify({ sounds: g.timingSounds, cue: g.buttonCueEnabled, flash: g.sceneSettings.feedback });
        for (const method of ['pressButton', 'pressArea', 'advance']) {
          const original = judge[method];
          judge[method] = function (...args) {
            (method === 'advance' ? advances : events).push({ method, args });
            return original.apply(this, args);
          };
        }
        const hook = judge.hooks.onJudgment;
        judge.hooks.onJudgment = function (...args) {
          judgments.push({ kind: args[0].kind, grade: args[1] });
          return hook.apply(this, args);
        };
        const slideIdx = g.notes.findIndex(n => n.kind === 'slide');
        f.assert(g.notes.some(n => n.kind === 'hold' && n.duration >= 2) && slideIdx >= 0, 'hold/slide fixture malformed');
        const taps = g.notes.filter(n => n.kind === 'tap');
        const base = g.offset + g.shiftA + g.shiftB;
        const panel = (area, at = clock) => { g.input.panelDown(area, at); g.input.panelUp(area); };
        const tick = (t, action) => {
          clock = 10000 + (t + 1) * 1000;
          g.state = 'playing';
          if (action) action();
          queues.push({ buttons: g.input.buttonQueue.map(p => ({ ...p })), areas: g.input.areaQueue.map(p => ({ ...p })) });
          f.raw = t + base; g.frame(); g.state = 'paused';
        };
        tick(-0.2); // Real previous frame spawns the slide and builds its actual trace.
        const seq = judge.traceAreas(slideIdx);
        f.assert(seq.length >= 2, 'spawned slide has no real trace');
        tick(0, () => { g.input.panelDown('A1', clock); panel('A2'); panel('C', clock - 11); });
        f.assert(judgments.every(x => x.kind !== 'hold'), 'hold settled at its head');
        for (let n = 1; n <= 42; n++) tick(n * 0.05, () => {
          const index = n - 10;
          if (index >= 0 && index < seq.length) panel(seq[index]);
        });
        g.input.panelUp('A1');
        for (const [index, note] of taps.entries()) {
          const t = note.time + [0.025, 0.05][index];
          tick(t - 0.1); tick(t, () => panel(`A${note.button}`, clock - 7));
          const last = events.filter(x => x.method === 'pressButton').at(-1);
          f.assert(Math.abs(last.args[1] - (t + g.shiftB - 0.007)) < 1e-9, 'raw event-to-frame grading formula changed');
        }
        tick(8);
        f.assert(advances.length === 49, 'feedback advanced Judge outside original frames');
        f.assert(judgments.some(x => x.kind === 'hold' && x.grade === 'critical')
          && judgments.some(x => x.kind === 'slide' && x.grade !== 'miss'), `hold/slide did not actually pass: ${JSON.stringify({ judgments, counts: judge.counts, seq, base })}`);
        f.assert(soundFlags === JSON.stringify({ sounds: g.timingSounds, cue: g.buttonCueEnabled, flash: g.sceneSettings.feedback }),
          'view toggles changed original sound/flash configuration');
        results.push({ queues, events, advances, judgments, sources, soundFlags,
          score: { counts: { ...judge.counts }, dx: judge.dxScore, combo: judge.bestCombo, current: judge.currentCombo,
            achievement: judge.achievement(), clear: judge.clearType(), timing: judge.timing.byKind(), summary: judge.timing.summary() },
          latency: g.inputLatency, cue: g.buttonCueReport });
      }
      return results;
    } finally {
      AudioContext.prototype.createBufferSource = create;
      if (descriptor) Object.defineProperty(performance, 'now', descriptor); else delete performance.now;
      g.state = 'paused';
    }
  });
  check(runs[0].score.counts.critical === 3 && runs[0].score.counts.perfect === 1 && runs[0].score.counts.great === 1
    && runs[0].score.counts.miss === 0 && runs[0].score.combo === 5, `positive replay incomplete: ${JSON.stringify(runs[0].score)}`);
  check(runs.every(run => JSON.stringify(run) === JSON.stringify(runs[0])), 'visual flags changed raw queues, original grading/timing or audio nodes');
});

test('visual callbacks leave invalid DOM timestamps and zero serial receipt timestamps untouched', async p => {
  await prepare(p);
  await p.evaluate(() => {
    const g = window.wmai, f = window.__touch;
    g.state = 'ready';
    f.assert(g.setLatencyDiagnostics(true), 'fixture must enable diagnostics before starting');
    g.start();
    try {
      for (const stamp of [0, NaN, -1, Infinity]) {
        const before = g.input.buttonQueue.length;
        f.key('keydown', 'KeyW', stamp); f.key('keyup');
        const press = g.input.buttonQueue[before];
        f.assert(Number.isNaN(press.timing.eventAt), 'view replaced invalid diagnostic timestamp');
        f.assert((stamp === 0 || Number.isNaN(stamp)) ? Number.isFinite(press.at) && press.at > 0 : Object.is(press.at, stamp),
          'view changed legacy DOM timestamp/fallback');
      }
      g.input.panelDown('C1', 0); g.input.panelUp('C1');
      const serial = g.input.areaQueue.at(-1);
      f.assert(serial.at === 0 && serial.timing.eventAt === 0 && serial.timing.source === 'serial',
        'zero serial receipt timestamp was sanitized');
      f.assert(g.input.buttonQueue.length === 4 && g.input.areaQueue.length === 9 && g.judge.bestCombo === 0,
        'timestamp feedback flushed/consumed queue');
    } finally { g.state = 'paused'; }
  });
});

test('resize keeps 33 SVG shapes aligned to actual fine-input geometry and physical gaps', async p => {
  await prepare(p);
  await p.evaluate(() => { window.__touch.nodes = [...document.querySelectorAll('.wmai-touch-panel [data-area]')]; });
  for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 360 }, { width: 1280, height: 800 }]) {
    await p.setViewportSize(viewport);
    await p.waitForFunction(() => {
      const g = window.wmai, r = g.canvas.getBoundingClientRect();
      return Math.abs(g.layout().cx - r.width / 2) < 0.1;
    });
    await p.evaluate(() => {
      const g = window.wmai, f = window.__touch, L = g.layout(), svg = document.querySelector('.wmai-touch-panel');
      const nodes = [...svg.querySelectorAll('[data-area]')];
      f.assert(nodes.length === 33 && nodes.every((node, i) => node === f.nodes[i]), 'resize recreated/miscounted sensor nodes');
      const r = svg.getBoundingClientRect(), canvas = g.canvas.getBoundingClientRect();
      f.assert(r.x === canvas.x && r.y === canvas.y && r.width === canvas.width && r.height === canvas.height,
        'SVG does not cover the actual playfield');
      f.assert(getComputedStyle(svg).zIndex === '2' && getComputedStyle(svg).pointerEvents === 'none'
        && Number(getComputedStyle(document.querySelector('.wmai-hud')).zIndex) > 2, 'SVG blocks input or paints over HUD');
      for (const { area, poly } of f.geometry.pads(L)) {
        f.assert(JSON.stringify(f.shape(area).getAttribute('points').split(' ').map(Number)) === JSON.stringify(poly),
          `${area} outline does not use actual gameplay polygon`);
      }
      const c = f.shape('C');
      f.assert(Number(c.getAttribute('cx')) === L.cx && Number(c.getAttribute('cy')) === L.cy
        && Number(c.getAttribute('r')) === f.geometry.C_R * L.radius, 'C circle differs from actual input radius');
      g.input.coarsePointer = false;
      let gaps = 0, hits = 0;
      for (let y = 3; y < r.height; y += r.height / 27) for (let x = 3; x < r.width; x += r.width / 27) {
        const area = f.geometry.areaAt(x, y, L);
        const shapes = nodes.filter(s => s.isPointInFill(new DOMPoint(x, y))).map(s => s.dataset.area);
        f.assert(shapes.length === (area ? 1 : 0) && (!area || shapes[0] === area), 'painted geometry disagrees with actual sensor hit test');
        f.assert(g.input.areaFor(x, y) === area, 'visual panel expanded native fine-input boundaries');
        if (area) hits++; else gaps++;
      }
      f.assert(hits > 100 && gaps > 10, 'geometry sampling did not exercise pads and real gaps');
    });
  }
});

test('pause/countdown/start/resumeNow/calibrate/finish clear residue and silently resync real holds', async p => {
  await prepare(p);
  await p.evaluate(() => {
    const g = window.wmai, f = window.__touch;
    const arm = () => {
      g.start();
      f.pointer('pointerdown', 'E4'); f.pointer('pointerup', 'E4');
      g.input.panelDown('C1', 0);
      f.assert(f.read('C').held && f.read('E4').animations === 1, 'lifecycle fixture not armed');
    };
    try {
      arm(); g.pause();
      f.assert(g.state === 'paused' && f.clean(), 'pause left held/fade residue');
      g.input.panelDown('B2', 0);
      f.assert(f.clean(), 'paused input painted feedback');
      g.resume();
      f.assert(g.state === 'countdown' && f.clean(), 'countdown replayed held input');
      g.input.panelDown('D3', 0);
      f.assert(f.clean(), 'countdown input painted feedback');
      g.resumeNow();
      f.assert(['C', 'B2', 'D3'].every(a => f.read(a).held && f.read(a).fill > 0 && f.read(a).animations === 0),
        'resumeNow failed silent sync of actual held input');
      f.assert(g.input.areaQueue.length === 0 && g.input.buttonQueue.length === 0, 'resumeNow invented queue presses');
      g.input.panelClear();
      for (const action of ['start', 'beginCalibration', 'finish']) {
        arm();
        if (action === 'start') {
          g.start();
          f.assert(f.read('C').held && f.read('C').fill > 0 && f.read('C').animations === 0
            && f.read('E4').fill === 0 && f.read('E4').animations === 0, 'start did not silently sync holds and clear old pulses');
          f.assert(g.input.areaQueue.length === 0, 'start invented press from held input');
        } else {
          g[action]();
          f.assert(f.clean(), `${action} left held/fade residue`);
          g.input.panelDown('E5', 0);
          f.assert(f.clean(), `${action} allowed inactive input paint`);
        }
        g.input.panelClear();
      }
    } finally { g.input.panelClear(); g.state = 'paused'; }
  });
});

test('controlled visibility return silently restores still-held playing input without queue or audio replay', async p => {
  await prepare(p);
  await p.evaluate(() => {
    const g = window.wmai, f = window.__touch;
    const descriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const create = AudioContext.prototype.createBufferSource;
    let sources = 0, visibility = 'visible';
    AudioContext.prototype.createBufferSource = function (...args) { sources++; return create.apply(this, args); };
    // Controlled lifecycle property + real visibility handler, NOT actual OS backgrounding.
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    g.state = 'playing';
    try {
      g.input.panelDown('C1', 0); f.pointer('pointerdown', 'E3'); f.pointer('pointerup', 'E3');
      f.assert(f.read('C').held && f.read('C').fill > 0 && f.read('E3').animations === 1, 'visibility fixture not armed');
      const queues = JSON.stringify({ buttons: g.input.buttonQueue, areas: g.input.areaQueue });
      visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
      f.assert(f.clean() && g.input.isAreaHeld('C'), 'hidden must clear paint without releasing physical input');
      f.assert(queues === JSON.stringify({ buttons: g.input.buttonQueue, areas: g.input.areaQueue }), 'hidden changed original queue');
      visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
      f.assert(g.input.isAreaHeld('C') && queues === JSON.stringify({ buttons: g.input.buttonQueue, areas: g.input.areaQueue }),
        'visible resync must not modify original holds or queues');
      f.assert(f.read('C').held && f.read('C').fill > 0 && f.read('C').animations === 0,
        'visible playing return must silently restore still-held C');
      f.assert(f.read('E3').fill === 0 && f.read('E3').animations === 0 && sources === 0 && g.buttonCueReport.total === 0,
        'visible return replayed released pulse or audio');
      visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
      f.key('keydown'); g.input.panelDown('D2', 0);
      f.assert(f.clean(), 'hidden input painted feedback');
      const hiddenQueues = JSON.stringify({ buttons: g.input.buttonQueue, areas: g.input.areaQueue });
      visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
      f.assert(['C', 'A1', 'B1', 'D2'].every(a => f.read(a).held && f.read(a).fill > 0 && f.read(a).animations === 0)
        && hiddenQueues === JSON.stringify({ buttons: g.input.buttonQueue, areas: g.input.areaQueue }),
        'visible return failed silent OR resync or replayed hidden presses');
      g.pause();
      visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
      visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
      f.assert(f.clean() && g.input.isAreaHeld('C') && sources === 0, 'paused visible return painted raw holds or scheduled audio');
      f.key('keyup');
    } finally {
      if (descriptor) Object.defineProperty(document, 'visibilityState', descriptor); else delete document.visibilityState;
      AudioContext.prototype.createBufferSource = create;
      g.input.panelClear(); g.state = 'paused';
    }
  });
});

test('route entry and a pending real import clear existing input visuals immediately', async p => {
  await prepare(p);
  await p.evaluate(async () => {
    const g = window.wmai, f = window.__touch;
    g.state = 'playing';
    g.input.panelDown('C1', 0); f.pointer('pointerdown', 'E2'); f.pointer('pointerup', 'E2');
    await g.applyRoute({ name: 'select' });
    f.assert(g.state === 'select' && f.clean(), 'route entry did not clear held/fade residue');
    g.input.panelClear();
    g.start();
    g.input.panelDown('C2', 0); f.pointer('pointerdown', 'B4'); f.pointer('pointerup', 'B4');
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const imported = g.openFiles([{ name: 'touch-feedback-invalid.adx', arrayBuffer: async () => {
      await pending; throw new Error('intentional invalid fixture package');
    } }]);
    try {
      f.assert(g.state === 'importing' && f.clean(), 'pending import did not immediately clear feedback');
      g.input.panelDown('D6', 0);
      f.assert(f.clean(), 'importing input painted feedback');
    } finally {
      // Cancel through the real route before the intentionally failed package returns.
      await g.applyRoute({ name: 'select' }); release(); await imported;
      g.input.panelClear();
    }
    f.assert(g.state === 'select' && f.clean(), 'late import restored feedback');
  });
});
