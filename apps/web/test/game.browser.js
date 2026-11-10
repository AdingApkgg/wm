// Run via the Playwright browser_run_code tool (filename), against the dev server.
async (page) => {
  const results = [];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const run = async (name, fn) => {
    const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const p = await context.newPage();
    try {
      await p.goto('http://localhost:3100/');
      await p.waitForFunction(() => window.wmai?.state === 'select');
      await fn(p);
      results.push({ name, ok: true });
    } catch (error) { results.push({ name, ok: false, error: error.message }); }
    finally { await context.close(); }
  };

  await run('failed song load exposes retry and can recover', async (p) => {
    await p.evaluate(async () => {
      const g = window.wmai;
      const maidata = await (await fetch('/songs/demo/maidata.txt')).text();
      let first = true;
      g.entries.push({ id: 'fixture:retry', title: 'Retry', artist: 'Test', levels: {}, load: async () => {
        if (first) { first = false; throw new Error('fixture offline'); }
        return { name: 'Retry', maidata, trackUrl: '/songs/demo/track.mp3', release() {} };
      } });
      await g.applyRoute({ name: 'play', id: 'fixture:retry' });
    });
    check(await p.locator('[data-act="retryload"]').count() === 1, 'retry action is missing');
    check(await p.locator('[data-act="back"]').count() === 1, 'back action is missing');
    await p.locator('[data-act="retryload"]').tap();
    await p.waitForFunction(() => window.wmai.state === 'ready');
    check(await p.evaluate(() => window.wmai.notes.length) === 759, 'retry did not adopt the real chart');
  });

  await run('leaving a slow load keeps selection and releases the stale package', async (p) => {
    const value = await p.evaluate(async () => {
      const g = window.wmai;
      const maidata = await (await fetch('/songs/demo/maidata.txt')).text();
      let resolve, released = 0;
      const gate = new Promise((r) => { resolve = r; });
      g.entries.push({ id: 'fixture:slow', title: 'Slow', artist: 'Test', levels: {}, load: async () => {
        await gate;
        return { name: 'Slow', maidata, trackUrl: '/songs/demo/track.mp3', release() { released++; } };
      } });
      const pending = g.applyRoute({ name: 'play', id: 'fixture:slow' });
      await new Promise((r) => setTimeout(r, 30));
      await g.applyRoute({ name: 'select' });
      resolve();
      await pending;
      return { state: g.state, released };
    });
    check(value.state === 'select', 'stale result stole navigation');
    check(value.released === 1, 'stale object URLs were not released exactly once');
  });

  await run('cancel during audio preparation releases the failed package and reloads the old song safely', async (p) => {
    await p.evaluate(async () => {
      const g = window.wmai;
      await g.applyRoute({ name: 'play', id: 'builtin:demo' });
      window.__releasedAudio = 0;
      g.entries.push({ id: 'fixture:audio', title: 'Audio', artist: 'Test', levels: {}, load: async () => ({
        name: 'Audio', maidata: g.current.maidata, trackUrl: '/songs/judgetest/track.mp3', release() { window.__releasedAudio++; },
      }) });
    });
    let release, entered;
    const gate = new Promise((r) => { release = r; });
    const seen = new Promise((r) => { entered = r; });
    await p.route('**/songs/judgetest/track.mp3', async (route) => {
      entered();
      await gate;
      await route.abort().catch(() => {});
    });
    try {
      await p.evaluate(() => { window.__audioPending = window.wmai.applyRoute({ name: 'play', id: 'fixture:audio' }); });
      await seen;
      await p.evaluate(async () => {
        const g = window.wmai;
        await g.applyRoute({ name: 'select' });
        await window.__audioPending;
        await g.applyRoute({ name: 'play', id: 'builtin:demo' });
      });
      const value = await p.evaluate(() => ({ state: window.wmai.state, id: window.wmai.entryId, audio: !!(window.wmai.audio.buffer || window.wmai.audio.media), released: window.__releasedAudio }));
      check(value.state === 'ready' && value.id === 'builtin:demo' && value.audio, 'old song re-armed without prepared audio');
      check(value.released === 1, 'failed audio package was not released exactly once');
    } finally { release(); }
  });

  await run('Escape can cancel the initial deep-link load before initialization finishes', async (p) => {
    const maidata = await p.evaluate(async () => (await fetch('/songs/demo/maidata.txt')).text());
    let release;
    const gate = new Promise((r) => { release = r; });
    await p.route('**/songs/demo/maidata.txt', async (route) => {
      await gate;
      await route.fulfill({ status: 200, body: maidata }).catch(() => {});
    });
    try {
      await p.goto('http://localhost:3100/play/builtin%3Ademo', { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => window.wmai?.state === 'loading' && window.wmai.booted);
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => window.wmai.state === 'select', null, { timeout: 2000 });
      check(await p.evaluate(() => location.pathname) === '/', 'Escape did not leave the song URL');
    } finally { release(); }
  });

  await run('A shifts the judged instant as well as the drawn field', async (p) => {
    await p.evaluate(() => window.wmai.applyRoute({ name: 'play', id: 'builtin:demo' }));
    const grades = await p.evaluate(() => {
      const g = window.wmai;
      g.audio.play = async () => {}; // Isolate scheduling; JudgeSession and frame input stay real.
      const grade = (a) => {
        g.setJudgeAB(a, 0);
        g.start();
        const n = g.notes.find((note) => note.kind === 'tap');
        g.judge.advance(n.time - 0.2, 0);
        Object.defineProperty(g.audio, 'currentTime', { configurable: true, get: () => n.time + 0.07 });
        let once = true;
        g.input.flushButtons = () => once ? (once = false, [{ value: n.button, at: performance.now() }]) : [];
        g.frame();
        g.state = 'paused';
        return { great: g.judge.counts.great, good: g.judge.counts.good };
      };
      return [grade(0), grade(2)];
    });
    check(grades[0].good === 1 && grades[1].great === 1, 'A did not move the 70ms-late hit from GOOD to GREAT');
  });

  await run('normal import completion on the existing selection URL restores the song list', async (p) => {
    await p.locator('input[type="file"]').setInputFiles({ name: 'broken.adx', mimeType: 'application/zip', buffer: Buffer.from('invalid zip fixture') });
    await p.waitForFunction(() => window.wmai.state === 'select', null, { timeout: 2000 });
    check((await p.locator('.wmai-card h1').innerText()) === '选择乐曲', 'same-route import did not redraw the selection card');
  });

  await run('leaving an import prevents its late failure from restoring the old ready screen', async (p) => {
    const state = await p.evaluate(async () => {
      const g = window.wmai;
      await g.applyRoute({ name: 'play', id: 'builtin:demo' });
      let release;
      const gate = new Promise((r) => { release = r; });
      const pending = g.openFiles([{ name: 'broken.adx', arrayBuffer: async () => { await gate; throw new Error('fixture invalid package'); } }]);
      await g.applyRoute({ name: 'select' });
      release();
      await pending;
      return g.state;
    });
    check(state === 'select', 'late import restored the old ready screen');
  });

  await run('scene overlay does not leak gameplay shortcuts', async (p) => {
    await p.evaluate(() => window.wmai.applyRoute({ name: 'play', id: 'builtin:demo' }));
    const before = await p.evaluate(() => ({ tuning: window.wmai.judgeTuning, index: window.wmai.diff.index }));
    await p.locator('[data-act="scene"]').click();
    await p.locator('[data-act="sceneclose"]').focus();
    for (const key of [']', 'ArrowUp', 'k']) await p.keyboard.press(key);
    const after = await p.evaluate(() => ({ tuning: window.wmai.judgeTuning, index: window.wmai.diff.index, state: window.wmai.state }));
    check(after.state === 'ready' && JSON.stringify(after.tuning) === JSON.stringify(before.tuning) && after.index === before.index, 'scene overlay leaked judgment/difficulty/calibration shortcuts');
  });

  await run('the latest catalog refresh wins without clearing the newer search', async (p) => {
    let releaseA, releaseB, enteredA, enteredB, count = 0;
    const a = new Promise((r) => { releaseA = r; });
    const b = new Promise((r) => { releaseB = r; });
    const seenA = new Promise((r) => { enteredA = r; });
    const seenB = new Promise((r) => { enteredB = r; });
    await p.route('https://raw.githubusercontent.com/AdingApkgg/adx-dl/main/data/catalog/index.json', async (route) => {
      const first = ++count === 1;
      (first ? enteredA : enteredB)();
      await (first ? a : b);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ generated_at: first ? '2026-01-01' : '2026-02-02', source: 'Test', attribution: 'Test', entries: [] }) });
    });
    try {
      await p.evaluate(() => { window.wmai.state = 'online'; window.__catalogA = window.wmai.refreshCatalog(); });
      await seenA;
      await p.evaluate(() => { window.__catalogB = window.wmai.refreshCatalog(); });
      await seenB;
      releaseB();
      await p.evaluate(() => window.__catalogB);
      await p.locator('.wmai-search').fill('keep me');
      releaseA();
      await p.evaluate(() => window.__catalogA);
      const current = await p.evaluate(() => ({ date: window.wmai.catalog.generatedAt, search: document.querySelector('.wmai-search').value }));
      check(current.date === '2026-02-02' && current.search === 'keep me', 'older catalog overwrote the new result or search');
    } finally { releaseA(); releaseB(); }
  });

  await run('catalog refresh failure stays visible and offers a touch retry', async (p) => {
    await p.route('https://raw.githubusercontent.com/AdingApkgg/adx-dl/main/data/catalog/index.json', (r) => r.fulfill({ status: 503, body: 'offline' }));
    await p.evaluate(async () => {
      const g = window.wmai;
      g.catalog = { generatedAt: '2026-01-01', attribution: 'Test', source: 'Test', entries: [] };
      g.online = [];
      g.state = 'online';
      await g.refreshCatalog();
    });
    check((await p.locator('.wmai-card').innerText()).includes('刷新失败'), 'cached results erased the refresh error');
    check(await p.locator('[data-act="catalogrefresh"]').count() === 1, 'touch catalog retry is missing');
  });

  await run('scene controls persist without changing note opacity or geometry', async (p) => {
    await p.evaluate(() => window.wmai.applyRoute({ name: 'play', id: 'builtin:demo' }));
    const before = await p.evaluate(() => window.wmai.layout());
    await p.locator('[data-act="scene"]').tap();
    await p.locator('[aria-label="背景亮度"]').evaluate((el) => { el.value = '30'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.locator('[aria-label="判定线"]').selectOption('noLine');
    await p.locator('[aria-label="击中闪圈"]').uncheck();
    const value = await p.evaluate(() => ({ settings: window.wmai.sceneSettings, layout: window.wmai.layout(), opacity: getComputedStyle(document.querySelector('canvas')).opacity, width: innerWidth, scroll: document.documentElement.scrollWidth }));
    check(value.settings.brightness === 30 && value.settings.line === 'noLine' && value.settings.feedback === false, 'controls did not apply');
    check(value.opacity === '1' && JSON.stringify(value.layout) === JSON.stringify(before), 'display settings changed geometry or note opacity');
    check(value.width === value.scroll, 'mobile scene controls overflow');
    await p.reload();
    await p.waitForFunction(() => window.wmai?.state === 'select');
    check(await p.evaluate(() => window.wmai.sceneSettings.brightness) === 30, 'scene preferences were lost on refresh');
  });
  return { passed: results.filter((r) => r.ok).length, total: results.length, results };
}
