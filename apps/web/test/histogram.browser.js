// Async Playwright page function, against the dev server on port 3100.
async (page) => {
  const results = [];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const run = async (name, fn, viewport = { width: 390, height: 844 }) => {
    const ctx = await page.context().browser().newContext({ viewport, hasTouch: true, isMobile: true });
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', error => errors.push(error.message));
    try {
      await p.goto('http://localhost:3100/play/builtin%3Ajudgetest');
      await p.waitForFunction(() => window.wmai?.state === 'ready');
      await p.evaluate(() => { window.wmai.audio.play = async () => {}; });
      await fn(p);
      check(errors.length === 0, errors.join('; '));
      results.push({ name, ok: true });
    } catch (error) { results.push({ name, ok: false, error: error.message }); }
    finally { await ctx.close(); }
  };
  const open = async (p) => {
    check(await p.locator('[data-act="resulthistogram"]').count() === 1, 'missing histogram action');
    await p.locator('[data-act="resulthistogram"]').scrollIntoViewIfNeeded();
    await p.locator('[data-act="resulthistogram"]').tap();
    check(await p.locator('.wmai-card h1').innerText() === '误差分布', 'histogram panel did not open');
  };

  await run('finish captures only accepted key-head samples and freezes every histogram bin', async (p) => {
    await p.evaluate(() => {
      const g = window.wmai;
      g.start();
      const tap = g.notes.find(n => n.kind === 'tap');
      const touch = g.notes.find(n => n.kind === 'touch');
      g.judge.advance(tap.time - 0.1, 0);
      g.judge.pressButton(tap.button, tap.time - 0.01);
      g.judge.advance(touch.time - 0.1, 0);
      g.judge.pressArea(touch.area, touch.time + 0.04);
      g.finish();
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    const r = await p.evaluate(() => window.wmai.resultTiming);
    check(r.total.count === 2 && r.keys.count === 1, 'fixture did not collect separate key and touch observations');
    check(r.keyHistogram?.count === 1 && r.keyHistogram.bins.reduce((a, b) => a + b, 0) === 1, 'finish did not capture the key-only histogram');
    const frozen = await p.evaluate(() => {
      const h = window.wmai.resultTiming.keyHistogram;
      return Object.isFrozen(h) && Object.isFrozen(h.bins) && !Reflect.set(h.bins, 0, 99);
    });
    check(frozen, 'histogram snapshot is not deeply sealed');
    await p.evaluate(() => {
      window.wmai.judge.timing.record('tap', 0.05, 'perfect');
      window.wmai.setJudgeAB(1, 1);
    });
    check(JSON.stringify(r) === JSON.stringify(await p.evaluate(() => window.wmai.resultTiming)), 'finished distribution followed live state');
    await open(p);
    check(await p.locator('svg[role="img"]').count() === 1, 'missing accessible histogram');
    check(await p.locator('.wmai-hist-bar').count() === 1, 'Touch or a post-finish sample leaked into the plot');
    check((await p.locator('.wmai-card').innerText()).includes('仅1个样本'), 'one observation was presented as stable');
  });

  await run('restart discards the previous histogram on the same result URL', async (p) => {
    await p.evaluate(() => {
      const g = window.wmai;
      g.start();
      const n = g.notes.find(n => n.kind === 'tap');
      g.judge.advance(n.time - 0.1, 0);
      g.judge.pressButton(n.button, n.time + 0.02);
      g.finish();
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    await open(p);
    check(await p.locator('.wmai-hist-bar').count() === 1, 'first run did not plot a real observation');
    await p.locator('[data-act="restart"]').tap();
    await p.evaluate(() => window.wmai.finish());
    await p.waitForFunction(() => window.wmai.state === 'result');
    await open(p);
    check(await p.locator('.wmai-hist-bar').count() === 0 && await p.locator('.wmai-hist-avg').count() === 0, 'empty replay kept bars or an average marker');
    check(await p.evaluate(() => window.wmai.resultTiming.keyHistogram.count) === 0, 'replay retained histogram counts');
  });

  await run('a completed all-MISS run has an empty distribution rather than zero-error bars', async (p) => {
    await p.evaluate(() => {
      const g = window.wmai;
      g.start();
      const last = Math.max(...g.notes.map(n => n.time + (n.duration || 0) + (n.slideDelay || 0) + (n.slideDur || 0)));
      g.judge.advance(last + 1, 0);
      g.finish();
    });
    await p.waitForFunction(() => window.wmai.state === 'result');
    await open(p);
    const text = await p.locator('.wmai-card').innerText();
    check(text.includes('暂无') && !text.includes('NaN') && !text.includes('Infinity'), 'empty distribution is misleading');
    check(await p.locator('.wmai-hist-bar').count() === 0 && await p.locator('.wmai-hist-avg').count() === 0, 'MISS timeouts entered the histogram');
    check(await p.evaluate(() => window.wmai.resultTiming.complete) === true, 'empty observations invalidated a completed run');
  });

  await run('histogram back, Escape and details switching preserve the result URL and samples', async (p) => {
    await p.evaluate(() => { window.wmai.start(); window.wmai.finish(); });
    await p.waitForFunction(() => window.wmai.state === 'result');
    const url = p.url();
    await open(p);
    await p.keyboard.press('Escape');
    check(await p.locator('.wmai-hist-bar').count() === 0 && await p.locator('svg[role="img"]').count() === 0, 'Escape did not close the histogram');
    check(p.url() === url && await p.evaluate(() => window.wmai.state) === 'result', 'Escape left the result instead of returning to its summary');
    await open(p);
    await p.locator('.wmai-panel').click({ position: { x: 1, y: 1 } });
    check(await p.locator('svg[role="img"]').count() === 0 && p.url() === url, 'backdrop left the result or kept the histogram open');
    await p.locator('[data-act="resultdetails"]').tap();
    await open(p);
    await p.locator('[data-act="resultsummary"]').tap();
    check(await p.locator('[data-act="resultdetails"]').count() === 1 && p.url() === url, 'return-to-result changed navigation');
  });

  for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 360 }]) {
    await run(`histogram fits ${viewport.width}x${viewport.height} and actions remain reachable`, async (p) => {
      // Seed the actual collector at its public boundary to exercise plot scaling and layout.
      await p.evaluate(() => {
        const g = window.wmai;
        g.start();
        for (const ms of [-40, -20, -10, 0, 10, 10, 30]) g.judge.timing.record('tap', ms / 1000, 'perfect');
        g.finish();
      });
      await p.waitForFunction(() => window.wmai.state === 'result');
      await open(p);
      const rect = await p.locator('.wmai-card').boundingBox();
      check(rect.y >= 0 && rect.y + rect.height <= viewport.height, 'histogram card is clipped');
      check(await p.evaluate(() => document.documentElement.scrollWidth === innerWidth), 'histogram overflows the page');
      const overflow = await p.evaluate(() => {
        const body = document.querySelector('.wmai-result-details');
        return body.scrollWidth > body.clientWidth;
      });
      check(!overflow, 'histogram overflows its scrolling body');
      const tickHeight = await p.locator('.wmai-hist-tick').last().evaluate(node => node.getBoundingClientRect().height);
      check(tickHeight >= 10.5, 'histogram axis labels become unreadably small on narrow screens');
      await p.locator('[data-act="resultsummary"]').scrollIntoViewIfNeeded();
      await p.locator('[data-act="resultsummary"]').tap();
      check(await p.locator('[data-act="resulthistogram"]').count() === 1, 'histogram action could not return to summary');
    }, viewport);
  }
  return { passed: results.filter(r => r.ok).length, total: results.length, results };
}
