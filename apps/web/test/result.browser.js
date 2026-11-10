// Async Playwright page function, against the dev server on port 3100.
async (page) => {
  const results = [];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const run = async (name, fn, viewport = { width: 390, height: 844 }) => {
    const ctx = await page.context().browser().newContext({ viewport, hasTouch: true, isMobile: true });
    const p = await ctx.newPage();
    try {
      await p.goto('http://localhost:3100/play/builtin%3Ademo');
      await p.waitForFunction(() => window.wmai?.state === 'ready');
      await p.evaluate(() => { window.wmai.audio.play = async () => {}; });
      await fn(p);
      results.push({ name, ok: true });
    } catch (error) { results.push({ name, ok: false, error: error.message }); }
    finally { await ctx.close(); }
  };

  await run('result replay finishes again on the same URL and starts fresh statistics', async (p) => {
    await p.evaluate(() => {
      const g = window.wmai;
      g.start();
      const n = g.notes.find(n => n.kind === 'tap');
      g.judge.advance(n.time - 0.1, 0);
      g.judge.pressButton(n.button, n.time);
      g.finish();
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    check(await p.evaluate(() => window.wmai.resultTiming.total.count) === 1, 'restart test did not create a real first-run sample');
    await p.locator('[data-act="restart"]').tap();
    await p.evaluate(() => window.wmai.finish());
    await p.waitForFunction(() => window.wmai.state === 'result', null, { timeout: 2000 });
    check(await p.evaluate(() => window.wmai.resultTiming?.total.count) === 0, 'restart retained the previous timing samples');
  });

  await run('signed head statistics and opening settings are sealed before result rendering', async (p) => {
    await p.evaluate(() => {
      const g = window.wmai;
      g.setJudgeAB(0.3, -0.2);
      g.setTimingSounds(false, false);
      g.setOffset(0.02);
      g.start();
      const taps = g.notes.filter(n => n.kind === 'tap').slice(0, 2);
      for (let i = 0; i < taps.length; i++) {
        const n = taps[i];
        g.judge.advance(n.time - 0.1, 0);
        g.judge.pressButton(n.button, n.time + g.shiftB + (i === 0 ? -0.01 : 0.03));
      }
      g.finish();
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    const before = await p.evaluate(() => window.wmai.resultTiming);
    check(before?.keys.count === 2 && Math.abs(before.keys.avgMs - 10) < 1e-6 && Math.abs(before.keys.stdDevMs - 20) < 1e-6, 'result did not preserve signed samples');
    check(before.settings.a === 0.3 && before.settings.b === -0.2 && before.settings.offsetMs === 20 && before.complete === false, 'opening settings or partial-run status are wrong');
    await p.evaluate(() => { window.wmai.setJudgeAB(2, 2); window.wmai.setTimingSounds(true, true); });
    const after = await p.evaluate(() => window.wmai.resultTiming);
    check(JSON.stringify(before) === JSON.stringify(after), 'finished statistics followed live settings');
    await p.locator('[data-act="resultdetails"]').tap();
    const text = await p.locator('.wmai-card').innerText();
    check(text.includes('判定详情') && text.includes('开局设置快照') && text.includes('未完成游玩'), 'detail view is missing snapshot or partial warning');
    const rect = await p.locator('.wmai-card').boundingBox();
    check(rect.y >= 0 && rect.y + rect.height <= 844, 'mobile details overflow vertically');
    check(await p.evaluate(() => document.documentElement.scrollWidth === innerWidth), 'mobile details overflow horizontally');
    const tableVisible = await p.evaluate(() => {
      const body = document.querySelector('.wmai-result-details').getBoundingClientRect();
      const last = document.querySelector('.wmai-result-table tbody tr:last-child').getBoundingClientRect();
      return last.bottom <= body.bottom;
    });
    check(tableVisible, 'tall phone hides the per-type table despite enough viewport space');
  });

  await run('all-MISS result has no fake timing average, while completion remains valid', async (p) => {
    await p.evaluate(() => {
      const g = window.wmai;
      g.start();
      const last = Math.max(...g.notes.map(n => n.time + (n.duration || 0) + (n.slideDelay || 0) + (n.slideDur || 0)));
      g.judge.advance(last + 1, 0);
      g.finish();
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    const report = await p.evaluate(() => window.wmai.resultTiming);
    check(report?.complete && report.total.count === 0 && report.keys.avgMs === null && report.keys.stdDevMs === null, 'all-MISS created synthetic timing samples');
    await p.locator('[data-act="resultdetails"]').tap();
    check((await p.locator('.wmai-result-empty').innerText()).includes('暂无'), 'empty result claims a perfect timing average');
    check(!(await p.locator('.wmai-card').innerText()).includes('NaN'), 'empty result produced NaN');
  });

  await run('a previous run save cannot mark the replay result as a new record', async (p) => {
    await p.evaluate(async () => {
      const { library } = await import('/src/storage.ts');
      const g = window.wmai;
      window.__submitCalls = 0;
      window.__originalSubmit = library.submit;
      library.submit = () => {
        window.__submitCalls++;
        return new Promise(resolve => { window.__finishSubmit = resolve; });
      };
      g.start();
      const last = Math.max(...g.notes.map(n => n.time + (n.duration || 0) + (n.slideDelay || 0) + (n.slideDur || 0)));
      g.judge.advance(last + 1, 0);
      g.finish();
      g.finish();
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    await p.locator('[data-act="restart"]').tap();
    await p.evaluate(() => window.wmai.finish());
    await p.waitForFunction(() => window.wmai.state === 'result');
    const result = await p.evaluate(async () => {
      const { library } = await import('/src/storage.ts');
      window.__finishSubmit(true);
      await Promise.resolve(); await Promise.resolve();
      library.submit = window.__originalSubmit;
      return { newRecord: window.wmai.newRecord, submits: window.__submitCalls, complete: window.wmai.resultTiming.complete };
    });
    check(result.submits === 1 && result.complete === false, 'finish submitted a duplicate or partial run');
    check(result.newRecord === false, 'old asynchronous save decorated the new run');
  });

  await run('a short landscape result keeps the card inside the viewport and actions reachable', async (p) => {
    await p.evaluate(() => { window.wmai.start(); window.wmai.finish(); });
    await p.waitForFunction(() => window.wmai.state === 'result');
    const bounds = await p.locator('.wmai-card').boundingBox();
    check(bounds.y >= 0 && bounds.y + bounds.height <= 360, 'landscape result is clipped');
    await p.locator('[data-act="resultdetails"]').scrollIntoViewIfNeeded();
    await p.locator('[data-act="resultdetails"]').tap();
    check(await p.locator('.wmai-card h1').innerText() === '判定详情', 'landscape detail action is unreachable');
  }, { width: 640, height: 360 });

  await run('mid-run setting changes and pauses are marked without replacing the opening snapshot', async (p) => {
    await p.evaluate(() => {
      const g = window.wmai;
      g.start();
      g.pause();
      g.setJudgeAB(1, 1);
      g.finish();
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    const report = await p.evaluate(() => window.wmai.resultTiming);
    check(report?.settingsChanged && report.interrupted && report.settings.a === 0 && report.settings.b === 0, 'changed run was not marked separately from opening settings');
    await p.locator('[data-act="resultdetails"]').tap();
    const text = await p.locator('.wmai-card').innerText();
    check(text.includes('中途调整') && text.includes('暂停/回退'), 'calibration warnings are missing');
  });
  return { passed: results.filter(r => r.ok).length, total: results.length, results };
}
