import { Hono } from 'hono';
import type { Context } from 'hono';
import { ApiError, CatalogStore, digest, findCatalogEntry, searchCatalog, VALID_ID } from './catalog';

const badQuery = () => new ApiError(400, 'INVALID_QUERY', '查询参数无效');
function params(c: Context, detail = false) {
  const query = new URL(c.req.url).searchParams;
  const allowed = new Set(detail ? ['revision', 'refresh'] : ['q', 'offset', 'limit', 'revision', 'refresh']);
  for (const key of query.keys()) if (!allowed.has(key) || query.getAll(key).length !== 1) throw badQuery();
  const q = query.get('q') ?? '';
  if (q.length > 128) throw badQuery();
  function integer(key: string, fallback: number, min: number, max: number): number {
    const value = query.get(key);
    if (value === null) return fallback;
    if (!/^\d+$/.test(value) || value.length > 10) throw badQuery();
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw badQuery();
    return n;
  }
  const revision = query.get('revision');
  if (revision !== null && (!revision || revision.length > 128)) throw badQuery();
  const refresh = query.get('refresh');
  if (refresh !== null && refresh !== '1') throw badQuery();
  return { q, offset: integer('offset', 0, 0, 1_000_000), limit: integer('limit', 60, 1, 60), revision, force: refresh === '1' };
}
function checkRevision(expected: string | null, actual: string) {
  if (expected !== null && expected !== actual) throw new ApiError(409, 'CATALOG_CHANGED', '目录已更新，请重新加载第一页');
}
function success(c: Context, body: unknown, revision: string, stale: boolean, force: boolean): Response {
  const etag = `"${digest({ body, revision, stale })}"`;
  c.header('ETag', etag);
  c.header('Cache-Control', force || stale ? 'no-store' : 'public, max-age=30');
  c.header('X-Catalog-Revision', revision);
  c.header('X-Catalog-Stale', String(stale));
  if (stale) c.header('Warning', '110 - "Response is stale"');
  const conditional = c.req.header('If-None-Match');
  if (conditional?.split(',').some(value => value.trim() === '*' || value.trim().replace(/^W\//, '') === etag)) {
    return c.body(null, 304);
  }
  return c.json(body);
}

export function createApp(store: CatalogStore): Hono {
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      c.header('Allow', 'GET, HEAD');
      c.header('Cache-Control', 'no-store');
      return c.json({ error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 GET 和 HEAD' } }, 405);
    }
    await next();
  });
  app.onError((error, c) => {
    c.header('Cache-Control', 'no-store');
    if (error instanceof ApiError) return c.json({ error: { code: error.code, message: error.message } }, error.status);
    return c.json({ error: { code: 'INTERNAL_ERROR', message: '服务暂时不可用' } }, 500);
  });
  app.notFound(c => {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: { code: 'NOT_FOUND', message: '接口或目录条目不存在' } }, 404);
  });
  app.get('/api/health', c => {
    c.header('Cache-Control', 'no-store');
    return c.json({ status: 'ok' });
  });
  app.get('/api/catalog', async c => {
    const options = params(c);
    const result = await store.get(options.force);
    checkRevision(options.revision, result.revision);
    const matches = searchCatalog(result.catalog.entries, options.q);
    const entries = matches.slice(options.offset, options.offset + options.limit);
    const next = options.offset + entries.length;
    return success(c, {
      generatedAt: result.catalog.generatedAt,
      attribution: result.catalog.attribution,
      source: result.catalog.source,
      entries,
      total: result.catalog.entries.length,
      matched: matches.length,
      offset: options.offset,
      nextOffset: next < matches.length ? next : null,
      revision: result.revision,
      stale: result.stale,
    }, result.revision, result.stale, options.force);
  });
  app.get('/api/catalog/:id', async c => {
    const id = c.req.param('id');
    if (!VALID_ID.test(id)) throw new ApiError(400, 'INVALID_ID', '目录 ID 无效');
    const options = params(c, true);
    const result = await store.get(options.force);
    checkRevision(options.revision, result.revision);
    const entry = findCatalogEntry(result.catalog.entries, id);
    if (!entry) throw new ApiError(404, 'NOT_FOUND', '目录条目不存在');
    return success(c, entry, result.revision, result.stale, options.force);
  });
  return app;
}
