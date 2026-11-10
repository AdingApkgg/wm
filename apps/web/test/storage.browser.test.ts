import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { library, meta, type ScoreRecord } from '../src/storage';

// Native Chromium counterpart to fake-indexeddb. This origin/context is owned by
// Vitest, not the running application or its real user library.
let connections: IDBDatabase[];
function removeTestDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('wmai');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Test database deletion blocked by a leaked connection'));
  });
}

beforeEach(async () => {
  await removeTestDatabase();
  connections = [];
  const open = indexedDB.open.bind(indexedDB);
  vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
    const request = open(...args);
    request.addEventListener('success', () => connections.push(request.result));
    return request;
  });
});
afterEach(async () => {
  for (const connection of connections) connection.close();
  vi.restoreAllMocks();
  await removeTestDatabase();
});

const score = (ach: number): ScoreRecord => ({
  songId: 'native-storage-fixture', diff: 5, ach, clear: 'CLEAR', combo: 10, notes: 12, at: 1,
});

test('concurrent native submissions cannot overwrite the best score with a lower one', async () => {
  await Promise.all([library.submit(score(100.9)), library.submit(score(90))]);
  expect(await library.scores()).toEqual([score(100.9)]);
});

test('request success followed by a native transaction abort is not reported as saved', async () => {
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
    const request = put.apply(this, args);
    request.addEventListener('success', () => request.transaction!.abort(), { once: true });
    return request;
  });
  await expect(meta.set('must-rollback', { value: 1 })).rejects.toMatchObject({ name: 'AbortError' });
  expect(await meta.get('must-rollback')).toBeUndefined();
});

test('native committed songs retain Blob bytes after the API operation settles', async () => {
  const song = {
    id: 'native-blob-fixture', name: 'fixture.adx', title: 'Fixture', artist: 'Test',
    levels: { 5: '12' }, bytes: new Blob([new Uint8Array([0, 1, 127, 255])]), addedAt: 1,
  };
  await library.put(song);
  const rows = await library.songs();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: song.id, levels: song.levels });
  expect([...new Uint8Array(await rows[0].bytes!.arrayBuffer())]).toEqual([0, 1, 127, 255]);
});
