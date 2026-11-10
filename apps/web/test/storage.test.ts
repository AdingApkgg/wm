import { IDBObjectStore } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { library, meta, type ScoreRecord, type SongRecord } from '../src/storage.ts';
import { requestResult, transactionDone, withFakeIDB } from './support/fake-idb.ts';

const score = (ach: number, extra: Partial<ScoreRecord> = {}): ScoreRecord => ({
  songId: 'song', diff: 3, ach, clear: 'clear', combo: 10, notes: 20, at: 1, ...extra,
});

const song = (id: string, addedAt: number, extra: Partial<SongRecord> = {}): SongRecord => ({
  id, name: `${id}.adx`, title: id, artist: 'artist', levels: { 0: '3', 3: '12+' }, addedAt, ...extra,
});

function outcome(promise: Promise<unknown>) {
  return promise.then(
    value => ({ status: 'fulfilled' as const, value }),
    reason => ({ status: 'rejected' as const, reason: reason as unknown }),
  );
}

describe('storage persistence', () => {
  // Break caught: missing persistence, wrong addedAt order, insert instead of upsert, or wrong delete key.
  it('persists CRUD across connections, orders by addedAt descending, and replaces duplicate ids', async () => {
    await withFakeIDB(async ({ idle, unclosedConnections }) => {
      expect(await library.songs()).toEqual([]);
      await library.put(song('a', 10));
      await library.put(song('b', 30));
      await library.put(song('c', 20));
      expect(await library.songs()).toEqual([song('b', 30), song('c', 20), song('a', 10)]);
      await library.put(song('a', 40, { title: 'replacement', levels: { 4: '14' } }));
      expect(await library.songs()).toEqual([
        song('a', 40, { title: 'replacement', levels: { 4: '14' } }), song('b', 30), song('c', 20),
      ]);
      await library.remove('c');
      await library.remove('missing');
      expect((await library.songs()).map(row => row.id)).toEqual(['a', 'b']);
      await library.remove('a');
      await library.remove('b');
      expect(await library.songs()).toEqual([]);
      await idle();
      expect(unclosedConnections()).toHaveLength(0);
    });
  });

  // Break caught: package/loose blobs dropped, converted to strings, or corrupted during storage.
  it('round-trips package and loose-media Blob bytes and MIME types', async () => {
    await withFakeIDB(async () => {
      await library.put(song('blob', 1, {
        bytes: new Blob([new Uint8Array([0, 255, 13, 10])], { type: 'application/octet-stream' }),
        loose: {
          maidata: '&title=音楽', audio: new Blob(['audio\u0000'], { type: 'audio/ogg' }),
          bg: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
        },
      }));
      const [stored] = await library.songs();
      expect(stored!.bytes).toBeInstanceOf(Blob);
      expect(stored!.bytes!.type).toBe('application/octet-stream');
      expect([...new Uint8Array(await stored!.bytes!.arrayBuffer())]).toEqual([0, 255, 13, 10]);
      expect(stored!.loose!.maidata).toBe('&title=音楽');
      expect(stored!.loose!.audio.type).toBe('audio/ogg');
      expect(await stored!.loose!.audio.text()).toBe('audio\u0000');
      expect(stored!.loose!.bg!.type).toBe('image/png');
      expect([...new Uint8Array(await stored!.loose!.bg!.arrayBuffer())]).toEqual([137, 80, 78, 71]);
    });
  });

  // Break caught: caching references rather than structured clones, or confusing meta keys/stores.
  it('isolates structured meta data from caller mutations and other keys/stores', async () => {
    await withFakeIDB(async () => {
      expect(await meta.get('absent')).toBeUndefined();
      const value = {
        nested: { ids: ['a', 'b'] }, date: new Date('2024-01-02T00:00:00Z'),
        map: new Map([['x', { count: 2 }]]), bytes: new Uint8Array([3, 4]),
      };
      const expected = structuredClone(value);
      await meta.set('same', value);
      value.nested.ids.push('mutated');
      value.date.setUTCFullYear(2030);
      value.map.get('x')!.count = 99;
      value.bytes[0] = 99;
      await meta.set('other', { untouched: true });
      await library.put(song('same', 1));
      const first = await meta.get<typeof value>('same');
      expect(first).toEqual(expected);
      first!.nested.ids.length = 0;
      first!.map.clear();
      first!.bytes[1] = 99;
      expect(await meta.get('same')).toEqual(expected);
      expect(await meta.get('other')).toEqual({ untouched: true });
      await meta.set('same', { replaced: true });
      expect(await meta.get('same')).toEqual({ replaced: true });
      expect(await meta.get('other')).toEqual({ untouched: true });
      expect(await library.songs()).toEqual([song('same', 1)]);
    });
  });

  // Break caught: missing compound key, reversed comparison, or overwriting metadata on equal scores.
  it('isolates scores by songId + diff and retains the whole record on lower/equal attempts', async () => {
    await withFakeIDB(async () => {
      expect(await library.scores()).toEqual([]);
      expect(await library.submit(score(90))).toBe(true);
      expect(await library.submit(score(89, { at: 2, clear: 'failed', combo: 0 }))).toBe(false);
      expect(await library.submit(score(90, { at: 3, clear: 'new', combo: 20 }))).toBe(false);
      expect(await library.scores()).toEqual([score(90)]);
      const otherDiff = score(20, { diff: 4 });
      const otherSong = score(10, { songId: 'other' });
      expect(await library.submit(otherDiff)).toBe(true);
      expect(await library.submit(otherSong)).toBe(true);
      const improved = score(91, { at: 4, clear: 'full-combo', combo: 20 });
      expect(await library.submit(improved)).toBe(true);
      expect(await library.scores()).toHaveLength(3);
      expect(await library.scores()).toEqual(expect.arrayContaining([improved, otherDiff, otherSong]));
    });
  });
  // Break caught: a separate read/check and write allows a lower concurrent attempt to win.
  it('keeps the maximum for concurrent submissions to the same key', async () => {
    await withFakeIDB(async ({ queueScoreSubmissions }) => {
      await library.scores();
      await queueScoreSubmissions(2, () => Promise.all([library.submit(score(100)), library.submit(score(1))]));
      expect(await library.scores()).toEqual([score(100)]);
    });
  });

  // Break caught: resolving a write request before its containing transaction commits.
  it.each([
    { name: 'library.put', write: () => library.put(song('aborted', 1)) },
    { name: 'meta.set', write: () => meta.set('aborted', { value: 1 }) },
    { name: 'library.submit', write: () => library.submit(score(100)) },
  ])('rejects $name when its successful request is followed by transaction abort', async ({ write }) => {
    await withFakeIDB(async ({ idle }) => {
      await library.songs(); // Finish schema creation before fault injection.
      const originalPut = IDBObjectStore.prototype.put;
      let injected = false;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
        const request = originalPut.call(this, value, key);
        if (!injected) {
          injected = true;
          request.addEventListener('success', () => this.transaction.abort(), { once: true });
        }
        return request;
      });
      const result = await outcome(write());
      await idle();
      expect(injected).toBe(true);
      expect(await library.songs()).toEqual([]);
      expect(await library.scores()).toEqual([]);
      expect(await meta.get('aborted')).toBeUndefined();
      expect(result).toMatchObject({ status: 'rejected' });
    });
  });

  it('rejects remove when the delete request succeeds but its transaction aborts', async () => {
    await withFakeIDB(async ({ idle }) => {
      await library.put(song('keep', 1));
      const originalDelete = IDBObjectStore.prototype.delete;
      vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key) {
        const request = originalDelete.call(this, key);
        request.addEventListener('success', () => this.transaction.abort(), { once: true });
        return request;
      });
      const result = await outcome(library.remove('keep'));
      await idle();
      expect(await library.songs()).toEqual([song('keep', 1)]);
      expect(result).toMatchObject({ status: 'rejected' });
    });
  });

  // Break caught: closing only on complete, not on aborted transactions.
  it('rejects an aborted pending request and closes its connection', async () => {
    await withFakeIDB(async ({ idle, unclosedConnections }) => {
      const originalPut = IDBObjectStore.prototype.put;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
        const request = originalPut.call(this, value, key);
        this.transaction.abort();
        return request;
      });
      await expect(meta.set('aborted', 1)).rejects.toMatchObject({ name: 'AbortError' });
      await idle();
      expect(await meta.get('aborted')).toBeUndefined();
      await idle();
      expect(unclosedConnections()).toHaveLength(0);
    });
  });

  // Break caught: synchronous structured-clone failure bypasses transaction/connection cleanup.
  it.each([
    { name: 'meta.set', write: () => meta.set('bad', { uncloneable: () => 1 }) },
    { name: 'library.put', write: () => library.put(song('bad', 1, { cover: (() => 1) as unknown as string })) },
  ])('closes connections after synchronous DataCloneError in $name', async ({ write }) => {
    await withFakeIDB(async ({ idle, unclosedConnections }) => {
      await expect(write()).rejects.toMatchObject({ name: 'DataCloneError' });
      await idle();
      expect(await meta.get('bad')).toBeUndefined();
      expect(await library.songs()).toEqual([]);
      await idle();
      expect(unclosedConnections()).toHaveLength(0);
    });
  });

  // Break caught: submit's asynchronous get callback loses the original put exception or leaks its connection.
  it('rejects the original DataCloneError from submit after get succeeds without writing or leaking', async () => {
    await withFakeIDB(async ({ idle, unclosedConnections }) => {
      const originalGet = IDBObjectStore.prototype.get;
      const originalPut = IDBObjectStore.prototype.put;
      let getSucceeded = false;
      let cloneError: unknown;
      vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key) {
        const request = originalGet.call(this, key);
        request.addEventListener('success', () => { getSucceeded = true; }, { once: true });
        return request;
      });
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
        try { return originalPut.call(this, value, key); }
        catch (error) { cloneError = error; throw error; }
      });
      const result = await outcome(library.submit(score(100, { clear: (() => 1) as unknown as string })));
      expect(getSucceeded).toBe(true);
      expect(cloneError).toMatchObject({ name: 'DataCloneError' });
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') expect(result.reason).toBe(cloneError);
      await idle();
      expect(unclosedConnections()).toHaveLength(0);
      expect(await library.scores()).toEqual([]);
    });
  });

  // Break caught: transaction creation failure leaks a connection or silently repairs an invalid v2 schema.
  it('rejects NotFoundError and closes the connection when an existing v2 database lacks scores', async () => {
    await withFakeIDB(async ({ factory, idle, unclosedConnections }) => {
      const opening = factory.open('wmai', 2);
      opening.addEventListener('upgradeneeded', () => {
        opening.result.createObjectStore('songs', { keyPath: 'id' });
      });
      const broken = await requestResult(opening);
      try {
        expect([...broken.objectStoreNames]).toEqual(['songs']);
      } finally {
        broken.close();
      }
      await expect(library.scores()).rejects.toMatchObject({ name: 'NotFoundError' });
      await idle();
      expect(unclosedConnections()).toHaveLength(0);
      const unchanged = await requestResult(factory.open('wmai'));
      try {
        expect(unchanged.version).toBe(2);
        expect([...unchanged.objectStoreNames]).toEqual(['songs']);
      } finally {
        unchanged.close();
      }
    });
  });

  // Break caught: destructive upgrade or failure to create v2 scores/meta alongside existing songs.
  it('upgrades an existing v1 songs database to v2 without losing songs', async () => {
    await withFakeIDB(async ({ factory, idle }) => {
      const opening = factory.open('wmai', 1);
      opening.addEventListener('upgradeneeded', () => {
        opening.result.createObjectStore('songs', { keyPath: 'id' });
      });
      const v1 = await requestResult(opening);
      try {
        const tx = v1.transaction('songs', 'readwrite');
        const committed = transactionDone(tx);
        tx.objectStore('songs').put(song('legacy', 123));
        await committed;
      } finally {
        v1.close();
      }
      expect(await library.songs()).toEqual([song('legacy', 123)]);
      await meta.set('upgraded', { ok: true });
      expect(await meta.get('upgraded')).toEqual({ ok: true });
      expect(await library.submit(score(80))).toBe(true);
      expect(await library.scores()).toEqual([score(80)]);
      await idle();
      const v2 = await requestResult(factory.open('wmai', 2));
      try {
        expect(v2.version).toBe(2);
        expect([...v2.objectStoreNames]).toEqual(['meta', 'scores', 'songs']);
        const tx = v2.transaction('songs');
        const committed = transactionDone(tx);
        expect(await requestResult(tx.objectStore('songs').get('legacy'))).toEqual(song('legacy', 123));
        await committed;
      } finally {
        v2.close();
      }
    });
  });
});
