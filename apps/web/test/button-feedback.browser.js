import { browserTests, check } from './support/browser-tests.ts';

const test = browserTests({ path: '/play/builtin%3Ajudgetest', state: 'ready' });

// Real browser integration. Controlled transport replays below are semantic checks,
// NOT natural latency benchmarks or hardware/acoustic latency measurements.
test('button cue defaults off and its ready setter refreshes the independent Timing checkbox', async p => {
  const api = await p.evaluate(() => {
    const g = window.wmai;
    return { setter: typeof g.setButtonCue, enabled: g.buttonCueEnabled, report: g.buttonCueReport,
      subscribed: g.input.onButtonPress !== null };
  });
  check(api.setter === 'function', 'missing Game.setButtonCue(enabled) integration API');
  check(api.enabled === false, 'button cue must default off');
  check(api.subscribed === false, 'default-off Game subscribed to button notifications');
  check(api.report && typeof api.report === 'object', 'missing Game.buttonCueReport snapshot');
  check(await p.evaluate(() => {
    const card = document.querySelector('.wmai-card');
    const entry = document.querySelector('[data-act="timing"]');
    entry.focus(); window.wmai.setButtonCue(false);
    return card === document.querySelector('.wmai-card') && card.isConnected && document.activeElement === entry;
  }), 'setter rebuilt an unrelated ready card or lost its focus');

  await p.locator('[data-act="timing"]').tap();
  const cue = p.getByRole('checkbox', { name: '即时按键音', exact: true });
  check(await cue.count() === 1, 'missing Timing checkbox aria-label="即时按键音"');
  check(!(await cue.isChecked()), 'Timing checkbox must default unchecked');
  // The double-sound explanation is intentionally hidden while the cue is off.
  const text = await p.locator('.wmai-card').textContent();
  check(text.includes('空按也响') && text.includes('双响'), 'Timing must explain empty presses and double sound');
  await p.evaluate(() => {
    window.__buttonCueWrites = [];
    for (const [proto, names] of [[Storage.prototype, ['setItem', 'removeItem', 'clear']],
      [IDBObjectStore.prototype, ['add', 'put', 'delete', 'clear']]]) {
      for (const name of names) {
        const original = proto[name];
        proto[name] = function (...args) {
          window.__buttonCueWrites.push(name);
          return original.apply(this, args);
        };
      }
    }
  });
  const before = await p.evaluate(() => ({
    sounds: window.wmai.timingSounds, tuning: window.wmai.judgeTuning,
    offset: window.wmai.offset, speed: window.wmai.speed, scene: window.wmai.sceneSettings,
    persisted: Object.entries(localStorage).sort(([a], [b]) => a.localeCompare(b)),
  }));

  await p.evaluate(() => window.wmai.setButtonCue(true));
  check(await p.evaluate(() => window.wmai.buttonCueEnabled === true && window.wmai.state === 'ready'),
    'ready setter did not enable cue without starting play');
  check(await cue.isChecked(), 'setter did not refresh the open Timing checkbox');
  await cue.uncheck();
  check(await p.evaluate(() => window.wmai.buttonCueEnabled === false), 'checkbox did not disable button cue');
  const after = await p.evaluate(() => ({
    sounds: window.wmai.timingSounds, tuning: window.wmai.judgeTuning,
    offset: window.wmai.offset, speed: window.wmai.speed, scene: window.wmai.sceneSettings,
    persisted: Object.entries(localStorage).sort(([a], [b]) => a.localeCompare(b)),
  }));
  check(JSON.stringify(after) === JSON.stringify(before), 'button cue changed original sounds or localStorage');

  await p.evaluate(() => window.wmai.setButtonCue(true));
  check(await p.evaluate(() => window.__buttonCueWrites.length === 0), 'cue wrote localStorage or IndexedDB');
  await p.reload();
  await p.waitForFunction(() => window.wmai?.state === 'ready');
  check(await p.evaluate(() => window.wmai.buttonCueEnabled === false), 'button cue survived reload');
});

const prepare = async (p, options = {}) => {
  // Unlock the real shared Context with user activation, before any controlled transport.
  await p.locator('[data-act="start"]').tap();
  await p.waitForFunction(() => window.wmai.audio.context?.state === 'running');
  await p.evaluate(() => window.wmai.pause());
  await p.evaluate(async ({ controlled = true, chart = '1,E', enabled = true, hit = true, diagnostics = false }) => {
    const { parseMaidata } = await new Function('return import("/@id/@wmai/gameplay")')();
    const g = window.wmai;
    g.audio.stop(); g.state = 'ready';
    g.set = parseMaidata(`&title=Button cue integration · synthetic software input\n&wholebpm=120\n&inote_5=(120){4}${chart}`);
    g.diffIdx = 0; g.notes = g.diff.notes;
    g.setTimingSounds(false, hit);
    g.setButtonCue(enabled); g.setLatencyDiagnostics(diagnostics);
    const f = window.__bf = { raw: 0, starts: [], stops: [], presses: [], advances: [], notifications: [], frames: 0 };
    f.assert = (ok, message) => { if (!ok) throw new Error(message); };
    f.isCue = node => node.buffer?.duration >= 0.010 && node.buffer?.duration <= 0.014;
    f.isTap = node => Math.abs((node.buffer?.duration || 0) - 0.09) < 0.001;
    const start = AudioBufferSourceNode.prototype.start, stop = AudioBufferSourceNode.prototype.stop;
    const connect = AudioNode.prototype.connect;
    const outputs = new WeakMap();
    AudioNode.prototype.connect = function (...args) {
      if (this instanceof AudioBufferSourceNode) outputs.set(this, args[0]);
      return connect.apply(this, args);
    };
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (f.throwNativeCue && f.isCue(this)) throw new Error('fixture native cue start failure');
      const result = start.apply(this, args); // Always native, except the explicit failure case.
      f.starts.push({ node: this, cue: f.isCue(this), tap: f.isTap(this), at: performance.now(),
        duration: this.buffer?.duration, out: outputs.get(this), state: this.context.state, args });
      return result;
    };
    AudioBufferSourceNode.prototype.stop = function (...args) {
      f.stops.push(this);
      return stop.apply(this, args);
    };
    const notify = g.input.onButtonPress;
    if (notify) g.input.onButtonPress = function (press) {
      f.notifications.push({ ...press, buttons: g.input.buttonQueue.length, areas: g.input.areaQueue.length });
      return notify.call(this, press);
    }; // Do not subscribe a spy on the default-off hot path.
    f.key = (code, down = true, stamp) => {
      const event = new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true });
      if (stamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: stamp });
      window.dispatchEvent(event);
      return event.timeStamp;
    };
    f.panel = (area, stamp = performance.now()) => { g.input.panelDown(area, stamp); g.input.panelUp(area); };
    if (controlled) {
      // Music only is stopped/stubbed. Input queues, Judge, its advance and native SFX remain real.
      g.audio.play = async () => {};
      Object.defineProperty(g.audio, 'currentTime', { configurable: true, get: () => f.raw });
    }
    g.start();
    if (controlled) g.state = 'paused'; // No real rAF can interleave with a synchronous replay.
    const judge = g.judge;
    for (const name of ['pressButton', 'pressArea', 'advance']) {
      const original = judge[name];
      judge[name] = function (...args) {
        (name === 'advance' ? f.advances : f.presses).push({ method: name, args, at: performance.now() });
        return original.apply(this, args);
      };
    }
    f.frame = raw => {
      f.raw = raw; f.frames++;
      try { g.state = 'playing'; g.frame(); } finally { g.state = 'paused'; }
    };
    f.cues = () => f.starts.filter(x => x.cue);
    f.taps = () => f.starts.filter(x => x.tap);
    f.score = () => ({ counts: { ...judge.counts }, dx: judge.dxScore, combo: judge.bestCombo, currentCombo: judge.currentCombo,
      achievement: judge.achievement(), clear: judge.clearType(), timing: judge.timing.byKind(), summary: judge.timing.summary() });
  }, options);
};

test('native 12ms cue starts before keydown returns; empty press leaves score and queues for the next real RAF', async p => {
  await prepare(p, { controlled: false, chart: ',,1,,,,E', diagnostics: true });
  // Natural AudioEngine clock + Game's existing RAF loop; no manual step/currentTime stub.
  await p.waitForFunction(() => window.wmai.audio.currentTime >= 0.96);
  const immediate = await p.evaluate(() => {
    const g = window.wmai, f = window.__bf;
    f.assert(g.audio.currentTime < 1.14, 'natural input missed the chart window');
    const before = JSON.stringify(f.score()), advanced = f.advances.length, calls = f.presses.length;
    const emptyAt = f.key('KeyQ');
    const emptyReturn = performance.now();
    f.assert(JSON.stringify(f.score()) === before, 'empty key mutated score synchronously');
    f.assert(f.cues().length === 1 && f.cues()[0].at <= emptyReturn, 'empty key did not start native cue before dispatch returned');
    const matchedAt = f.key('KeyW');
    const matchedReturn = performance.now();
    f.assert(f.cues().length === 2 && f.cues()[1].at <= matchedReturn, 'matched key cue was deferred');
    f.assert(f.presses.length === calls && f.advances.length === advanced && f.taps().length === 0
      && JSON.stringify(f.score()) === before, 'cue changed score / consumed or advanced Judge / played original tap before RAF');
    f.assert(g.input.buttonQueue.length === 2 && g.input.areaQueue.length === 4, 'cue flushed original queues');
    f.assert(g.inputLatency.total === 0 && g.activeLatency === null, 'cue polluted inputLatency');
    f.assert(f.notifications.every(n => n.buttons > 0 && n.areas > 0), 'callback ran before queue push');
    f.assert(f.cues().every(x => x.state === 'running' && x.out === g.audio.output
      && x.node.buffer !== g.sfx.buffers.get('tap')), 'cue did not use independent PCM on shared master');
    return { emptyAt, matchedAt, matchedReturn, before };
  });
  await p.waitForFunction(() => window.__bf.taps().length === 1);
  const after = await p.evaluate(() => {
    const g = window.wmai, f = window.__bf;
    f.key('KeyQ', false); f.key('KeyW', false);
    return { taps: f.taps().map(x => ({ at: x.at, duration: x.duration })), score: f.score(),
      cues: g.buttonCueReport, latency: g.inputLatency, presses: f.presses, frameAt: g.lastFrame };
  });
  check(after.taps.length === 1 && after.taps[0].at >= immediate.matchedReturn, 'old 90ms tap did not wait for RAF');
  check(after.score.combo === 1 && after.score.dx > 0 && after.cues.scheduled === 2, 'empty/matched inputs lost independent outcomes');
  check(after.latency.total === 6 && after.latency.metrics.soundCall.count === 1, 'cue was counted as judgment sound');
  for (const [button] of [[8, immediate.emptyAt], [1, immediate.matchedAt]]) {
    const press = after.presses.find(x => x.method === 'pressButton' && x.args[0] === button);
    check(!!press && Number.isFinite(press.args[1]), `lost original button ${button} dispatch`);
    // Natural transport may advance another frame after this observation; formula is checked exactly in replay below.
  }
});

test('fresh keyboard/pointer/serial sources overlap without throttling or derived-lane double cues', async p => {
  await prepare(p);
  await p.evaluate(async () => {
    const { areaCenter } = await new Function('return import("/@id/@wmai/gameplay")')();
    const g = window.wmai, f = window.__bf, i = g.input;
    const r = g.canvas.getBoundingClientRect();
    const pointer = (type, area, pointerId) => {
      const pos = areaCenter(area, g.layout());
      g.canvas.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: 'touch', bubbles: true, cancelable: true,
        clientX: r.left + pos.x, clientY: r.top + pos.y }));
    };
    g.state = 'playing';
    f.key('KeyW'); f.key('KeyW'); // OS repeat / same held key is not a new logical button.
    pointer('pointerdown', 'A1', 71); // Independent source on the same button must overlap.
    i.panelDown('A1', performance.now()); i.panelDown('A1', performance.now());
    f.assert(f.cues().length === 3, 'independent same-button sources were deduplicated or panel repeat doubled');
    f.assert(f.notifications.map(n => n.source).join() === 'keyboard,pointer,serial', 'wrong input source provenance');
    const before = f.cues().length;
    pointer('pointermove', 'A2', 71); pointer('pointermove', 'B3', 71);
    pointer('pointerdown', 'B4', 72); pointer('pointermove', 'A4', 72);
    i.panelDown('B2', performance.now()); i.panelUp('B2');
    i.panelButtons = false; f.panel('A5'); i.panelButtons = true;
    f.assert(f.cues().length === before, 'move/inner sensor/panelButtons=false emitted a button cue');
    i.panelUp('A1'); i.panelUp('A1');
    pointer('pointerup', 'B3', 71); pointer('pointerup', 'A4', 72); f.key('KeyW', false);
    for (let n = 0; n < 32; n++) { f.key('KeyW'); f.key('KeyW', false); }
    f.assert(f.cues().length === 35 && g.buttonCueReport.scheduled === 35, 'real rapid presses were swallowed');
    f.assert(new Set(f.cues().map(x => x.node)).size === 35, 'overlapping inputs reused a native one-shot');
    f.assert(f.advances.length === 0 && f.presses.length === 0 && g.input.buttonQueue.length === 35,
      'source callback consumed queue/advanced Judge');
    f.assert(g.inputLatency.total === 0, 'source callback polluted diagnostics');
    g.state = 'paused';
  });
});

test('raw eventAt invalidity never uses grading fallback; snapshots remain independent and bounded', async p => {
  await prepare(p);
  await p.evaluate(() => {
    const g = window.wmai, f = window.__bf;
    g.state = 'playing';
    for (const stamp of [0, NaN, -1, Infinity]) { f.key('KeyW', true, stamp); f.key('KeyW', false); }
    const first = g.buttonCueReport;
    f.assert(first.scheduled === 4 && first.invalidEventTimestamps === 4 && first.eventToReturn.count === 0
      && first.call.count === 4, 'raw invalid DOM eventAt was replaced by grading fallback');
    f.assert(f.notifications.every(n => Number.isNaN(n.eventAt)), 'callback exposed fallback at as eventAt');
    f.assert(Number.isFinite(g.input.buttonQueue[0].at) && g.input.buttonQueue[0].at > 0,
      'cue diagnostics changed legacy zero timestamp grading fallback');
    first.total = 999; first.call.count = 999;
    f.assert(g.buttonCueReport.total === 4 && g.buttonCueReport.call.count === 4, 'report is not an independent snapshot');
    for (let n = 0; n < 513; n++) f.panel('A8', performance.now());
    const s = g.buttonCueReport;
    f.assert(s.total === 517 && s.scheduled === 517 && s.retained === 512 && s.call.count === 512
      && s.eventToReturn.count === 512, 'integration did not retain only latest 512 successful calls');
    f.assert(g.inputLatency.total === 0 && g.activeLatency === null, 'cue-only observations polluted latency recorder');
    g.state = 'ready'; g.start(); g.state = 'paused';
    f.assert(g.buttonCueReport.total === 0 && g.buttonCueReport.retained === 0, 'new start retained cue observations');
  });
});

test('ready/result/paused/countdown and suspended/hidden input is dropped, never resumed or replayed', async p => {
  await prepare(p);
  await p.evaluate(async () => {
    const g = window.wmai, f = window.__bf, ctx = g.audio.context;
    for (const state of ['ready', 'result', 'paused', 'countdown']) {
      g.state = state; f.panel('A8');
      const allowed = state === 'ready' || state === 'result';
      f.assert(g.setButtonCue(true) === allowed, `setter state contract: ${state}`);
    }
    f.assert(f.cues().length === 0 && g.buttonCueReport.total === 0, 'inactive states scheduled cue');
    g.state = 'playing';
    f.assert(g.setButtonCue(false) === false && g.buttonCueEnabled, 'playing setter changed preference');
    await ctx.suspend();
    const resume = ctx.resume; let resumes = 0;
    ctx.resume = function (...args) { resumes++; return resume.apply(this, args); };
    f.panel('A8');
    f.assert(resumes === 0 && ctx.state === 'suspended' && f.cues().length === 0, 'suspended input resumed context or scheduled cue');
    await resume.call(ctx);
    await new Promise(resolve => setTimeout(resolve, 35));
    f.assert(f.cues().length === 0, 'suspended/inactive inputs were replayed on resume');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange')); f.panel('A8');
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
    f.assert(f.cues().length === 0 && g.buttonCueReport.dropped === 2, 'hidden input was not dropped');
    // Real resumeNow flushes inactive queues; it must not create delayed cue playback.
    g.resumeNow();
    f.assert(f.cues().length === 0 && g.input.buttonQueue.length === 0, 'resume replayed inactive queue');
    f.panel('A8');
    f.assert(f.cues().length === 1 && resumes === 0, 'fresh running input failed after dropped inputs');
    ctx.resume = resume; g.state = 'paused';
  });
});

// Same chart, input timestamps, frame times and real Judge.advance in both runs.
// Never pre-advance on enqueue: each advance below comes solely from the original Game.frame.
test('cue on/off preserves exact timestamps, counts/DX/combo/timing and real long hold/slide progression', async p => {
  await prepare(p, { chart: '1h[1:1]/2-4[4:1],,,,,,,,,3,4b,E' });
  const runs = await p.evaluate(() => {
    const g = window.wmai, f = window.__bf, results = [];
    const originalNow = Object.getOwnPropertyDescriptor(performance, 'now');
    let clock = 10000;
    Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
    try {
      for (const enabled of [false, true]) {
        g.state = 'ready'; g.setButtonCue(enabled); g.setJudgeAB(0.3, -0.2); g.offset = 0.021;
        g.start(); g.state = 'paused';
        const judge = g.judge, events = [], advances = [], judgments = [];
        for (const method of ['pressButton', 'pressArea', 'advance']) {
          const original = judge[method];
          judge[method] = function (...args) {
            (method === 'advance' ? advances : events).push({ method, args });
            return original.apply(this, args);
          };
        }
        const hook = judge.hooks.onJudgment;
        judge.hooks.onJudgment = function (...args) { judgments.push({ kind: args[0].kind, grade: args[1] }); return hook.apply(this, args); };
        const hold = g.notes.find(n => n.kind === 'hold'), slideIdx = g.notes.findIndex(n => n.kind === 'slide');
        const slide = g.notes[slideIdx], taps = g.notes.filter(n => n.kind === 'tap');
        f.assert(hold.duration >= 2 && !!slide && taps.length === 2, 'long hold/slide fixture malformed');
        const base = g.offset + g.shiftA + g.shiftB;
        const tick = (t, action) => {
          clock = 10000 + (t + 1) * 1000;
          if (action) { g.state = 'playing'; action(); g.state = 'paused'; }
          f.frame(t + base);
        };
        tick(-0.2); // Normal previous frame spawns notes, not an enqueue-time advance.
        const seq = judge.traceAreas(slideIdx);
        f.assert(seq.length >= 2, 'actual Judge slide trace missing');
        tick(0, () => { g.input.panelDown('A1', clock); f.panel('A2', clock); });
        f.assert(judgments.every(x => x.kind !== 'hold'), 'hold settled at head');
        for (let n = 1; n <= 42; n++) {
          const t = n * 0.05;
          tick(t, () => {
            // Trace the actual geometry during its live window, retaining the long hold.
            const index = n - 10;
            if (index >= 0 && index < seq.length) f.panel(seq[index], clock);
          });
        }
        g.input.panelUp('A1');
        for (const [index, note] of taps.entries()) {
          const t = note.time + [0.025, 0.05][index];
          tick(t - 0.1);
          tick(t, () => f.panel(`A${note.button}`, clock - 7));
          const last = events.filter(x => x.method === 'pressButton').at(-1);
          f.assert(Math.abs(last.args[1] - (t + g.shiftB - 0.007)) < 1e-9, 'legacy frame/event timestamp formula changed');
        }
        tick(8);
        f.assert(advances.length === 49, `unexpected extra/missing Judge.advance: ${advances.length}`);
        f.assert(judgments.some(x => x.kind === 'hold' && x.grade === 'critical')
          && judgments.some(x => x.kind === 'slide' && x.grade !== 'miss'), 'hold body/slide did not actually settle successfully');
        results.push({ score: { counts: { ...judge.counts }, dx: judge.dxScore, combo: judge.bestCombo, currentCombo: judge.currentCombo,
          achievement: judge.achievement(), clear: judge.clearType(), timing: judge.timing.byKind(), summary: judge.timing.summary() },
          events, advances, judgments, cue: g.buttonCueReport, latency: g.inputLatency });
      }
      return results;
    } finally {
      g.state = 'paused';
      if (originalNow) Object.defineProperty(performance, 'now', originalNow); else delete performance.now;
    }
  });
  const [off, on] = runs;
  check(off.score.counts.critical === 3 && off.score.counts.perfect === 1 && off.score.counts.great === 1
    && off.score.counts.miss === 0 && off.score.combo === 5 && off.score.currentCombo === 5,
    `replay did not exercise successful hold/slide plus distinct tap grades: ${JSON.stringify(off.score)}`);
  check(off.cue.total === 0 && on.cue.scheduled > 0, 'replay did not actually exercise cue on/off');
  check(off.latency.total === 0 && on.latency.total === 0, 'cue altered diagnostics default');
  check(JSON.stringify({ ...off, cue: null }) === JSON.stringify({ ...on, cue: null }), 'cue changed original grades, rules, timestamp dispatch or advance timeline');
});

test('hit sound and cue remain independent; mute shares master; cue errors cannot interrupt original judging', async p => {
  await prepare(p, { diagnostics: true });
  await p.evaluate(() => {
    const g = window.wmai, f = window.__bf;
    for (const scenario of ['off-hit', 'on-hit', 'cue-only', 'muted', 'native-throw', 'bank-throw']) {
      g.state = 'ready'; g.setButtonCue(scenario !== 'off-hit'); g.setTimingSounds(false, scenario !== 'cue-only');
      g.start(); g.state = 'paused'; f.frame(-0.1);
      const cueBefore = f.cues().length, tapBefore = f.taps().length;
      const play = g.buttonCue.play;
      if (scenario === 'bank-throw') g.buttonCue.play = () => { throw new Error('fixture integration boundary failure'); };
      f.throwNativeCue = scenario === 'native-throw';
      g.audio.volume = scenario === 'muted' ? 0 : 1;
      try {
        g.state = 'playing'; f.panel('A1');
        f.assert(g.input.buttonQueue.length === 1 && g.input.areaQueue.length === 1, `${scenario}: cue error interrupted queue`);
        f.assert(g.judge.bestCombo === 0, `${scenario}: early Judge dispatch`);
        f.frame(0.01);
        f.assert(g.judge.bestCombo === 1 && g.judge.dxScore > 0, `${scenario}: original Judge failed`);
        const expectCue = ['on-hit', 'cue-only', 'muted'].includes(scenario);
        f.assert(f.cues().length - cueBefore === Number(expectCue), `${scenario}: wrong native cue count`);
        f.assert(f.taps().length - tapBefore === Number(scenario !== 'cue-only'), `${scenario}: original tap coupled to cue`);
        if (scenario === 'muted') f.assert(g.audio.volume === 0 && f.cues().at(-1).out === g.audio.output
          && f.taps().at(-1).out === g.audio.output && g.audio.output.gain.value === 0, 'master mute bypassed');
        if (scenario.endsWith('throw')) f.assert(g.buttonCueReport.failed === 1 && g.buttonCueReport.scheduled === 0,
          `${scenario}: failure reported as successful cue`);
        f.assert(g.inputLatency.total === 2 && g.inputLatency.metrics.soundCall.count === Number(scenario !== 'cue-only'),
          `${scenario}: cue failure/mute polluted original input/sound metrics`);
      } finally { g.buttonCue.play = play; f.throwNativeCue = false; g.audio.volume = 1; g.state = 'paused'; }
    }
  });
});

test('default off and disable preserve trusted keyboard queues and original score without cue work', async p => {
  await prepare(p, { enabled: false });
  await p.evaluate(() => {
    const g = window.wmai, f = window.__bf;
    f.cueCalls = 0; f.recordCalls = 0;
    const play = g.playButtonCue, record = g.cueStats.record;
    g.playButtonCue = function (...args) { f.cueCalls++; return play.apply(this, args); };
    g.cueStats.record = function (...args) { f.recordCalls++; return record.apply(this, args); };
    // Runs after InputManager's real handler, before Playwright's keydown has returned.
    window.addEventListener('keydown', e => {
      if (e.code !== 'KeyW') return;
      f.trusted = { trusted: e.isTrusted, buttons: g.input.buttonQueue.map(x => ({ ...x })),
        areas: g.input.areaQueue.map(x => ({ ...x })), at: e.timeStamp, returnedAt: performance.now(),
        combo: g.judge.bestCombo };
      g.state = 'paused'; // Keep the genuine queue for one deterministic Game.frame below.
    });
  });
  for (const enabled of [false, true, false]) {
    await p.evaluate(enabled => {
      const g = window.wmai, f = window.__bf;
      g.state = 'ready'; g.setButtonCue(enabled); g.start(); g.state = 'paused';
      f.frame(-0.1);
      f.before = { starts: f.cues().length, calls: f.cueCalls, records: f.recordCalls, taps: f.taps().length };
      g.state = 'playing';
    }, enabled);
    await p.keyboard.down('w');
    await p.evaluate(enabled => {
      const g = window.wmai, f = window.__bf, event = f.trusted;
      f.assert(event.trusted && event.buttons.length === 1 && event.areas.length === 2 && event.combo === 0,
        'trusted keyboard handler did not leave the original queues/score intact');
      f.assert([...event.buttons, ...event.areas].every(x => x.at === event.at && x.timing === undefined),
        'default-off diagnostic path changed timestamps or added timing metadata');
      f.assert(f.cues().length - f.before.starts === Number(enabled), 'disable/default-off still started a native cue');
      if (enabled) f.assert(f.cues().at(-1).at <= event.returnedAt, 'trusted key cue deferred past handler return');
      else f.assert(f.cueCalls === f.before.calls && f.recordCalls === f.before.records,
        'off hot path still called Game cue/statistics work');
      f.frame(0.01);
      f.assert(g.judge.bestCombo === 1 && g.judge.dxScore > 0 && f.taps().length === f.before.taps + 1,
        'disable/default-off blocked original trusted-key judgment or tap');
      f.assert(g.input.buttonQueue.length === 0 && g.input.areaQueue.length === 0, 'normal frame did not consume old queues');
    }, enabled);
    await p.keyboard.up('w');
  }
});

test('Game lifecycle stops only cue sources; new chart resets stats; cleanup failure cannot block pause', async p => {
  await prepare(p);
  await p.evaluate(async () => {
    const g = window.wmai, f = window.__bf, ctx = g.audio.context;
    const arm = () => {
      g.state = 'ready'; g.setButtonCue(true); g.start();
      g.state = 'playing'; f.panel('A8');
      const cue = f.cues().at(-1).node;
      // Native original SFX deliberately scheduled beyond this test, not a fake bank.
      const old = g.sfx.play('tap', ctx.currentTime + 30);
      f.assert(old instanceof AudioBufferSourceNode && !f.stops.includes(cue), 'lifecycle fixture did not arm real sources');
      return { cue, old };
    };
    const clean = (sources, label) => {
      f.assert(f.stops.includes(sources.cue), `${label}: Game failed to stop its active native cue`);
      f.assert(!f.stops.includes(sources.old), `${label}: cue cleanup stopped unrelated SoundBank source`);
      g.state = 'paused';
    };
    for (const action of ['pause', 'resume', 'start', 'calibrate', 'disable', 'hidden']) {
      const sources = arm();
      if (action === 'calibrate') g.beginCalibration();
      else if (action === 'disable') { g.state = 'ready'; g.setButtonCue(false); }
      else if (action === 'hidden') {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState;
      } else g[action]();
      clean(sources, action);
    }
    let sources = arm();
    // The actual borrowed Context statechange, not a fabricated bank method call.
    g.state = 'paused'; await ctx.suspend();
    await new Promise(resolve => setTimeout(resolve, 0));
    clean(sources, 'statechange'); await ctx.resume();
    sources = arm();
    const leaving = g.applyRoute({ name: 'select' });
    clean(sources, 'route leave'); await leaving;
    sources = arm();
    // `prepare()` swapped in a synthetic chart under the *same* id, so a same-id deep link would
    // short-circuit and keep the run in memory; a distinct id forces the real load path.
    g.entryId = 'builtin:judgetest#synthetic';
    const loading = g.applyRoute({ name: 'play', id: 'builtin:judgetest' });
    clean(sources, 'new chart'); await loading;
    f.assert(g.state === 'ready' && g.buttonCueReport.total === 0,
      `adopting new chart: state=${g.state} id=${g.entryId} total=${g.buttonCueReport.total} error=${g.loadError}`);
    sources = arm();
    const quit = g.quit;
    // Use the real quit path, but keep its router callback synchronous for source inspection.
    const go = g.go;
    try {
      g.go = () => {};
      quit.call(g); clean(sources, 'quit');
    } finally { g.go = go; }
    sources = arm();
    const stop = g.buttonCue.stop;
    try {
      g.buttonCue.stop = () => { throw new Error('fixture cleanup failure'); };
      g.pause();
      f.assert(g.state === 'paused', 'optional cue cleanup exception blocked original pause');
      f.assert(g.input.buttonQueue.length > 0, 'cleanup exception lost the original input queue');
    } finally { g.buttonCue.stop = stop; stop.call(g.buttonCue); }
    // Finish last: it schedules a real React result navigation. Do not race that
    // route effect against the explicit new-chart load earlier in this test.
    sources = arm(); g.finish(); clean(sources, 'finish');
  });
});

test('review P2: changing cue on an open calibration result immediately blocks stale advice without changing runSettings', async p => {
  await prepare(p, { enabled: false, chart: Array.from({ length: 32 }, (_, n) => String(n % 8 + 1)).join(',') + ',E' });
  await p.evaluate(() => {
    const g = window.wmai, f = window.__bf;
    g.state = 'ready'; g.start('rhythm'); g.state = 'paused';
    // Real Game.frame spawns/advances the real Judge; only music time is controlled.
    f.frame(-0.1);
    for (const note of g.notes) {
      f.frame(note.time - 0.05);
      g.state = 'playing'; f.panel(`A${note.button}`); g.state = 'paused';
      f.frame(note.time + 0.01);
    }
    f.frame(g.notes.at(-1).time + 1);
    f.assert(g.judge.bestCombo === 32 && f.taps().length === 32, 'review P2 fixture did not complete real native-sounding trial');
    g.finish();
  });
  await p.waitForFunction(() => window.wmai.state === 'result');
  await p.locator('[data-act="calibrationguide"]').scrollIntoViewIfNeeded();
  await p.locator('[data-act="calibrationguide"]').tap();
  check(await p.locator('.wmai-cal-guide-candidate').count() === 1, 'review P2 requires an initially usable calibration candidate');
  const result = await p.evaluate(async () => {
    const { calibrationAdvice } = await new Function('return import("/src/calibration-advice.ts")')();
    const g = window.wmai, settings = g.runSettings, report = g.resultTiming;
    const before = JSON.stringify({ settings, report });
    const accepted = g.setButtonCue(true);
    return { accepted, panel: g.resultPanel, state: g.state,
      sameSettings: settings === g.runSettings && before === JSON.stringify({ settings: g.runSettings, report: g.resultTiming }),
      advice: calibrationAdvice(g.resultTiming, g.currentRunSettings()),
      candidates: document.querySelectorAll('.wmai-cal-guide-candidate').length,
      text: document.querySelector('.wmai-card').innerText };
  });
  check(result.accepted && result.panel === 'calibration' && result.state === 'result', 'review P2 setter did not accept result state');
  check(result.sameSettings, 'review P2 cue toggle rewrote frozen runSettings or finished report');
  check(result.advice.status === 'blocked' && result.advice.reasons.includes('current-settings-changed'),
    'review P2 model did not reject a changed current baseline');
  check(result.candidates === 0 && result.text.includes('当前设置与开局不同'),
    'review P2: setButtonCue left stale usable calibration advice visible instead of current-settings-changed');
});

test('review P3: openFiles immediately native-stops a just-started 12ms cue, not merely the old music source', async p => {
  await prepare(p, { controlled: false, chart: ',,,,,,,,,1,E' });
  await p.evaluate(() => {
    const g = window.wmai, f = window.__bf;
    // A real File with an accepted extension. Gate only its bytes: inspect the
    // synchronous importing transition, before archive decoding/storage can run.
    const file = new File([new Uint8Array(0)], 'review-cue.zip', { type: 'application/zip' });
    Object.defineProperty(file, 'arrayBuffer', { value: () => new Promise(() => {}) });
    const music = g.audio.source;
    f.assert(g.state === 'playing' && music instanceof AudioBufferSourceNode,
      'review P3 fixture needs a real playing native music source');
    f.key('KeyQ');
    const cue = f.cues().at(-1);
    f.assert(cue?.node instanceof AudioBufferSourceNode && cue.state === 'running'
      && cue.duration >= 0.010 && cue.duration <= 0.014 && cue.node !== music
      && !f.stops.includes(cue.node), 'review P3 fixture did not just native-start an independent 12ms cue');
    // No await/rAF between keydown, import, and stop inspection.
    void g.openFiles([file]);
    f.assert(g.state === 'importing', 'review P3 valid extension did not enter import');
    f.assert(f.stops.includes(music), 'review P3 original music stop was not observed');
    f.assert(f.stops.includes(cue.node),
      'review P3: openFiles stopped old music but never called native stop on the just-started 12ms cue');
  });
});

for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 360 }]) {
  test(`Timing cue focus/scroll, warning and 44px actions at ${viewport.width}x${viewport.height}`, async p => {
    await p.locator('[data-act="timing"]').tap();
    const cue = p.getByRole('checkbox', { name: '即时按键音', exact: true });
    await cue.scrollIntoViewIfNeeded(); await cue.focus();
    await p.evaluate(() => {
      const g = window.wmai, control = document.querySelector('[aria-label="即时按键音"]');
      const card = control.closest('.wmai-card'), body = document.querySelector('.wmai-timing');
      const nodes = [card, body, ...document.querySelectorAll('.wmai-card *')].filter(el => el.scrollHeight > el.clientHeight);
      window.__cueUI = { card, control, body, nodes, scrolls: nodes.map(el => el.scrollTop) };
      g.setButtonCue(true);
    });
    check(await cue.isChecked(), 'setter did not synchronize checkbox');
    check(await p.locator('[data-button-cue-warning]').isVisible(), 'cue+hit double-sound warning hidden');
    const stable = await p.evaluate(() => {
      const f = window.__cueUI;
      return f.card.isConnected && document.querySelector('[aria-label="即时按键音"]') === f.control
        && document.activeElement === f.control && f.scrolls.some(top => top > 0)
        && f.nodes.every((el, i) => el.scrollTop === f.scrolls[i]);
    });
    check(stable, 'setter rebuilt Timing card or lost focus/scroll');
    await p.getByRole('checkbox', { name: '击打音', exact: true }).uncheck();
    check(!(await p.locator('[data-button-cue-warning]').isVisible()) && await cue.isChecked(), 'hit toggle failed warning sync or disabled cue');
    await p.getByRole('checkbox', { name: '正解音', exact: true }).check();
    check(await cue.isChecked(), 'guide toggle coupled cue');
    await p.getByRole('checkbox', { name: '击打音', exact: true }).check();
    await p.locator('[data-button-cue-warning]').scrollIntoViewIfNeeded();
    check(await p.locator('[data-button-cue-warning]').isVisible(), 'warning is not scroll-accessible');
    const geometry = await p.evaluate(() => {
      const warning = document.querySelector('[data-button-cue-warning]').getBoundingClientRect();
      const card = document.querySelector('.wmai-card').getBoundingClientRect();
      const controls = [...document.querySelectorAll('.wmai-card button, .wmai-card input[type="checkbox"], .wmai-actions button')];
      return { warning: warning.top >= 0 && warning.bottom <= innerHeight,
        card: { top: card.top, bottom: card.bottom, height: innerHeight },
        controls: controls.map(el => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height }; }),
        overflow: document.documentElement.scrollWidth > innerWidth };
    });
    check(geometry.card.top >= 0 && geometry.card.bottom <= geometry.card.height,
      `Timing card overflows viewport with original header: ${JSON.stringify(geometry.card)}`);
    check(geometry.warning && !geometry.overflow && geometry.controls.length > 3
      && geometry.controls.every(r => r.w >= 44 && r.h >= 44), `clipped warning / small controls: ${JSON.stringify(geometry)}`);
    await cue.uncheck();
    check(!(await p.locator('[data-button-cue-warning]').isVisible()), 'cue off left double-sound warning visible');
    await p.locator('[data-act="timingclose"]').scrollIntoViewIfNeeded();
    await p.locator('[data-act="timingclose"]').tap();
    check(await p.evaluate(() => !window.wmai.timingOpen && window.wmai.state === 'ready'), 'Timing close action is not accessible');
  }, { viewport });
}

