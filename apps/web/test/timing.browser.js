// Async Playwright page function; run against the dev server on port 3100.
async (page) => {
  const results = [];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const run = async (name, fn, legacy = false) => {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    if (legacy) await ctx.addInitScript(() => { localStorage.setItem('wmai_judgeab', '20,-10'); });
    const p = await ctx.newPage();
    try {
      await p.goto('http://localhost:3100/play/builtin%3Ademo');
      await p.waitForFunction(() => window.wmai?.state === 'ready');
      await fn(p);
      results.push({ name, ok: true });
    } catch (error) { results.push({ name, ok: false, error: error.message }); }
    finally { await ctx.close(); }
  };

  await run('old 0.5ms-step preferences are backed up, reset and flagged for recalibration', async (p) => {
    const value = await p.evaluate(() => ({ tuning: window.wmai.judgeTuning, old: localStorage.getItem('wmai_judgeab'), backup: localStorage.getItem('wmai_judgeab_legacy_backup'), prefs: JSON.parse(localStorage.getItem('wmai_judgeab_v2') || 'null'), text: document.querySelector('.wmai-card').innerText }));
    check(value.old === '20,-10' && value.backup === '20,-10', 'legacy preferences were not preserved');
    check(value.tuning.a === 0 && value.tuning.b === 0 && value.prefs?.needsCalibration, 'old values were silently reinterpreted');
    check(value.text.includes('重新校准'), 'migration warning is missing');
    await p.locator('[data-act="timing"]').tap();
    const bounds = await p.evaluate(() => {
      const card = document.querySelector('.wmai-card').getBoundingClientRect();
      const done = document.querySelector('[data-act="timingclose"]').getBoundingClientRect();
      return { top: card.top, bottom: card.bottom, done: done.bottom, height: innerHeight };
    });
    check(bounds.top >= 0 && bounds.bottom <= bounds.height && bounds.done <= bounds.height, 'mobile migration panel clips its completion actions');
  }, true);

  await run('one tenth of an arcade frame shifts A and B by 1.6667ms, not 0.5ms', async (p) => {
    const value = await p.evaluate(() => {
      const g = window.wmai;
      g.setJudgeAB(0.1, 0.1);
      return { a: g.shiftA, b: g.shiftB, prefs: JSON.parse(localStorage.getItem('wmai_judgeab_v2') || 'null') };
    });
    check(Math.abs(value.a - 1 / 600) < 1e-9 && Math.abs(value.b - 1 / 600) < 1e-9, 'wrong arcade frame conversion');
    check(value.prefs.a === 1 && value.prefs.b === 1, 'new preferences did not persist integer tenths');
  });

  await run('B never shifts the picture or guide; A shifts both by the same arcade-frame amount', async (p) => {
    const samples = await p.evaluate(() => {
      const g = window.wmai;
      const samples = [];
      g.audio.play = async () => {};
      Object.defineProperty(g.audio, 'playing', { configurable: true, get: () => true });
      Object.defineProperty(g.audio, 'currentTime', { configurable: true, get: () => 0.9 });
      Object.defineProperty(g.audio, 'outputTime', { configurable: true, get: () => 100 });
      g.setTimingSounds(true, false);
      let when, visual;
      g.sfx.play = (_sound, time) => { when = time; }; // Actual Web Audio output boundary only.
      g.renderer.renderFrame = (_chart, beat) => { visual = g.diff.timing.toSec(g.diff.timeline.msFromBeat(beat)); };
      for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, -1]]) {
        g.setJudgeAB(a, b);
        g.start();
        g.guide.setEvents([1]);
        g.guide.reset(0);
        g.frame();
        g.state = 'paused';
        samples.push({ a, b, when, visual });
      }
      return samples;
    });
    const close = (x, y) => Math.abs(x - y) < 1e-7;
    check(close(samples[0].when, 100.1) && close(samples[1].when, 100.1), 'B moved the guide sound');
    check(close(samples[0].visual, 0.9) && close(samples[1].visual, 0.9), 'B moved the picture');
    check(close(samples[2].when, 100.1 + 1 / 60) && close(samples[3].when, samples[2].when), 'A did not move guide independently of B');
    check(close(samples[2].visual, 0.9 - 1 / 60) && close(samples[3].visual, samples[2].visual), 'A did not move picture with guide');
  });

  await run('positive A can bring a negative-first guide event after the music start', async (p) => {
    const result = await p.evaluate(async () => {
      const { parseMaidata } = await import('/@fs/home/i/wmai/packages/gameplay/src/chart.ts');
      const g = window.wmai;
      g.set = parseMaidata('&title=Negative first\n&first=-0.01\n&inote_5=(120){4}1,E');
      g.diffIdx = 0;
      g.notes = g.diff.notes;
      g.audio.play = async () => {};
      Object.defineProperty(g.audio, 'playing', { configurable: true, get: () => true });
      Object.defineProperty(g.audio, 'currentTime', { configurable: true, get: () => 0 });
      Object.defineProperty(g.audio, 'outputTime', { configurable: true, get: () => 100 });
      const times = [];
      g.sfx.play = (_sound, when) => { times.push(when); };
      g.setTimingSounds(true, false);
      g.setJudgeAB(2, 0);
      g.start();
      g.frame();
      g.state = 'paused';
      return times;
    });
    check(result.some(t => Math.abs(t - (100 + 2 / 60 - 0.01)) < 1e-7), 'negative-first guide was lost despite its shifted time being after the music start');
  });

  await run('changing live A cancels and retimes queued guide sources; B leaves them intact', async (p) => {
    const value = await p.evaluate(() => {
      const g = window.wmai, times = [];
      let stopped = 0;
      g.audio.play = async () => {};
      Object.defineProperty(g.audio, 'playing', { configurable: true, get: () => true });
      Object.defineProperty(g.audio, 'currentTime', { configurable: true, get: () => 0.9 });
      Object.defineProperty(g.audio, 'outputTime', { configurable: true, get: () => 100 });
      g.sfx.play = (_sound, when) => { times.push(when); return { stop() { stopped++; } }; };
      g.setTimingSounds(true, false);
      g.start();
      g.guide.setEvents([1]);
      g.guide.reset(0);
      g.frame();
      g.setJudgeAB(0, 1);
      const afterB = { stopped, scheduled: times.length };
      g.setJudgeAB(2, 1);
      g.frame();
      g.state = 'paused';
      return { times, stopped, afterB };
    });
    check(value.afterB.stopped === 0 && value.afterB.scheduled === 1, 'changing B disturbed the guide queue');
    check(value.stopped === 1 && value.times.length === 2, 'changing A did not cancel and re-arm the guide');
    check(Math.abs(value.times[1] - value.times[0] - 2 / 60) < 1e-7, 'guide was not retimed by the changed A');
  });

  await run('timing panel separates sound/visual adjustment and guide/hit sound switches', async (p) => {
    await p.locator('[data-act="timing"]').tap({ timeout: 2000 });
    const text = await p.locator('.wmai-card').innerText();
    check(text.includes('A 音押') && text.includes('B 目押'), 'A/B roles are not explained');
    await p.locator('[aria-label="正解音"]').check();
    await p.locator('[aria-label="击打音"]').uncheck();
    const value = await p.evaluate(() => ({ sounds: window.wmai.timingSounds, widths: [...document.querySelectorAll('.wmai-card input[type="checkbox"]')].map(el => ({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height })), width: innerWidth, scroll: document.documentElement.scrollWidth }));
    check(value.sounds.guide === true && value.sounds.hit === false, 'guide and hit sound controls are coupled');
    check(value.widths.every(r => r.w >= 44 && r.h >= 44) && value.width === value.scroll, 'mobile timing controls are too small or overflow');
    await p.keyboard.press('Escape');
    await p.reload();
    await p.waitForFunction(() => window.wmai?.state === 'ready');
    check(await p.evaluate(() => window.wmai.timingSounds.guide && !window.wmai.timingSounds.hit), 'sound preferences were lost on reload');
  });

  await run('pause and exit cancel queued sources, while rewind re-arms guide events', async (p) => {
    const value = await p.evaluate(async () => {
      const g = window.wmai;
      let scheduled = 0, stopped = 0;
      g.audio.play = async () => {};
      Object.defineProperty(g.audio, 'playing', { configurable: true, get: () => true });
      Object.defineProperty(g.audio, 'currentTime', { configurable: true, get: () => 0.9 });
      Object.defineProperty(g.audio, 'outputTime', { configurable: true, get: () => 100 });
      g.sfx.play = () => { scheduled++; return { stop() { stopped++; } }; };
      g.setTimingSounds(true, false);
      g.start();
      g.guide.setEvents([1]); g.guide.reset(0); g.frame();
      g.pause(); g.frame();
      const paused = { scheduled, stopped };
      g.resume(); g.resumeNow(); g.frame();
      const resumed = { scheduled, stopped };
      await g.applyRoute({ name: 'select' });
      return { paused, resumed, exited: { scheduled, stopped } };
    });
    check(value.paused.scheduled === 1 && value.paused.stopped === 1, 'pause did not cancel the queued node');
    check(value.resumed.scheduled === 2 && value.resumed.stopped === 1, 'rewind failed to re-arm the guide');
    check(value.exited.stopped === 2, 'route exit left a queued guide node');
  });

  await run('hit sound off does not disable the independent calibration metronome', async (p) => {
    const sounds = await p.evaluate(() => {
      const g = window.wmai, sounds = [];
      g.setTimingSounds(false, false);
      g.sfx.play = (name) => { sounds.push(name); };
      g.beginCalibration();
      g.calib.next = g.audio.context.currentTime + 0.1;
      g.updateCalibration();
      return sounds;
    });
    check(sounds.includes('tick'), 'gameplay hit-sound switch muted calibration');
  });

  await run('guide plays without input and stops on pause, while hit sounds stay off', async (p) => {
    await p.evaluate(() => {
      const g = window.wmai;
      g.setTimingSounds(true, false);
      window.__guideCalls = [];
      const play = g.sfx.play.bind(g.sfx);
      g.sfx.play = (sound, when, gain) => {
        window.__guideCalls.push({ sound, when, now: g.audio.context.currentTime });
        return play(sound, when, gain);
      };
    });
    await p.locator('[data-act="start"]').tap();
    await p.waitForFunction(() => window.__guideCalls.length >= 2, null, { timeout: 6000 });
    const before = await p.evaluate(() => ({ calls: window.__guideCalls, counts: window.wmai.judge.counts }));
    check(before.calls.every(c => c.sound === 'tick'), 'guide triggered gameplay hit sounds');
    check(before.counts.critical + before.counts.perfect + before.counts.great + before.counts.good === 0, 'test unexpectedly hit notes');
    check(before.calls.some(c => c.when > c.now + 0.01), 'guide is frame-triggered rather than scheduled ahead');
    await p.locator('[data-act="pause"]').tap();
    const count = await p.evaluate(() => window.__guideCalls.length);
    await p.waitForTimeout(350);
    check(await p.evaluate(() => window.__guideCalls.length) === count, 'guide kept scheduling during pause');
  });
  return { passed: results.filter(r => r.ok).length, total: results.length, results };
}
