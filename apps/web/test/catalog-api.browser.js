import { browserTests, check, TEST_BASE_URL } from './support/browser-tests.ts';
import { readSongFixture } from './support/song-fixtures.ts';
import { createApp } from '../../api/src/app.ts';
import { CatalogStore } from '../../api/src/catalog.ts';

const MEDIA = 'https://catalog-media.fixture.test';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#369"/></svg>';
const UTAGE = '&title=Fixture Utage\n&artist=Fixture artist\n&wholebpm=120\n&lv_7=14+?\n&des_7=Fixture\n&inote_7=\n(120){4}1,2,3,4,E';
const test = browserTests({ path: '/', state: 'select', setup: installMedia });

async function installMedia(p) {
  let audio;
  await p.route(`${MEDIA}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/cover.svg')) return route.fulfill({ contentType: 'image/svg+xml', body: SVG });
    if (path.endsWith('/maidata.txt')) return route.fulfill({ contentType: 'text/plain', body: UTAGE, headers: { 'access-control-allow-origin': '*' } });
    if (path.endsWith('/track.mp3')) {
      audio ??= readSongFixture('demo', 'track.mp3');
      return route.fulfill({ contentType: 'audio/mpeg', body: await audio, headers: { 'access-control-allow-origin': '*' } });
    }
    throw new Error(`Unexpected media fixture request: ${route.request().url()}`);
  });
}
const OLD_RAW_URL = 'https://raw.githubusercontent.com/AdingApkgg/adx-dl/main/data/catalog/index.json';

function fixtureEntry(index) {
  return {
    id: `catalog-fixture-${index}`,
    title: `Catalog fixture ${index}`,
    title_en: `Catalog fixture ${index}`,
    artist: 'Fixture artist',
    aliases: [`fixture-${index}`],
    bpm: 120,
    genre: 'Fixture',
    version: 'Fixture',
    cabinet: 'DX',
    difficulties: [{ slot: 7, name: 'Utage', level: '14+?', designer: 'Fixture', notes: { total: 4 } }],
    files: {
      maidata: `${MEDIA}/${index}/maidata.txt`, maidata_dx: '',
      audio: `${MEDIA}/${index}/track.mp3`, background: `${MEDIA}/${index}/cover.svg`, pv: '',
    },
    media: { entry_base_url: `${MEDIA}/${index}/`, cover_url: `${MEDIA}/${index}/cover.svg`, cover_webp: '', cover_avif: '', audio_url: `${MEDIA}/${index}/track.mp3` },
    page_url: 'https://example.test/catalog-fixture',
  };
}

test('online catalog requests the API first page and exposes load more', async (p) => {
  const entries = Array.from({ length: 61 }, (_, index) => fixtureEntry(index));
  const requests = [];
  let oldRawRequests = 0;
  await p.route('**/api/catalog**', async (route) => {
    const url = new URL(route.request().url());
    requests.push({ method: route.request().method(), url });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generatedAt: '2026-02-02T00:00:00Z',
        attribution: 'Fixture catalog · CC BY 4.0',
        source: 'Fixture',
        entries: entries.slice(0, 60),
        total: 61,
        matched: 61,
        offset: 0,
        nextOffset: 60,
        revision: 'fixture-revision-1',
        stale: false,
      }),
    });
  });
  // Keep the old implementation deterministic and renderable. A visible row alone
  // must NOT pass: only the API response advertises another page.
  await p.route(OLD_RAW_URL, async (route) => {
    oldRawRequests++;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generated_at: '2026-02-02T00:00:00Z',
        attribution: 'Fixture catalog · CC BY 4.0',
        source: 'Fixture',
        entries: entries.slice(0, 1),
      }),
    });
  });

  await p.locator('[data-act="online"]').click();
  await p.waitForFunction(() => window.wmai.state === 'online' && !window.wmai.onlineBusy && document.querySelector('.wmai-search') && document.querySelectorAll('.wmai-list .wmai-row').length > 0, null, { timeout: 3000 });
  const more = p.locator('button[data-act="catalogmore"]');
  const moreCount = await more.count();
  const diagnostic = `API requests=${requests.length}, old raw requests=${oldRawRequests}, catalogmore buttons=${moreCount}`;
  console.info(`[catalog-api RED probe] ${diagnostic}`);
  check(requests.length === 1, `online catalog must request /api/catalog instead of the raw full catalog; ${diagnostic}`);
  const { method, url } = requests[0];
  check(method === 'GET' && url.pathname === '/api/catalog', 'first page must use GET /api/catalog');
  check(url.searchParams.get('q') === '' && url.searchParams.get('offset') === '0' && url.searchParams.get('limit') === '60', 'first page must request q=&offset=0&limit=60');
  check(oldRawRequests === 0, 'API-backed UI must not download the raw full catalog');
  check(moreCount === 1, `nextOffset=60 must expose button[data-act="catalogmore"]; ${diagnostic}`);
  check(await p.locator('.wmai-list .wmai-row').count() === 60, 'first page must render its 60 entries');
});

// The only server dependency replaced here is its upstream HTTP fetch. Browser
// requests pass through real Hono routing, validation, ranking and CatalogStore.
async function installApi(p, entries = Array.from({ length: 125 }, (_, i) => fixtureEntry(i))) {
  const state = {
    entries, now: Date.parse('2026-02-02T00:00:00Z'), offline: false,
    upstream: [], requests: [], rawRequests: [], hold: null,
  };
  const store = new CatalogStore({
    now: () => state.now,
    fetch: async (input) => {
      check(String(input) === OLD_RAW_URL, `Unexpected upstream URL: ${input}`);
      state.upstream.push(String(input));
      return new Response(state.offline ? 'fixture upstream offline' : JSON.stringify({
        generated_at: new Date(state.now).toISOString(), attribution: 'Fixture catalog · CC BY 4.0',
        source: 'https://example.test/catalog', entries: state.entries,
      }), { status: state.offline ? 503 : 200, headers: { 'content-type': 'application/json' } });
    },
  });
  state.app = createApp(store);
  await p.route(OLD_RAW_URL, async (route) => {
    state.rawRequests.push(route.request().url());
    await route.abort();
  });
  await p.route('**/api/catalog**', async (route) => {
    const url = new URL(route.request().url());
    // Preserve query parameters: passing pathname alone silently loses searches.
    const response = await state.app.request(new Request(`http://localhost${url.pathname}${url.search}`, {
      method: route.request().method(), headers: route.request().headers(),
    }));
    const body = await response.text();
    const record = { url, status: response.status, body: JSON.parse(body) };
    state.requests.push(record);
    if (state.hold) await state.hold(record);
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body }).catch(error => {
      // Chromium may have cancelled this deliberately delayed request already.
      if (!route.request().failure()) throw error;
    });
  });
  return state;
}

async function waitRows(p, count) {
  await p.waitForFunction(n => window.wmai.state === 'online' && document.querySelectorAll('.wmai-list .wmai-row').length === n && !window.wmai.onlineBusy, count);
}
async function openCatalog(p, count = 60) {
  await p.locator('[data-act="online"]').click();
  await waitRows(p, count);
}
async function renderedIds(p) {
  return p.evaluate(() => window.wmai.online.map(entry => entry.id));
}
function assertPagedOnly(api) {
  check(api.rawRequests.length === 0, 'browser downloaded the raw full catalog');
  for (const { url, body, status } of api.requests) {
    if (url.pathname !== '/api/catalog') continue;
    check(url.searchParams.get('limit') === '60', 'browser requested an unbounded/full catalog');
    if (status === 200) check(body.entries.length <= 60, 'API returned more than one page');
  }
}
function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}
async function observeFetch(p, ignoreAbort = false) {
  await p.evaluate(ignore => {
    const original = window.fetch;
    window.__catalogFetches = [];
    window.fetch = function(input, init) {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (!url.pathname.startsWith('/api/catalog')) return original.call(this, input, init);
      const observed = { q: url.searchParams.get('q'), at: performance.now(), aborted: false };
      window.__catalogFetches.push(observed);
      init?.signal?.addEventListener('abort', () => { observed.aborted = true; }, { once: true });
      // In the second race case the transport deliberately ignores cancellation:
      // real requests still reach Hono, exercising Game's separate version guard.
      return original.call(this, input, ignore ? { ...init, signal: undefined } : init).then(response => {
        observed.resolved = true;
        return response;
      }, error => {
        observed.rejected = true;
        throw error;
      });
    };
  }, ignoreAbort);
}

test('real Hono pages append 60 + 60 + 5 without duplicate IDs or whole-library HTTP', async (p) => {
  const api = await installApi(p);
  const health = await api.app.request('http://localhost/api/health');
  check(health.status === 200 && api.upstream.length === 0, 'health fetched the upstream catalog');
  await openCatalog(p);
  await p.locator('button[data-act="catalogmore"]').click();
  await waitRows(p, 120);
  await p.locator('button[data-act="catalogmore"]').click();
  await waitRows(p, 125);
  const ids = await renderedIds(p);
  check(new Set(ids).size === 125 && ids.join() === api.entries.map(e => e.id).join(), 'pagination lost, duplicated or reordered IDs');
  check(api.requests.map(r => r.url.searchParams.get('offset')).join() === '0,60,120', 'incorrect page offsets');
  const revision = api.requests[0].body.revision;
  check(api.requests.slice(1).every(r => r.url.searchParams.get('revision') === revision), 'append omitted the pinned revision');
  check(await p.locator('button[data-act="catalogmore"]').isDisabled(), 'last page must disable load more');
  check((await p.locator('[data-catalog-summary]').innerText()).includes('125'), 'page summary omitted total/displayed counts');
  check((await p.locator('[data-catalog-credit]').innerText()).includes('CC BY 4.0'), 'attribution disappeared');
  check(api.upstream.length === 1, 'fresh pages repeatedly downloaded upstream');
  assertPagedOnly(api);
});

test('catalog header retains the generatedAt update date after the API response', async (p) => {
  const api = await installApi(p);
  await openCatalog(p);
  const header = p.locator('.wmai-card h2');
  check(await header.isVisible() && (await header.innerText()).includes('2026-02-02'), 'API page summary lost the visible generatedAt update date (2026-02-02)');
  assertPagedOnly(api);
});

test('whole-library ranking finds an exact alias after more than 480 earlier hits', async (p) => {
  const entries = Array.from({ length: 505 }, (_, i) => ({ ...fixtureEntry(i), title: `Needle partial ${i}`, title_en: '' }));
  entries[504] = { ...fixtureEntry(504), title: 'Beyond old scan cutoff', title_en: '', aliases: ['needle'] };
  const api = await installApi(p, entries);
  await openCatalog(p);
  await p.locator('.wmai-search').fill('needle');
  await p.waitForFunction(() => window.wmai.online[0]?.id === 'catalog-fixture-504' && !window.wmai.onlineBusy);
  check((await renderedIds(p))[0] === 'catalog-fixture-504', 'exact alias beyond the old 480-hit cutoff did not rank first');
  const page = api.requests.at(-1);
  check(page.url.searchParams.get('q') === 'needle' && page.body.matched === 505, 'search did not run against the full upstream library');
  check(page.body.entries.length === 60 && page.body.nextOffset === 60, 'search lost paging metadata');
  await p.locator('[data-act="catalogmore"]').click();
  await waitRows(p, 120);
  const ids = await renderedIds(p);
  check(ids[0] === 'catalog-fixture-504' && new Set(ids).size === 120, 'search pagination duplicated rows or lost top-ranked target');
  const append = api.requests.at(-1);
  check(append.url.searchParams.get('q') === 'needle' && append.url.searchParams.get('offset') === '60' && append.url.searchParams.get('revision') === page.body.revision, 'search append lost its query/offset/revision');
  assertPagedOnly(api);
});

for (const ignoreAbort of [false, true]) {
  test(`180ms debounce and latest query wins when transport ${ignoreAbort ? 'ignores' : 'honors'} abort`, async (p) => {
    const entries = [fixtureEntry(0), fixtureEntry(1)];
    entries[0].title = 'late'; entries[1].title = 'new';
    const api = await installApi(p, entries);
    await observeFetch(p, ignoreAbort);
    await openCatalog(p, 2);
    const delayed = gate(), entered = gate();
    api.hold = async record => { if (record.url.searchParams.get('q') === 'late') { entered.release(); await delayed.promise; } };
    try {
      await p.locator('.wmai-search').evaluate(input => {
        window.__searchNode = input;
        window.__cardNode = input.closest('.wmai-card');
        input.focus();
        for (const value of ['l', 'la', 'late']) {
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        window.__lastCatalogEdit = performance.now();
      });
      await entered.promise;
      const old = await p.evaluate(() => window.__catalogFetches.find(r => r.q === 'late'));
      const editedAt = await p.evaluate(() => window.__lastCatalogEdit);
      check(old.at - editedAt >= 165, `search escaped the 180ms debounce: ${old.at - editedAt}ms`);
      check(!api.requests.some(r => ['l', 'la'].includes(r.url.searchParams.get('q'))), 'intermediate keystrokes escaped debounce');
      await p.locator('.wmai-search').press('Enter');
      await p.locator('.wmai-search').press('Control+s');
      check(await p.evaluate(() => window.wmai.state === 'online'), 'busy search allowed choose/save to change screen');
      await p.locator('.wmai-search').fill('new');
      await p.waitForFunction(() => window.wmai.online[0]?.title === 'new' && !window.wmai.onlineBusy);
      check(await p.evaluate(() => window.__catalogFetches.find(r => r.q === 'late').aborted), 'old search signal was not aborted');
      delayed.release();
      await p.waitForFunction(ignore => {
        const old = window.__catalogFetches.find(r => r.q === 'late');
        return ignore ? old.resolved : old.rejected;
      }, ignoreAbort);
      const result = await p.evaluate(() => ({
        ids: window.wmai.online.map(e => e.id), query: document.querySelector('.wmai-search').value,
        focus: document.activeElement === window.__searchNode,
        sameInput: document.querySelector('.wmai-search') === window.__searchNode,
        sameCard: document.querySelector('.wmai-card') === window.__cardNode,
      }));
      check(result.ids.join() === entries[1].id && result.query === 'new', 'late old query replaced the new query/results');
      check(result.focus && result.sameInput && result.sameCard, 'list update rebuilt the card/input or lost focus');
      assertPagedOnly(api);
    } finally { delayed.release(); }
  });
}

test('real revision conflict discards append and restarts the first page', async (p) => {
  const api = await installApi(p);
  await openCatalog(p);
  const oldRevision = api.requests[0].body.revision;
  api.entries = Array.from({ length: 64 }, (_, i) => ({ ...fixtureEntry(i + 1000), title: `New revision ${i}` }));
  api.now += 31_000;
  check((await api.app.request('http://localhost/api/catalog?refresh=1')).status === 200, 'fixture revision refresh failed');
  await p.locator('button[data-act="catalogmore"]').click();
  await p.waitForFunction(() => window.wmai.online[0]?.id === 'catalog-fixture-1000' && !window.wmai.onlineBusy);
  check(api.requests.map(r => r.status).join() === '200,409,200', 'append did not encounter/recover a real Hono 409');
  check(api.requests.map(r => r.url.searchParams.get('offset')).join() === '0,60,0', 'revision conflict did not reset to offset zero');
  check(api.requests[1].url.searchParams.get('revision') === oldRevision && !api.requests[2].url.searchParams.has('revision'), 'revision recovery reused the obsolete pin');
  check((await renderedIds(p)).length === 60, 'old revision rows survived the reset');
  await p.locator('button[data-act="catalogmore"]').click();
  await waitRows(p, 64);
  check(new Set(await renderedIds(p)).size === 64, 'recovered pagination duplicated rows');
  assertPagedOnly(api);
});

test('force refresh failure preserves the searched list/input and a readable retry notice', async (p) => {
  const api = await installApi(p);
  await openCatalog(p);
  await p.locator('.wmai-search').fill('fixture-12');
  await p.waitForFunction(() => !window.wmai.onlineBusy && window.wmai.onlineQuery === 'fixture-12');
  const ids = await renderedIds(p);
  check(ids.length > 0, 'fixture search has no entries');
  await p.locator('.wmai-search').evaluate(input => { window.__searchNode = input; window.__cardNode = input.closest('.wmai-card'); });
  // Exceed max-stale to get a genuine API 503 rather than a successful stale page.
  api.now += 86_400_001;
  api.offline = true;
  const delayed = gate(), entered = gate(), downloads = [];
  p.on('request', request => { if (request.url().startsWith(MEDIA) && /\/(maidata\.txt|track\.mp3)$/.test(new URL(request.url()).pathname)) downloads.push(request.url()); });
  api.hold = async record => { if (record.status === 503) { entered.release(); await delayed.promise; } };
  try {
    await p.locator('.wmai-search').press('F5');
    await entered.promise;
    check((await renderedIds(p)).join() === ids.join(), 'force refresh cleared rows while pending');
    await p.locator('.wmai-search').press('Enter');
    await p.locator('.wmai-search').press('Control+s');
    check(await p.evaluate(() => window.wmai.state === 'online' && window.wmai.onlineBusy), 'busy refresh allowed choose/save');
    check(downloads.length === 0, 'busy refresh allowed choose/save to download a chart/audio');
  } finally { delayed.release(); }
  await p.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('刷新失败') && !window.wmai.onlineBusy);
  check((await renderedIds(p)).join() === ids.join(), 'failed refresh erased the previous results');
  check(await p.locator('.wmai-search').inputValue() === 'fixture-12', 'failed refresh reset the query');
  check(await p.evaluate(() => document.querySelector('.wmai-search') === window.__searchNode && document.querySelector('.wmai-card') === window.__cardNode && document.activeElement === window.__searchNode), 'failed force refresh rebuilt the card/input or lost search focus');
  check(await p.locator('[role="status"]').isVisible(), 'refresh failure notice is not readable');
  check(api.requests.at(-1).status === 503 && api.requests.at(-1).url.searchParams.get('refresh') === '1', 'refresh did not use the real force API failure');
  api.offline = false; api.now += 31_000;
  await p.locator('[data-act="catalogrefresh"]').click();
  await p.waitForFunction(() => !window.wmai.onlineBusy && !document.querySelector('[role="status"]').textContent.includes('失败'));
  check((await renderedIds(p)).join() === ids.join(), 'touch retry did not recover the searched list');
  assertPagedOnly(api);
});

test('a real upstream failure with a usable snapshot shows a stale notice without losing results', async (p) => {
  const api = await installApi(p);
  await openCatalog(p);
  const ids = await renderedIds(p);
  api.now += 31_000; api.offline = true;
  await p.locator('.wmai-search').press('F5');
  await p.waitForFunction(() => !window.wmai.onlineBusy && window.wmai.catalog.stale);
  check(api.requests.at(-1).status === 200 && api.requests.at(-1).body.stale === true, 'server did not return the real stale snapshot');
  check((await renderedIds(p)).join() === ids.join(), 'stale refresh lost the last good page');
  check((await p.locator('[role="status"]').innerText()).includes('缓存') && await p.locator('[role="status"]').isVisible(), 'stale upstream failure has no readable cache notice');
  check(await p.locator('.wmai-search').evaluate(el => el === document.activeElement), 'stale refresh lost input focus');
  assertPagedOnly(api);
});

test('current-page selection uses cached entry and direct remote Utage chart/audio/artwork', async (p) => {
  const api = await installApi(p);
  const media = [];
  p.on('request', request => { if (request.url().startsWith(MEDIA)) media.push(request.url()); });
  await openCatalog(p);
  await p.locator('.wmai-row').first().click();
  await p.waitForFunction(() => window.wmai.state === 'ready');
  check(api.requests.length === 1, 'cached page selection fetched detail or a full catalog again');
  const song = await p.evaluate(() => ({ id: window.wmai.entryId, slot: window.wmai.diff.index, label: window.wmai.diff.label, notes: window.wmai.notes.length, track: window.wmai.current.trackUrl }));
  check(song.id === 'adxdl:catalog-fixture-0' && song.slot === 7 && song.label === 'Utage' && song.notes === 4, 'page entry lost Utage slot 7 playability');
  check(media.includes(api.entries[0].files.maidata) && media.includes(api.entries[0].files.audio) && media.includes(api.entries[0].media.cover_url), 'chart/audio/artwork did not load directly from original URLs');
  check(song.track === api.entries[0].files.audio, 'audio URL was rewritten to an API proxy');
  await p.locator('[data-act="start"]').click();
  await p.waitForFunction(() => window.wmai.state === 'playing');
  assertPagedOnly(api);
});

test('deep link beyond the first 60 resolves by ID only and plays Utage slot 7', async (p) => {
  const api = await installApi(p);
  await p.goto(`${TEST_BASE_URL}/play/${encodeURIComponent('adxdl:catalog-fixture-124')}`);
  await p.waitForFunction(() => window.wmai?.state === 'ready');
  check(api.requests.length === 1 && api.requests[0].url.pathname === '/api/catalog/catalog-fixture-124', 'deep link fetched a page/full library instead of one ID');
  const result = await p.evaluate(() => ({ id: window.wmai.entryId, slot: window.wmai.diff.index, notes: window.wmai.notes.length }));
  check(result.id === 'adxdl:catalog-fixture-124' && result.slot === 7 && result.notes === 4, 'off-page deep link failed to prepare Utage');
  await p.locator('[data-act="start"]').click();
  await p.waitForFunction(() => window.wmai.state === 'playing');
  assertPagedOnly(api);
});

test('bare catalog ID in the URL resolves like the prefixed form', async (p) => {
  const api = await installApi(p);
  await p.goto(`${TEST_BASE_URL}/play/catalog-fixture-124`);
  await p.waitForFunction(() => window.wmai?.state === 'ready');
  check(api.requests.length === 1 && api.requests[0].url.pathname === '/api/catalog/catalog-fixture-124', 'bare ID did not resolve through one detail request');
  const result = await p.evaluate(() => ({ id: window.wmai.entryId, notes: window.wmai.notes.length, path: location.pathname }));
  check(result.id === 'adxdl:catalog-fixture-124' && result.notes === 4, 'bare ID did not prepare the song');
  check(result.path === `/play/${encodeURIComponent('adxdl:catalog-fixture-124')}`, 'bare ID was not canonicalised in the address bar');
  await p.locator('[data-act="start"]').click();
  await p.waitForFunction(() => window.wmai.state === 'playing');
  assertPagedOnly(api);
});

test('bare ID naming a library song opens that package', async (p) => {
  const api = await installApi(p);
  const saved = await p.evaluate(async () => {
    const g = window.wmai;
    await g.applyRoute({ name: 'online' });
    await g.saveOnline(0);
    const entry = g.entries[0];
    await g.applyRoute({ name: 'select' });
    return entry.id;
  });
  const before = api.requests.length;
  await p.goto(`${TEST_BASE_URL}/play/${encodeURIComponent(saved)}`);
  await p.waitForFunction(() => window.wmai?.state === 'ready');
  const result = await p.evaluate(() => ({ id: window.wmai.entryId, path: location.pathname, stage: window.wmai.loadingStage }));
  check(result.id === saved && result.path === `/play/${encodeURIComponent(saved)}`, 'bare library ID did not open the package in place');
  check(result.stage === '谱面已就绪，正在准备音频', `bare library ID was treated as a catalog ID (stage: ${result.stage})`);
  check(api.requests.length === before, 'bare library ID still asked the catalog');
});

test('a source-site chart number opens the entry it belongs to', async (p) => {
  const entry = { ...fixtureEntry(1), id: '100022-in-chaos', page_url: 'https://adxdls.saop.cc/charts/100022' };
  const api = await installApi(p, [entry, fixtureEntry(2)]);
  await p.goto(`${TEST_BASE_URL}/play/100022`);
  await p.waitForFunction(() => window.wmai?.state === 'ready');
  check(api.requests.length === 1 && api.requests[0].url.pathname === '/api/catalog/100022', 'chart number did not resolve through one detail request');
  const result = await p.evaluate(() => ({ id: window.wmai.entryId, path: location.pathname }));
  check(result.id === 'adxdl:100022-in-chaos', 'chart number did not prepare its song');
  check(result.path === `/play/${encodeURIComponent('adxdl:100022-in-chaos')}`, 'chart number was not canonicalised in the address bar');
  assertPagedOnly(api);
});

test('a source-site chart number two entries claim stays a readable miss', async (p) => {
  const claimed = (index) => ({ ...fixtureEntry(index), id: `777-fixture-${index}`, page_url: 'https://adxdls.saop.cc/charts/777' });
  await installApi(p, [claimed(1), claimed(2)]);
  await p.goto(`${TEST_BASE_URL}/play/777`);
  await p.waitForFunction(() => window.wmai?.state === 'load-error');
  check((await p.evaluate(() => window.wmai.loadError)) === '没有这首曲子', 'ambiguous number did not stay a plain miss');
});

test('unknown bare ID reports a readable miss instead of a URI error', async (p) => {
  const api = await installApi(p);
  await p.goto(`${TEST_BASE_URL}/play/no-such-song`);
  await p.waitForFunction(() => window.wmai?.state === 'load-error');
  check((await p.evaluate(() => window.wmai.loadError)) === '没有这首曲子', 'bare miss did not use the plain not-found message');
  check(api.requests.length === 1 && api.requests[0].status === 404, 'bare miss did not make exactly one detail lookup');
  check(await p.locator('[data-act="back"]').isVisible(), 'bare miss stranded navigation');
});

test('a remote package URL is read as a package, not as a catalogue ID', async (p) => {
  const api = await installApi(p);
  // `readAdxUrl` expects a package body, so a plain text answer still proves which branch ran.
  await p.route('https://fixture.online.invalid/**', route => route.fulfill({ contentType: 'text/plain', body: 'not a package', headers: { 'access-control-allow-origin': '*' } }));
  const raw = 'url:https://fixture.online.invalid/100121/maidata.txt';
  await p.goto(`${TEST_BASE_URL}/play/${encodeURIComponent(raw)}`);
  await p.waitForFunction(() => window.wmai?.state === 'ready' || window.wmai?.state === 'load-error');
  const result = await p.evaluate(() => ({ path: location.pathname, error: window.wmai.loadError }));
  check(result.path === `/play/${encodeURIComponent(raw)}`, 'url: form was rewritten in the address bar');
  check(api.requests.length === 0, `url: form asked the catalogue (${api.requests.length} requests)`);
  check(!result.error.includes('目录'), `url: form reported a catalogue error: ${result.error}`);
});

test('unknown deep ID uses a single real 404 without downloading the library', async (p) => {
  const api = await installApi(p);
  await p.goto(`${TEST_BASE_URL}/play/${encodeURIComponent('adxdl:missing-fixture')}`);
  await p.waitForFunction(() => window.wmai?.state === 'load-error');
  check(api.requests.length === 1 && api.requests[0].status === 404 && api.requests[0].url.pathname.endsWith('/missing-fixture'), 'unknown ID did not preserve single-entry 404 semantics');
  check(await p.locator('[data-act="back"]').isVisible(), 'detail 404 stranded navigation');
  assertPagedOnly(api);
});

test('leaving aborts a delayed catalog response and it cannot replace a newer play route', async (p) => {
  const api = await installApi(p);
  await observeFetch(p, true);
  await openCatalog(p);
  const delayed = gate(), entered = gate();
  api.hold = async record => { if (record.url.searchParams.get('offset') === '60') { entered.release(); await delayed.promise; } };
  try {
    await p.locator('[data-act="catalogmore"]').click();
    await entered.promise;
    await p.locator('[data-act="back"]').click();
    await p.waitForFunction(() => window.wmai.state === 'select');
    await p.evaluate(() => window.wmai.applyRoute({ name: 'play', id: 'builtin:judgetest' }));
    await p.waitForFunction(() => window.wmai.state === 'ready');
    check(await p.evaluate(() => window.__catalogFetches.at(-1).aborted), 'leaving online did not cancel its request');
    delayed.release();
    await p.waitForFunction(() => window.__catalogFetches.at(-1).resolved);
    check(await p.evaluate(() => window.wmai.state === 'ready' && window.wmai.entryId === 'builtin:judgetest' && !document.querySelector('.wmai-search')), 'late catalog response stole the newer play screen');
    assertPagedOnly(api);
  } finally { delayed.release(); }
});

test('leaving during debounce cancels the queued search before any HTTP request', async (p) => {
  const api = await installApi(p);
  await openCatalog(p);
  await p.locator('.wmai-search').evaluate(input => {
    input.value = 'never send this';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  });
  await p.waitForFunction(() => window.wmai.state === 'select');
  await p.waitForTimeout(250); // Deliberately outwait the 180ms debounce deadline.
  check(api.requests.length === 1 && !api.requests[0].url.searchParams.get('q'), 'leaving failed to cancel the queued debounce request');
  check((await p.locator('.wmai-card h1').innerText()) === '选择乐曲', 'queued search redrew the departed online card');
  assertPagedOnly(api);
});

for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 360 }]) {
  test(`catalog actual card bounds, focused search and reachable 44px footer at ${viewport.width}x${viewport.height}`, async (p) => {
    const entries = Array.from({ length: 125 }, (_, i) => ({ ...fixtureEntry(i), title: `Long catalog title ${'曲目'.repeat(25)} ${i}`, artist: 'Long artist '.repeat(10) }));
    const api = await installApi(p, entries);
    await openCatalog(p);
    const geometry = await p.locator('.wmai-card').evaluate(card => {
      const b = card.getBoundingClientRect(), input = card.querySelector('input').getBoundingClientRect();
      const list = card.querySelector('.wmai-list');
      return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, width: innerWidth, height: innerHeight,
        inputX: input.x, inputRight: input.right, inputHeight: input.height, inputWidth: input.width, scroll: card.scrollWidth, client: card.clientWidth,
        listScroll: list.scrollWidth, listClient: list.clientWidth, docScroll: document.documentElement.scrollWidth };
    });
    console.info(`[catalog geometry ${viewport.width}x${viewport.height}] ${JSON.stringify(geometry)}`);
    check(geometry.x >= -1 && geometry.y >= -1 && geometry.right <= geometry.width + 1 && geometry.bottom <= geometry.height + 1, `actual catalog card escapes viewport: ${JSON.stringify(geometry)}`);
    check(geometry.docScroll <= geometry.width && geometry.scroll <= geometry.client + 1 && geometry.listScroll <= geometry.listClient + 1, 'catalog/card/list has horizontal overflow');
    check(geometry.inputX >= geometry.x && geometry.inputRight <= geometry.right, 'search input escapes card bounds');
    check(geometry.inputHeight >= 44 && geometry.inputWidth >= 44, `search input is under 44px: ${JSON.stringify(geometry)}`);
    await p.locator('.wmai-search').scrollIntoViewIfNeeded();
    check(await p.locator('.wmai-search').evaluate(input => {
      const b = input.getBoundingClientRect();
      return b.x >= 0 && b.y >= 0 && b.right <= innerWidth && b.bottom <= innerHeight
        && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === input;
    }), 'search input is clipped or not hittable');
    await p.locator('.wmai-search').fill('fixture-12');
    await p.waitForFunction(() => !window.wmai.onlineBusy && window.wmai.onlineQuery === 'fixture-12');
    check(await p.locator('.wmai-search').evaluate(input => input === document.activeElement), 'search response lost input focus');
    // Restore a pageable query so load more is focusable and genuinely clickable.
    await p.locator('.wmai-search').fill('');
    await waitRows(p, 60);
    for (const action of ['catalogrefresh', 'catalogmore', 'back']) {
      const button = p.locator(`button[data-act="${action}"]`);
      await button.scrollIntoViewIfNeeded();
      const box = await button.evaluate(el => {
        const b = el.getBoundingClientRect(), hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, height: b.height, width: b.width, reachable: hit === el || el.contains(hit) };
      });
      check(box.height >= 44 && box.width >= 44 && box.x >= 0 && box.y >= 0 && box.right <= viewport.width && box.bottom <= viewport.height && box.reachable, `footer ${action} is clipped/under 44px/not hittable: ${JSON.stringify(box)}`);
      await button.focus();
      check(await button.evaluate(el => document.activeElement === el), `${action} cannot receive keyboard focus`);
    }
    await p.locator('[data-act="catalogmore"]').focus();
    await p.keyboard.press('Tab');
    check(await p.locator('[data-act="back"]').evaluate(el => document.activeElement === el), 'footer keyboard traversal cannot reach back');
    await p.locator('[data-act="catalogmore"]').click();
    await waitRows(p, 120);
    assertPagedOnly(api);
  }, { viewport });
}

