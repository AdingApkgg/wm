import { browserTests, check } from './support/browser-tests.ts';

const test = browserTests({ path: '/play/builtin%3Ajudgetest', state: 'ready' });

const settings = p => p.evaluate(() => {
  const g = window.wmai;
  return {
    ab: g.judgeTuning, offset: g.offset, speed: g.speed,
    sounds: g.timingSounds, scene: g.scene,
    serial: g.serialWanted, panelButtons: g.input.panelButtons,
    persisted: Object.entries(localStorage).sort(([a], [b]) => a.localeCompare(b)),
  };
});

const open = async p => {
  check(await p.locator('[data-act="latency"]').count() === 1, 'missing latency entry');
  await p.locator('[data-act="latency"]').scrollIntoViewIfNeeded();
  await p.locator('[data-act="latency"]').tap();
  check(await p.evaluate(() => window.wmai.latencyOpen), 'latency card did not open');
};

// Real chart, input queues, Game.frame, JudgeSession and SoundBank throughout.
// Only the music transport is stopped/stubbed; no queue or judging replacement.
const prepare = (p, chart = '1,E', enabled = true) => p.evaluate(async ({ chart, enabled }) => {
  const { parseMaidata } = await new Function('return import("/@id/@wmai/gameplay")')();
  const g = window.wmai;
  g.audio.stop();
  g.audio.play = async () => {};
  g.state = 'ready';
  g.set = parseMaidata(`&title=Latency · 合成输入验收（非硬件实测）\n&wholebpm=120\n&inote_5=(120){4}${chart}`);
  g.diffIdx = 0; g.notes = g.diff.notes;
  if (g.setLatencyDiagnostics(enabled) !== true) throw new Error('ready setter rejected diagnostics preference');
  const f = window.__latencyFixture = { raw: 0, samples: [], presses: [], queued: [] };
  Object.defineProperty(g.audio, 'currentTime', { configurable: true, get: () => f.raw });
  const record = g.latency.record;
  g.latency.record = function (sample) {
    f.samples.push(structuredClone(sample));
    return record.call(this, sample);
  };
  g.start(); g.state = 'paused'; // Block the next real rAF in this same synchronous turn.
  for (const [method, lane] of [['flushButtons', 'button'], ['flushAreas', 'area']]) {
    const original = g.input[method];
    g.input[method] = function () {
      const queue = original.call(this); // Boundary spy, never a replacement/mock queue.
      f.queued.push(...queue.map(p => ({ lane, ...structuredClone(p) })));
      return queue;
    };
  }
  f.observe = () => {
    for (const [method, lane] of [['pressButton', 'button'], ['pressArea', 'area']]) {
      const original = g.judge[method];
      g.judge[method] = function (value, at) {
        const call = { lane, value, at, entered: performance.now() };
        f.presses.push(call);
        const result = original.call(this, value, at);
        call.returned = performance.now();
        return result;
      };
    }
  };
  f.observe();
  f.step = (raw, area = 'A1', eventAt = performance.now()) => {
    f.raw = raw;
    const t = raw - g.offset - g.shiftA;
    // Spawn at the event's song time, not the later frame time: otherwise a
    // deliberately old queued event can be timed out before Game consumes it.
    g.judge.advance(t - (performance.now() - eventAt) / 1000, 0);
    g.input.panelDown(area, eventAt);
    try { g.state = 'playing'; g.frame(); }
    finally { g.state = 'paused'; g.input.panelUp(area); }
    return g.inputLatency;
  };
}, { chart, enabled });

// Real browser integration contract, not a simulated hardware-latency measurement.
test('latency diagnostics default off exposes the Game API and ready entry without changing settings', async p => {
  const before = await settings(p);
  const api = await p.evaluate(() => {
    const g = window.wmai;
    return {
      setter: typeof g.setLatencyDiagnostics,
      snapshot: g.inputLatency,
      enabled: g.latencyEnabled,
      open: g.latencyOpen,
      capture: g.input.captureLatency,
    };
  });
  check(api.setter === 'function', 'missing Game.setLatencyDiagnostics(enabled) integration API');
  check(api.enabled === false && api.open === false && api.capture === false, 'latency collection/card must default off');
  check(api.snapshot?.capacity === 512 && api.snapshot.total === 0 && api.snapshot.retained === 0,
    'missing empty run-local Game.inputLatency snapshot with capacity 512');
  check(await p.locator('[data-act="latency"]').count() === 1, 'missing ready latency entry');
  await p.locator('[data-act="latency"]').scrollIntoViewIfNeeded();
  await p.locator('[data-act="latency"]').tap();
  check(await p.evaluate(() => window.wmai.state === 'ready' && window.wmai.latencyOpen), 'latency entry started play instead of opening its card');
  check(await p.locator('.wmai-result-details').count() === 1, 'latency card must use the existing scrolling details body');
  check(await p.locator('[data-act="latencytoggle"]').count() === 1, 'missing next-run latency toggle');
  check(await p.locator('[data-act="latencyclose"]').count() === 1, 'missing latency close action');
  check(JSON.stringify(before) === JSON.stringify(await settings(p)), 'opening diagnostics changed gameplay or persisted preferences');
  await p.evaluate(() => {
    window.__latencyWrites = [];
    for (const [proto, names] of [[Storage.prototype, ['setItem', 'removeItem', 'clear']],
      [IDBObjectStore.prototype, ['add', 'put', 'delete', 'clear']]]) {
      for (const name of names) {
        const original = proto[name];
        proto[name] = function (...args) {
          window.__latencyWrites.push(name);
          return original.apply(this, args);
        };
      }
    }
  });
  await p.locator('[data-act="latencytoggle"]').scrollIntoViewIfNeeded();
  await p.locator('[data-act="latencytoggle"]').tap();
  check(await p.evaluate(() => window.wmai.latencyEnabled), 'toggle did not enable next-run diagnostics');
  check(await p.evaluate(() => window.__latencyWrites.length === 0), 'diagnostics wrote localStorage or IndexedDB');
  check(JSON.stringify(before) === JSON.stringify(await settings(p)), 'toggle rewrote gameplay preferences');
  await p.reload();
  await p.waitForFunction(() => window.wmai?.state === 'ready');
  check(await p.evaluate(() => !window.wmai.latencyEnabled && !window.wmai.input.captureLatency && window.wmai.inputLatency.total === 0),
    'diagnostics or previous samples survived reload');
});

test('latency card navigation and serial 500ms polling preserve state, DOM, focus and scroll', async p => {
  const before = await settings(p);
  for (const state of ['ready', 'result']) {
    if (state === 'result') await p.evaluate(() => {
      const g = window.wmai;
      g.audio.play = async () => {}; g.start(); g.finish();
    });
    await open(p);
    await p.locator('.wmai-result-details').focus();
    if (state === 'ready') {
      const stable = await p.evaluate(async () => {
        // Use Game's actual transformed import URL, including HMR query; never a second singleton.
        const source = await (await fetch('/src/game.ts')).text();
        const url = source.match(/from "([^"]*\/serial\.ts(?:\?[^"]*)?)"/)?.[1];
        if (!url) throw new Error('cannot resolve Game serial singleton URL');
        const { serial } = await new Function('url', 'return import(url)')(url);
        const g = window.wmai, body = document.querySelector('.wmai-result-details');
        body.scrollTop = 100; body.focus();
        const scroll = body.scrollTop, status = serial.status;
        // Status only: no port picker/connect, no claim of real panel/hardware testing.
        try {
          serial.status = 'on'; g.panelTick = -1000; g.frame();
          const tick = g.panelTick;
          await new Promise(resolve => setTimeout(resolve, 1100));
          return { scroll, finalScroll: body.scrollTop, tick, finalTick: g.panelTick,
            connected: body.isConnected, same: document.querySelector('.wmai-result-details') === body,
            focused: document.activeElement === body };
        } finally { serial.status = status; }
      });
      check(stable.scroll > 0 && stable.finalTick >= stable.tick + 500 && stable.connected && stable.same
        && stable.finalScroll === stable.scroll && stable.focused,
        `serial-ready polling rebuilt the open card or lost its focus/scroll: ${JSON.stringify(stable)}`);
    }
    // Test Space after scroll stability: its default browser action may scroll
    // the focused report, independently of Game and serial polling.
    for (const key of ['Space', 'ArrowRight', 'Minus', 'KeyK']) await p.keyboard.press(key);
    check(await p.evaluate(state => window.wmai.state === state && window.wmai.latencyOpen, state), 'open card leaked a gameplay shortcut');
    await p.keyboard.press('Escape');
    check(await p.evaluate(state => window.wmai.state === state && !window.wmai.latencyOpen, state), 'Escape started/exited instead of closing only the card');
    await open(p);
    await p.evaluate(() => window.wmai.act('backdrop'));
    check(await p.evaluate(state => window.wmai.state === state && !window.wmai.latencyOpen, state), 'backdrop started/exited instead of closing only the card');
    await open(p);
    await p.locator('[data-act="latencytoggle"]').scrollIntoViewIfNeeded();
    await p.locator('[data-act="latencytoggle"]').tap();
    check(await p.evaluate(state => window.wmai.state === state && window.wmai.latencyEnabled, state), 'toggle did not remain on the pre/post-run screen');
    await p.locator('[data-act="latencytoggle"]').tap();
    check(await p.evaluate(() => !window.wmai.latencyEnabled), 'toggle could not disable next-run diagnostics');
    await p.locator('[data-act="latencyclose"]').scrollIntoViewIfNeeded();
    await p.locator('[data-act="latencyclose"]').tap();
    check(await p.evaluate(state => window.wmai.state === state && !window.wmai.latencyOpen, state), 'close did not return to the underlying screen');
  }
  check(JSON.stringify(before) === JSON.stringify(await settings(p)), 'card navigation rewrote unrelated settings');
});

test('delayed score submission preserves the open latency card DOM, focus and scroll', async p => {
  await prepare(p);
  await p.evaluate(async () => {
    // Resolve the exact singleton used by Game, including any Vite HMR query.
    const source = await (await fetch('/src/game.ts')).text();
    const url = source.match(/from "([^"]*\/storage\.ts(?:\?[^"]*)?)"/)?.[1];
    if (!url) throw new Error('cannot resolve Game storage singleton URL');
    const { library } = await new Function('url', 'return import(url)')(url);
    const deferred = window.__latencySubmission = { library, original: library.submit, calls: 0 };
    // Storage boundary only: exercise finish's real async continuation, without a DB write.
    library.submit = () => {
      deferred.calls++;
      return new Promise(resolve => { deferred.resolve = resolve; });
    };
    const g = window.wmai, f = window.__latencyFixture, n = g.notes[0];
    f.step(n.time + g.shiftB + g.offset + g.shiftA);
    g.finish();
  });
  try {
    await p.waitForFunction(() => window.wmai.state === 'result');
    check(await p.evaluate(() => window.__latencySubmission.calls === 1 && window.wmai.resultTiming.complete),
      'fixture did not reach one real completed-run score submission');
    await open(p);
    const stable = await p.evaluate(async () => {
      const g = window.wmai, deferred = window.__latencySubmission;
      const body = document.querySelector('.wmai-result-details');
      body.focus(); body.scrollTop = 100;
      const scroll = body.scrollTop;
      deferred.resolve(true);
      await new Promise(resolve => setTimeout(resolve, 0)); // Let the real finish.then run.
      return { scroll, finalScroll: body.scrollTop, connected: body.isConnected,
        same: document.querySelector('.wmai-result-details') === body,
        focused: document.activeElement === body, state: g.state, open: g.latencyOpen, saved: g.newRecord };
    });
    check(stable.saved && stable.state === 'result' && stable.open && stable.scroll > 0
      && stable.connected && stable.same && stable.focused && stable.finalScroll === stable.scroll,
      `delayed library.submit completion rebuilt the open latency card: ${JSON.stringify(stable)}`);
  } finally {
    await p.evaluate(() => {
      const deferred = window.__latencySubmission;
      deferred.library.submit = deferred.original;
    });
  }
});

for (const state of ['ready', 'result']) {
  test(`focused latency entry Space opens diagnostics without starting or exiting ${state}`, async p => {
    if (state === 'result') await p.evaluate(() => {
      const g = window.wmai;
      g.audio.play = async () => {}; g.start(); g.finish();
    });
    const before = await settings(p);
    const entry = p.locator('[data-act="latency"]');
    await entry.scrollIntoViewIfNeeded();
    await entry.focus();
    check(await entry.evaluate(el => document.activeElement === el), `${state}: latency entry was not focused`);
    await p.keyboard.press('Space'); // Native button activation must win over the global play shortcut.
    const actual = await p.evaluate(() => ({ state: window.wmai.state, open: window.wmai.latencyOpen, path: location.pathname }));
    check(actual.state === state && actual.open,
      `${state}: focused latency entry Space started/exited instead of opening diagnostics: ${JSON.stringify(actual)}`);
    check(JSON.stringify(before) === JSON.stringify(await settings(p)), `${state}: keyboard entry changed settings`);
    await p.keyboard.press('Escape');
    // Preserve the ordinary, non-interactive page-level Space shortcut as well.
    await p.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await p.keyboard.press('Space');
    if (state === 'ready') {
      check(await p.evaluate(() => window.wmai.state === 'playing'), 'ordinary page Space no longer starts play');
      await p.evaluate(() => window.wmai.pause());
    } else {
      await p.waitForFunction(() => window.wmai.state === 'select');
    }
  });
}

test('invalid raw DOM event timestamps never become valid event-origin metrics through legacy fallback', async p => {
  await unlockAudio(p);
  await prepare(p);
  const cases = await p.evaluate(() => {
    const g = window.wmai, f = window.__latencyFixture;
    const original = Object.getOwnPropertyDescriptor(performance, 'now');
    // Explicit synthetic reduced-precision clock. Handler entry, fallback and
    // frame all read the same value: the fallback cannot be detected by ordering.
    const clock = 30000;
    Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
    try {
      return [0, NaN].map(raw => {
        g.state = 'ready'; g.setTimingSounds(false, true);
        g.start(); g.state = 'paused'; f.observe();
        const startSamples = f.samples.length, startQueued = f.queued.length;
        const n = g.notes[0];
        f.raw = n.time + g.shiftB + g.offset + g.shiftA;
        g.judge.advance(n.time + g.shiftB, 0);
        const event = new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true });
        Object.defineProperty(event, 'timeStamp', { value: raw });
        window.dispatchEvent(event); // Real InputManager.init listener, no queue mock.
        try { g.state = 'playing'; g.frame(); }
        finally {
          g.state = 'paused';
          window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }));
        }
        return { label: Number.isNaN(raw) ? 'NaN' : '0', clock, snapshot: g.inputLatency,
          queued: f.queued.slice(startQueued), samples: f.samples.slice(startSamples), counts: { ...g.judge.counts } };
      });
    } finally {
      g.state = 'paused';
      if (original) Object.defineProperty(performance, 'now', original); else delete performance.now;
    }
  });
  for (const c of cases) {
    const s = c.snapshot;
    check(c.queued.length === 3 && c.queued.every(p => p.at === c.clock && p.timing.receivedAt === c.clock
      && p.timing.queuedAt === c.clock) && c.counts.critical === 1,
      `raw timeStamp=${c.label}: real handler fallback changed legacy p.at or real judgment`);
    check(s.total === 3 && s.retained === 3 && s.invalid === 0 && s.outcomes.scheduled === 1
      && ['handler', 'queueWait', 'frameDispatch', 'dispatch'].every(k => s.metrics[k].count === 3)
      && s.metrics.soundCall.count === 1,
      `raw timeStamp=${c.label}: invalid event time incorrectly discarded queue/dispatch/real SFX observations`);
  }
  const eventMetrics = cases.map(c => ({ raw: c.label, invalidEventTimestamps: c.snapshot.invalidEventTimestamps,
    eventToConsume: c.snapshot.metrics.eventToConsume.count, eventToSoundReturn: c.snapshot.metrics.eventToSoundReturn.count }));
  check(cases.every(c => c.snapshot.invalidEventTimestamps === 3 && c.snapshot.metrics.eventToConsume.count === 0
    && c.snapshot.metrics.eventToSoundReturn.count === 0),
    `invalid raw DOM timestamp was replaced with a valid fallback event origin: ${JSON.stringify(eventMetrics)}`);
  check(cases.every(c => c.samples.every(s => Number.isNaN(s.eventAt))), 'raw invalid DOM eventAt was not preserved as invalid in recorded samples');
});

test('real keyboard, synthetic PointerEvent handlers and manual panelDown preserve at and shared source timing', async p => {
  const disabled = await p.evaluate(() => {
    const g = window.wmai;
    const at = performance.now() - 7;
    g.input.panelDown('A4', at); g.input.panelUp('A4');
    return { at, presses: [...g.input.flushButtons(), ...g.input.flushAreas()] };
  });
  check(disabled.presses.length === 2 && disabled.presses.every(x => x.at === disabled.at && x.timing === undefined), 'default-off input altered at or captured timing');
  await prepare(p);
  await p.evaluate(() => {
    window.__keyboardAt = null;
    window.addEventListener('keydown', e => { if (e.code === 'KeyW') window.__keyboardAt = e.timeStamp; });
  });
  await p.keyboard.down('w');
  const keyboard = await p.evaluate(() => {
    const i = window.wmai.input, buttons = i.flushButtons(), areas = i.flushAreas();
    return { at: window.__keyboardAt, presses: [...buttons, ...areas], shared: buttons[0]?.timing === areas[0]?.timing && areas[0]?.timing === areas[1]?.timing, now: performance.now() };
  });
  await p.keyboard.up('w');
  const others = await p.evaluate(async () => {
    const { areaCenter } = await new Function('return import("/@id/@wmai/gameplay")')();
    const g = window.wmai, i = g.input, canvas = g.canvas, r = canvas.getBoundingClientRect();
    const pos = areaCenter('A2', g.layout());
    const down = new PointerEvent('pointerdown', { pointerId: 73, pointerType: 'touch', bubbles: true, cancelable: true,
      clientX: r.left + pos.x, clientY: r.top + pos.y });
    canvas.dispatchEvent(down); // Deliberately no click: a ready-field click can start a run.
    const buttons = i.flushButtons(), areas = i.flushAreas();
    const pointer = { at: down.timeStamp, presses: [...buttons, ...areas], shared: buttons[0]?.timing === areas[0]?.timing, now: performance.now() };
    const inner = areaCenter('B3', g.layout());
    const move = new PointerEvent('pointermove', { pointerId: 73, pointerType: 'touch',
      clientX: r.left + inner.x, clientY: r.top + inner.y });
    canvas.dispatchEvent(move);
    const drag = { at: move.timeStamp, presses: i.flushAreas(), now: performance.now() };
    const dragButtons = i.flushButtons().length;
    canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 73 }));
    const at = performance.now() - 9;
    i.panelDown('A5', at); i.panelUp('A5');
    const b = i.flushButtons(), a = i.flushAreas();
    return { pointer, drag, dragButtons, serial: { at, presses: [...b, ...a], shared: b[0]?.timing === a[0]?.timing, now: performance.now() } };
  });
  for (const [source, observation, count] of [['keyboard', keyboard, 3], ['pointer', others.pointer, 2], ['pointer', others.drag, 1], ['serial', others.serial, 2]]) {
    check(observation.presses.length === count && (count === 1 || observation.shared), `${source}: physical input did not share timing across derived lanes`);
    check(observation.presses.every(x => x.at === observation.at && x.timing?.eventAt === observation.at && x.timing?.source === source
      && x.at <= x.timing.receivedAt && x.timing.receivedAt <= x.timing.queuedAt
      && x.timing.queuedAt <= observation.now && Number.isFinite(x.timing.receivedAt)), `${source}: changed at, wrong source or non-monotonic local clock`);
  }
  check(others.dragButtons === 0, 'pointer drag unexpectedly queued a button');
  check(await p.evaluate(() => window.wmai.inputLatency.total === 0), 'merely flushing/pausing input recorded consumption');
});

test('diagnostics on/off use identical synthetic timestamps, A/B and offset with identical real grades and timing', async p => {
  const runs = [];
  for (const enabled of [false, true]) {
    await prepare(p, '1,2,3b,E', enabled);
    runs.push(await p.evaluate(() => {
      const g = window.wmai, f = window.__latencyFixture;
      g.state = 'ready'; g.setJudgeAB(0.3, -0.2); g.offset = 0.021;
      g.start(); g.state = 'paused'; f.observe();
      // Explicit synthetic clock: repeatable software accounting, NOT measured device latency.
      const original = Object.getOwnPropertyDescriptor(performance, 'now');
      let clock = 10000;
      Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
      try {
        for (const [index, n] of g.notes.entries()) {
          clock = 10000 + index * 1000;
          const delta = [0.005, 0.025, 0.05][index];
          f.step(n.time + g.shiftB + delta + 0.1 + g.offset + g.shiftA, `A${n.button}`, clock - 100);
        }
        g.judge.advance(10, 0);
        return { counts: { ...g.judge.counts }, achievement: g.judge.achievement(), clear: g.judge.clearType(),
          dx: g.judge.dxScore, combo: g.judge.bestCombo, timing: g.judge.timing.byKind(),
          summary: g.judge.timing.summary(), presses: f.presses.map(({ lane, value, at }) => ({ lane, value, at })),
          latency: g.inputLatency };
      } finally {
        g.state = 'paused';
        if (original) Object.defineProperty(performance, 'now', original); else delete performance.now;
      }
    }));
  }
  const [off, on] = runs;
  check(off.counts.critical === 1 && off.counts.perfect === 1 && off.counts.great === 1,
    `real minimal-chart fixture did not exercise distinct grades: ${JSON.stringify(off)}`);
  check(off.latency.total === 0 && on.latency.total === 6, 'on/off fixture did not actually change diagnostic collection');
  delete off.latency; delete on.latency;
  check(JSON.stringify(off) === JSON.stringify(on), 'observational diagnostics changed press times, judgment summary, grade, achievement or timing');
});

const unlockAudio = async p => {
  // Browser user activation exercises AudioEngine.play/resume before the transport fixture.
  await p.locator('[data-act="start"]').scrollIntoViewIfNeeded();
  await p.locator('[data-act="start"]').tap();
  await p.waitForFunction(() => window.wmai.audio.context?.state === 'running');
  await p.evaluate(() => window.wmai.pause());
};

test('real SoundBank starts a node only successful running SFX contributes latency metrics', async p => {
  await unlockAudio(p);
  for (const scenario of ['scheduled', 'muted', 'unavailable', 'not-running']) {
    await prepare(p);
    const result = await p.evaluate(async scenario => {
      const g = window.wmai, f = window.__latencyFixture, ctx = g.audio.context;
      if (scenario === 'not-running') await ctx.suspend(); else await ctx.resume();
      g.setTimingSounds(false, scenario !== 'muted');
      const buffer = g.sfx.buffers.get('tap');
      if (scenario === 'unavailable') g.sfx.buffers.delete('tap');
      const play = g.sfx.play, start = AudioBufferSourceNode.prototype.start;
      const calls = [], starts = [];
      g.sfx.play = function (...args) {
        const call = { name: args[0], entered: performance.now() };
        calls.push(call);
        const node = play.apply(this, args); // Never replace real SFX execution.
        call.returned = performance.now();
        call.node = node instanceof AudioBufferSourceNode;
        call.undefined = node === undefined;
        return node;
      };
      AudioBufferSourceNode.prototype.start = function (...args) {
        starts.push({ at: performance.now(), when: args[0], state: this.context.state });
        return start.apply(this, args);
      };
      try {
        const eventAt = performance.now();
        const raw = g.notes[0].time + g.shiftB + g.offset + g.shiftA;
        const snapshot = f.step(raw, 'A1', eventAt);
        return { snapshot, calls, starts, samples: f.samples, presses: f.presses, queued: f.queued, frameAt: g.lastFrame,
          visual: raw - g.offset - g.shiftA, eventAt, contextState: ctx.state };
      } finally {
        g.state = 'paused'; g.sfx.play = play; AudioBufferSourceNode.prototype.start = start;
        if (buffer) g.sfx.buffers.set('tap', buffer);
      }
    }, scenario);
    const { snapshot: s, samples, calls, starts } = result;
    check(s.total === 2 && s.invalid === 0 && s.sources.serial === 2 && s.lanes.button === 1 && s.lanes.area === 1,
      `${scenario}: real input lanes were not recorded exactly once`);
    const button = samples.find(x => x.lane === 'button');
    check(button?.sound?.status === scenario && s.outcomes[scenario] === 1, `${scenario}: incorrect sound outcome`);
    for (const sample of samples) {
      const press = result.presses.find(x => x.lane === sample.lane);
      const queued = result.queued.find(x => x.lane === sample.lane);
      check(sample.eventAt === queued?.timing?.eventAt && sample.receivedAt === queued?.timing?.receivedAt
        && sample.queuedAt === queued?.timing?.queuedAt && sample.source === queued?.timing?.source, `${scenario}: sample did not preserve original queue timing`);
      check(sample.eventAt === result.eventAt && sample.eventAt <= sample.receivedAt && sample.receivedAt <= sample.queuedAt
        && sample.queuedAt <= sample.frameAt && sample.frameAt === result.frameAt
        && sample.frameAt <= sample.consumedAt && sample.consumedAt <= press.entered
        && press.returned <= sample.finishedAt, `${scenario}: sampling is outside the real frame/press boundaries`);
      check(Math.abs(press.at - (result.visual - (result.frameAt - sample.eventAt) / 1000)) < 1e-10,
        `${scenario}: diagnostics changed the legacy press timestamp formula`);
    }
    check(button.judgmentAt >= button.consumedAt && button.judgmentAt <= button.finishedAt
      && s.metrics.judgmentCallback.count === 1, `${scenario}: synchronous judgment callback was lost (sound may precede judgment)`);
    if (scenario === 'scheduled') {
      check(result.contextState === 'running' && calls.length === 1 && calls[0].node && starts.length === 1
        && starts[0].state === 'running', 'scheduled sample did not execute actual AudioBufferSourceNode.start in a running context');
      check(button.sound.calledAt <= calls[0].entered && button.sound.returnedAt >= calls[0].returned
        && s.metrics.soundCall.count === 1 && s.metrics.dispatchToSound.count === 1 && s.metrics.eventToSoundReturn.count === 1,
        'scheduled sound boundaries/metrics are incorrect');
    } else {
      check(s.metrics.soundCall.count === 0 && s.metrics.dispatchToSound.count === 0 && s.metrics.eventToSoundReturn.count === 0,
        `${scenario}: non-successful SFX formed successful sound-delay samples`);
      if (scenario === 'muted') check(calls.length === 0 && starts.length === 0, 'hit=false still played a hit SFX');
      if (scenario === 'unavailable') check(calls.length === 1 && calls[0].undefined && starts.length === 0, 'missing real buffer did not return undefined');
      if (scenario === 'not-running') check(result.contextState === 'suspended' && calls.length === 1 && calls[0].node && starts.length === 1,
        'suspended-context fixture suppressed real SoundBank execution instead of classifying its outcome');
    }
  }
});

test('out-of-chain real sounds and hold tails cannot attach to old input; multi-sound consumption keeps all SFX', async p => {
  await unlockAudio(p);
  await prepare(p, '1h[4:1]/2,E');
  const hold = await p.evaluate(() => {
    const g = window.wmai, f = window.__latencyFixture;
    g.setTimingSounds(false, true);
    const judgments = [], show = g.showJudgment;
    g.showJudgment = function (...args) { judgments.push(args[0]); return show.apply(this, args); };
    const n = g.notes.find(n => n.kind === 'hold');
    if (!n || g.notes.length !== 2) throw new Error('invalid real hold/tap chart fixture');
    try {
      f.step(n.time + g.shiftB + g.offset + g.shiftA, 'A1');
      const before = g.inputLatency;
      const retainedBefore = JSON.stringify(g.latency.samples);
      const afterHeadJudgments = judgments.length;
      // A genuine second note, called outside Game.frame's synchronous queue consumption.
      // advance itself currently has no onSound: do not fabricate one there.
      g.judge.pressButton(2, n.time + g.shiftB);
      const afterExternalSound = g.inputLatency;
      g.judge.advance(n.time + g.shiftB + n.duration + 0.01, n.duration);
      return { before, afterExternalSound, afterTail: g.inputLatency, afterHeadJudgments, judgments,
        sameSamples: retainedBefore === JSON.stringify(g.latency.samples), duration: n.duration };
    } finally { g.state = 'paused'; g.showJudgment = show; }
  });
  check(hold.duration > 0 && hold.afterHeadJudgments === 0 && hold.before.total === 2, 'hold head fixture settled early or did not consume input');
  check(hold.afterExternalSound.unpairedSounds === hold.before.unpairedSounds + 1, 'external real press sound was attributed to the last queue input');
  check(hold.judgments.length === 2 && hold.sameSamples && hold.afterTail.total === hold.before.total,
    'external press or actual hold-tail judgment mutated a previous input sample');
  check(hold.before.metrics.judgmentCallback.count === 0 && hold.afterTail.metrics.judgmentCallback.count === 0,
    'hold-tail advance retroactively filled a previous input judgmentCallback');
  check(JSON.stringify(hold.before.metrics) === JSON.stringify(hold.afterTail.metrics), 'unpaired sound/tail polluted recent input distributions');

  await prepare(p, '1-3[4:1]/1-3[4:1],E');
  const multi = await p.evaluate(() => {
    const g = window.wmai, f = window.__latencyFixture;
    g.setTimingSounds(false, true);
    const tracks = g.notes.map((n, i) => ({ n, i })).filter(x => x.n.kind === 'slide');
    if (tracks.length !== 2) throw new Error('duplicate-slide fixture must contain two real tracks');
    const t = tracks[0].n.time;
    g.judge.advance(t, 0);
    const seq = g.judge.traceAreas(tracks[0].i);
    if (seq.length < 2) throw new Error('real slide trace has no final sensor');
    for (const area of seq.slice(0, -1)) g.judge.pressArea(area, t);
    const settledBefore = Object.values(g.judge.counts).reduce((a, b) => a + b, 0);
    const play = g.sfx.play, sounds = [];
    g.sfx.play = function (...args) { sounds.push(args[0]); return play.apply(this, args); };
    g.input.panelButtons = false;
    try {
      f.step(t + g.shiftB + g.offset + g.shiftA, seq.at(-1));
      return { sounds, samples: f.samples, snapshot: g.inputLatency, settledBefore,
        settledAfter: Object.values(g.judge.counts).reduce((a, b) => a + b, 0) };
    } finally { g.state = 'paused'; g.sfx.play = play; }
  });
  check(multi.sounds.filter(x => x === 'slide').length === 2 && multi.settledAfter === multi.settledBefore + 2,
    'one real pressArea did not complete two tracks with both original SFX calls');
  check(multi.snapshot.total === 1 && multi.samples[0].lane === 'area' && multi.samples[0].sound?.status === 'scheduled'
    && multi.snapshot.outcomes.scheduled === 1 && multi.snapshot.metrics.soundCall.count === 1,
    'multiple synchronous sounds were duplicated as input samples instead of recording only the first');
});

test('run-local capacity/reset/start/restart and pause/countdown never retain or consume stale input', async p => {
  await prepare(p);
  const r = await p.evaluate(() => {
    const g = window.wmai, f = window.__latencyFixture;
    // Synthetic, constant software clock keeps this capacity test independent of frame rate.
    const original = Object.getOwnPropertyDescriptor(performance, 'now');
    Object.defineProperty(performance, 'now', { configurable: true, value: () => 20000 });
    try {
      for (let i = 0; i < 260; i++) f.step(0, 'A8', 19999);
      const full = g.inputLatency;
      g.latency.reset(); const reset = g.inputLatency;
      f.step(0, 'A8', 19999);
      const firstRun = g.inputLatency;
      g.start(); g.state = 'paused'; const started = g.inputLatency;
      f.step(0, 'A8', 19999);
      g.act('restart'); g.state = 'paused'; const restarted = g.inputLatency;
      f.step(0, 'A8', 19999);
      g.state = 'playing'; const playingRejected = g.setLatencyDiagnostics(false) === false;
      const playingEnabled = g.latencyEnabled;
      g.pause(); const pausedRejected = g.setLatencyDiagnostics(false) === false;
      const pausedEnabled = g.latencyEnabled, beforePause = g.inputLatency;
      g.input.panelDown('A7', 19999); g.input.panelUp('A7'); g.frame();
      const paused = g.inputLatency;
      g.resume(); const countdownRejected = g.setLatencyDiagnostics(false) === false;
      const countdownEnabled = g.latencyEnabled;
      g.input.panelDown('A6', 19999); g.input.panelUp('A6'); g.frame();
      const countdown = g.inputLatency;
      g.resumeNow(); g.frame(); g.state = 'paused'; const resumed = g.inputLatency;
      g.state = 'calibrate'; const calibrateRejected = g.setLatencyDiagnostics(false) === false;
      const calibrateEnabled = g.latencyEnabled;
      g.state = 'paused'; g.finish();
      const resultAccepted = g.setLatencyDiagnostics(false) === true, resultDisabled = !g.latencyEnabled;
      g.act('restart'); g.state = 'paused'; const offRestart = g.inputLatency;
      return { full, reset, firstRun, started, restarted, beforePause, paused, countdown, resumed, offRestart,
        playingEnabled, pausedEnabled, countdownEnabled, calibrateEnabled, resultDisabled, capture: g.input.captureLatency,
        playingRejected, pausedRejected, countdownRejected, calibrateRejected, resultAccepted };
    } finally {
      g.state = 'paused';
      if (original) Object.defineProperty(performance, 'now', original); else delete performance.now;
    }
  });
  check(r.full.capacity === 512 && r.full.total === 520 && r.full.retained === 512 && r.full.invalid === 0
    && r.full.sources.serial === 512 && r.full.metrics.dispatch.count === 512, 'actual Game consumption is not bounded to 512 retained records');
  check(r.firstRun.total === 2, 'reset fixture did not collect a fresh input');
  for (const name of ['reset', 'started', 'restarted', 'offRestart']) {
    const s = r[name];
    check(s.total === 0 && s.retained === 0 && s.unpairedSounds === 0 && s.invalid === 0
      && Object.values(s.metrics).every(m => m.count === 0), `${name}: previous run diagnostics survived clearing`);
  }
  check(r.playingEnabled && r.pausedEnabled && r.countdownEnabled && r.calibrateEnabled && r.resultDisabled && !r.capture
    && r.playingRejected && r.pausedRejected && r.countdownRejected && r.calibrateRejected && r.resultAccepted,
    'diagnostic setter changed a live/calibration run or ignored the result-only next-run setting');
  for (const name of ['paused', 'countdown', 'resumed']) check(JSON.stringify(r[name]) === JSON.stringify(r.beforePause), `${name}: consumed/recorded input during pause or count-in`);
  await prepare(p);
  const loaded = await p.evaluate(async () => {
    const g = window.wmai, f = window.__latencyFixture;
    f.step(0, 'A8');
    const before = g.inputLatency;
    g.state = 'ready'; g.act('latency');
    const wasOpen = g.latencyOpen;
    g.state = 'loading'; // Prevent rAF from rendering the outgoing synthetic chart while loading.
    // Resolve a real fixture chart the same way a deep link would, instead of poking a parser in.
    const song = await g.loadFolder('judgetest');
    await g.play(song, 'builtin:judgetest', new AbortController().signal);
    return { before, wasOpen, snapshot: g.inputLatency, state: g.state, open: g.latencyOpen,
      active: g.activeLatency, judge: g.judge, notes: g.notes.length };
  });
  check(loaded.before.total === 2 && loaded.wasOpen && loaded.notes > 3 && loaded.state === 'ready' && !loaded.open
    && loaded.active === null && loaded.judge === null && loaded.snapshot.total === 0 && loaded.snapshot.retained === 0
    && loaded.snapshot.unpairedSounds === 0, 'real chart adoption did not clear the previous run/report/active sample');
});

test('latency key metrics fit the initial 320x568 report clipping region without scrolling', async p => {
  await open(p); // Ready/default empty data: layout must not depend on manufactured samples.
  const layout = await p.evaluate(() => {
    const body = document.querySelector('.wmai-result-details');
    body.scrollTop = 0;
    const rect = body.getBoundingClientRect();
    const clip = { top: rect.top + body.clientTop, left: rect.left + body.clientLeft,
      bottom: rect.top + body.clientTop + body.clientHeight,
      right: rect.left + body.clientLeft + body.clientWidth };
    const labels = ['入队→帧采样', '事件→音效调用返回'];
    const rows = labels.map(label => {
      const th = [...body.querySelectorAll('tr th')].find(el => el.textContent.trim() === label);
      const row = th?.closest('tr').getBoundingClientRect();
      return { label, rect: row ? { top: row.top, bottom: row.bottom, left: row.left, right: row.right } : null };
    });
    return { scrollTop: body.scrollTop, clip, viewport: { width: innerWidth, height: innerHeight }, rows };
  });
  check(layout.scrollTop === 0 && layout.viewport.width === 320 && layout.viewport.height === 568,
    'first-screen fixture is not an unscrolled 320x568 report');
  check(layout.rows.every(({ rect }) => rect && rect.top >= Math.max(0, layout.clip.top)
    && rect.bottom <= Math.min(layout.viewport.height, layout.clip.bottom)
    && rect.left >= Math.max(0, layout.clip.left) && rect.right <= Math.min(layout.viewport.width, layout.clip.right)),
    `key metric rows are clipped on the initial mobile report screen: ${JSON.stringify(layout)}`);
}, { viewport: { width: 320, height: 568 } });

for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 360 }]) {
  test(`latency card fits ${viewport.width}x${viewport.height} with scrollable body and 44px controls`, async p => {
    for (const state of ['ready', 'result']) {
      if (state === 'result') await p.evaluate(() => {
        const g = window.wmai;
        g.audio.play = async () => {}; g.start(); g.finish();
      });
      await open(p);
      const layout = await p.evaluate(() => {
        const card = document.querySelector('.wmai-card').getBoundingClientRect();
        const body = document.querySelector('.wmai-result-details');
        return { card: { x: card.x, y: card.y, right: card.right, bottom: card.bottom },
          viewport: { width: innerWidth, height: innerHeight }, scrollWidth: document.documentElement.scrollWidth,
          body: body && { width: body.clientWidth, scrollWidth: body.scrollWidth,
            height: body.clientHeight, scrollHeight: body.scrollHeight, overflow: getComputedStyle(body).overflowY },
          tablesFit: [...document.querySelectorAll('.wmai-result-details table, .wmai-latency-table-scroll')]
            .every(el => el.scrollWidth <= el.clientWidth),
          controls: [...document.querySelectorAll('.wmai-card button, .wmai-card input, .wmai-card select')].map(el => {
            const r = el.getBoundingClientRect(); return { width: r.width, height: r.height };
          }) };
      });
      check(layout.card.x >= 0 && layout.card.y >= 0 && layout.card.right <= viewport.width + 1 && layout.card.bottom <= viewport.height + 1
        && layout.scrollWidth === viewport.width, `${state}: latency card overflows viewport`);
      check(layout.tablesFit && layout.body && layout.body.width >= layout.body.scrollWidth && layout.body.height > 0
        && ['auto', 'scroll'].includes(layout.body.overflow), `${state}: details body is not the usable scroll container`);
      check(layout.controls.length >= 2 && layout.controls.every(r => r.width >= 44 && r.height >= 44), `${state}: diagnostic controls are smaller than 44px`);
      await p.locator('[data-act="latencytoggle"]').scrollIntoViewIfNeeded();
      await p.locator('[data-act="latencytoggle"]').tap();
      check(await p.evaluate(() => window.wmai.latencyEnabled), `${state}: mobile toggle is unreachable`);
      await p.locator('[data-act="latencytoggle"]').tap();
      await p.locator('[data-act="latencyclose"]').scrollIntoViewIfNeeded();
      await p.locator('[data-act="latencyclose"]').tap();
      check(await p.evaluate(state => window.wmai.state === state && !window.wmai.latencyOpen, state), `${state}: mobile close is unreachable`);
    }
  }, { viewport });
}
