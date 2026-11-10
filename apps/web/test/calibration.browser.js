// Async Playwright page function, against the dev server on port 3100.
async (page) => {
  const results = [];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const run = async (name, fn, viewport = { width: 390, height: 844 }) => {
    const ctx = await page.context().browser().newContext({ viewport, hasTouch: true, isMobile: true });
    const p = await ctx.newPage(), errors = [];
    p.on('pageerror', error => errors.push(error.message));
    try {
      await p.goto('http://localhost:3100/play/builtin%3Ademo');
      await p.waitForFunction(() => window.wmai?.state === 'ready');
      await p.evaluate(async () => {
        const { parseMaidata } = await import('/@fs/home/i/wmai/packages/gameplay/src/chart.ts');
        const g = window.wmai;
        g.set = parseMaidata('&title=Calibration Test · 合成输入验收\n&wholebpm=120\n&inote_5=(120){4}'
          + Array.from({ length: 64 }, (_, i) => String(i % 8 + 1)).join(',') + ',E');
        g.diffIdx = 0; g.notes = g.diff.notes;
        g.audio.play = async () => {};
        g.setTimingSounds(false, false); g.setJudgeAB(0.3, -0.2);
      });
      await fn(p);
      check(errors.length === 0, errors.join('; '));
      results.push({ name, ok: true });
    } catch (error) { results.push({ name, ok: false, error: error.message }); }
    finally { await ctx.close(); }
  };
  const settings = p => p.evaluate(() => ({
    ab: window.wmai.judgeTuning, offset: window.wmai.offset,
    speed: window.wmai.speed, sounds: window.wmai.timingSounds,
    persisted: ['wmai_judgeab_v2', 'wmai_offset', 'wmai_speed', 'wmai_scene'].map(key => localStorage.getItem(key)),
  }));
  const open = async p => {
    check(await p.locator('[data-act="calibrationguide"]').count() === 1, 'missing calibration guide entry');
    await p.locator('[data-act="calibrationguide"]').scrollIntoViewIfNeeded();
    await p.locator('[data-act="calibrationguide"]').tap();
    check(await p.locator('.wmai-card h1').innerText() === '校准向导', 'guide did not open');
  };
  const startTrial = async (p, goal) => {
    await open(p);
    const action = goal === 'rhythm' ? 'trialrhythm' : 'trialvisual';
    await p.locator(`[data-act="${action}"]`).scrollIntoViewIfNeeded();
    await p.locator(`[data-act="${action}"]`).tap();
    check(await p.evaluate(() => window.wmai.state) === 'playing', 'trial did not start');
    check(await p.evaluate(() => window.wmai.runSettings.calibrationGoal) === goal, 'purpose was not captured before input');
  };
  const finish = async (p, delta = 0.01, misses = 0) => {
    await p.evaluate(({ delta, misses }) => {
      const g = window.wmai;
      for (const [i, n] of g.notes.entries()) {
        const at = n.time + g.shiftB + delta;
        g.judge.advance(at, 0);
        if (i >= misses) g.judge.pressButton(n.button, at);
      }
      const last = Math.max(...g.notes.map(n => n.time));
      g.judge.advance(last + g.shiftB + 1, 0);
      g.finish();
    }, { delta, misses });
    await p.waitForFunction(() => window.wmai.state === 'result');
  };

  await run('opening and keyboard navigation never start a trial or rewrite settings', async p => {
    const before = await settings(p);
    await open(p);
    for (const key of ['Space', 'ArrowRight', 'Minus', 'KeyK']) await p.keyboard.press(key);
    check(await p.evaluate(() => window.wmai.state) === 'ready', 'guide leaked a start/calibration shortcut');
    check(JSON.stringify(before) === JSON.stringify(await settings(p)), 'opening the guide rewrote preferences');
    await p.keyboard.press('Escape');
    check(await p.locator('[data-act="start"]').count() === 1, 'Escape did not return to ordinary ready');
  });

  await run('serial-ready polling preserves guide DOM, focus and scroll without opening hardware', async p => {
    await open(p);
    const stable = await p.evaluate(async () => {
      // Resolve Vite's actual dependency URL, including its HMR timestamp, so this
      // touches Game's singleton rather than creating an unrelated module instance.
      const source = await (await fetch('/src/game.ts')).text();
      const url = source.match(/from "([^"]*\/serial\.ts(?:\?[^"]*)?)"/)[1];
      const { serial } = await import(url);
      const g = window.wmai, body = document.querySelector('.wmai-result-details');
      body.scrollTop = 100; body.focus();
      // Emulate connection status only; no real port, sensor order or hardware is tested.
      serial.status = 'on'; g.panelTick = -1000; g.frame(); serial.status = 'off';
      return g.panelTick >= 0 && body.isConnected && document.querySelector('.wmai-result-details') === body
        && body.scrollTop === 100 && document.activeElement === body;
    });
    check(stable, 'serial polling rebuilt the guide and lost focus/scroll');
  });

  await run('a short chart cannot launch a tagged trial through UI or action dispatch', async p => {
    await p.evaluate(async () => {
      const { parseMaidata } = await import('/@fs/home/i/wmai/packages/gameplay/src/chart.ts');
      const g = window.wmai;
      g.set = parseMaidata('&title=Short trial\n&inote_5=(120){4}' + Array(16).fill('1').join(',') + ',E');
      g.diffIdx = 0; g.notes = g.diff.notes;
    });
    await open(p);
    check(await p.evaluate(() => window.wmai.notes.length) === 16, 'short-chart fixture is not a real 16-note chart');
    check(await p.locator('[data-act="trialrhythm"], [data-act="trialvisual"]').count() === 0, 'short chart exposed trial controls');
    await p.evaluate(() => window.wmai.act('trialvisual'));
    check(await p.evaluate(() => window.wmai.state) === 'ready', 'short chart bypassed the launch guard');
  });

  await run('guide audio blocks trial launch instead of silently muting it', async p => {
    await p.evaluate(() => window.wmai.setTimingSounds(true, false));
    const before = await settings(p);
    await open(p);
    check(await p.locator('[data-act="trialrhythm"], [data-act="trialvisual"]').count() === 0, 'confounded trial controls were enabled');
    await p.evaluate(() => window.wmai.act('trialrhythm'));
    check(await p.evaluate(() => window.wmai.state) === 'ready', 'programmatic trial launch bypassed its guard');
    check(JSON.stringify(before) === JSON.stringify(await settings(p)), 'guide automatically changed sound/timing settings');
  });

  await run('labelled rhythm trial offers only a read-only A step from the frozen baseline', async p => {
    const before = await settings(p);
    await startTrial(p, 'rhythm'); await finish(p);
    const report = await p.evaluate(() => window.wmai.resultTiming);
    check(report.complete && report.keys.count === 64 && report.keyNoteCount === 64, 'trial coverage metadata is incorrect');
    check(report.settings.calibrationGoal === 'rhythm', 'result lost the pre-run purpose');
    await open(p);
    const candidate = await p.locator('.wmai-cal-guide-candidate').innerText();
    check(candidate.includes('A') && candidate.includes('0.3') && candidate.includes('0.4'), 'late rhythm samples got the wrong axis, baseline or sign');
    check(JSON.stringify(before) === JSON.stringify(await settings(p)), 'candidate was applied automatically');
    await p.keyboard.press('Escape');
    await p.locator('[data-act="restart"]').tap();
    check(await p.evaluate(() => window.wmai.runSettings.calibrationGoal == null), 'ordinary restart inherited trial purpose');
  });

  await run('labelled visual trial offers only a read-only B step in the negative direction', async p => {
    const before = await settings(p);
    await startTrial(p, 'visual'); await finish(p, -0.01);
    await open(p);
    const candidate = (await p.locator('.wmai-cal-guide-candidate').innerText()).replace(/−/g, '-');
    check(candidate.includes('B') && candidate.includes('-0.2') && candidate.includes('-0.3'), 'early visual samples got the wrong axis, baseline or sign');
    check(JSON.stringify(before) === JSON.stringify(await settings(p)), 'visual candidate changed A/B, device offset or sound');
  });

  await run('coverage and completion use opening note counts instead of a later chart lookup', async p => {
    await startTrial(p, 'rhythm');
    await p.evaluate(() => {
      const g = window.wmai, original = g.notes;
      for (const n of original) { const at = n.time + g.shiftB + 0.01; g.judge.advance(at, 0); g.judge.pressButton(n.button, at); }
      g.judge.advance(original[original.length - 1].time + g.shiftB + 1, 0);
      g.notes = []; g.finish(); g.notes = original;
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    const r = await p.evaluate(() => window.wmai.resultTiming);
    check(r.keyNoteCount === 64 && r.complete, 'result recomputed opening counts from a changed note list');
  });

  await run('pause and resume disqualify otherwise complete stable trial data', async p => {
    await startTrial(p, 'rhythm');
    await p.evaluate(() => { const g = window.wmai; g.pause(); g.resume(); g.resumeNow(); });
    await finish(p);
    await open(p);
    check(await p.locator('.wmai-cal-guide-candidate').count() === 0, 'interrupted trial produced a candidate');
    check((await p.locator('.wmai-card').innerText()).includes('暂停'), 'interruption is not explained');
  });

  await run('ordinary play cannot be relabelled into a calibration recommendation after finishing', async p => {
    await p.evaluate(() => window.wmai.start()); await finish(p);
    await open(p);
    check(await p.locator('.wmai-cal-guide-candidate').count() === 0, 'ordinary play produced a numeric candidate');
    check((await p.locator('.wmai-card').innerText()).includes('普通'), 'ordinary run limitation is not explained');
    const r = await p.evaluate(() => window.wmai.resultTiming);
    check(r.settings.calibrationGoal == null, 'guide retroactively labelled the run');
  });

  await run('MISS-truncated samples are blocked even when the remaining timing is stable', async p => {
    await startTrial(p, 'rhythm'); await finish(p, 0.01, 10);
    await open(p);
    const r = await p.evaluate(() => window.wmai.resultTiming);
    check(r.keys.count === 54 && r.keyNoteCount === 64 && r.complete, 'low-coverage fixture is invalid');
    check(await p.locator('.wmai-cal-guide-candidate').count() === 0, 'low-coverage data produced a calibration step');
    check((await p.locator('.wmai-card').innerText()).includes('90%'), 'coverage rejection is not explained');
  });

  await run('a changed live baseline cannot reuse a finished trial candidate', async p => {
    await startTrial(p, 'rhythm'); await finish(p);
    const report = await p.evaluate(() => window.wmai.resultTiming);
    await p.evaluate(() => window.wmai.setJudgeAB(0.4, -0.2));
    await open(p);
    check(await p.locator('.wmai-cal-guide-candidate').count() === 0, 'old baseline candidate survived a live setting edit');
    check((await p.locator('.wmai-card').innerText()).includes('当前设置'), 'stale-baseline rejection is missing');
    check(JSON.stringify(report) === JSON.stringify(await p.evaluate(() => window.wmai.resultTiming)), 'finished report followed the changed setting');
  });

  for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 360 }]) {
    await run(`setup and candidate fit ${viewport.width}x${viewport.height} with reachable controls`, async p => {
      await startTrial(p, 'visual'); await finish(p);
      await open(p);
      const rect = await p.locator('.wmai-card').boundingBox();
      check(rect.y >= 0 && rect.y + rect.height <= viewport.height, 'calibration result is clipped');
      check(await p.evaluate(() => document.documentElement.scrollWidth === innerWidth), 'calibration result overflows horizontally');
      await p.locator('[data-act="resultsummary"]').scrollIntoViewIfNeeded();
      await p.locator('[data-act="resultsummary"]').tap();
      check(await p.locator('[data-act="calibrationguide"]').count() === 1, 'return to result is unreachable');
    }, viewport);
  }
  return { passed: results.filter(r => r.ok).length, total: results.length, results };
}
