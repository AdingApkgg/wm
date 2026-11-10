/**
 * The local song library: imported `.adx` packages and best scores, kept in IndexedDB so they
 * survive a reload. Packages are stored as their original bytes — unpacking happens on play.
 */
const DB_NAME = 'wmai';
const DB_VERSION = 2;

export interface SongRecord {
  id: string;
  name: string;
  title: string;
  artist: string;
  /** Level string per difficulty index, sparse. */
  levels: Record<number, string>;
  /** The original `.adx` package, for imported files. */
  bytes?: Blob;
  /** Loose media, for songs saved out of the online catalogue. */
  loose?: { maidata: string; audio: Blob; bg?: Blob };
  /** Small cover as a data URL, for the list. */
  cover?: string;
  addedAt: number;
}

export interface ScoreRecord {
  songId: string;
  diff: number;
  ach: number;
  clear: string;
  combo: number;
  notes: number;
  at: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('scores')) db.createObjectStore('scores', { keyPath: ['songId', 'diff'] });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Read the operation's result only after commit, and release every opened connection. */
function withStore<T>(
  store: string, mode: IDBTransactionMode,
  work: (s: IDBObjectStore, abort: (reason: unknown) => void) => () => T,
): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try { tx = db.transaction(store, mode); }
    catch (error) { db.close(); reject(error); return; }
    let failure: unknown;
    let result: () => T;
    const abort = (reason: unknown) => {
      failure = reason;
      try { tx.abort(); }
      catch { db.close(); reject(reason); }
    };
    tx.onabort = () => {
      db.close();
      reject(failure ?? tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
    };
    tx.oncomplete = () => {
      db.close();
      try { resolve(result()); } catch (error) { reject(error); }
    };
    try { result = work(tx.objectStore(store), abort); }
    catch (error) { abort(error); }
  }));
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return withStore(store, mode, s => {
    const request = fn(s);
    return () => request.result;
  });
}

export const library = {
  async songs(): Promise<SongRecord[]> {
    const all = await run<SongRecord[]>('songs', 'readonly', (s) => s.getAll());
    return all.sort((a, b) => b.addedAt - a.addedAt);
  },

  async put(song: SongRecord): Promise<void> {
    await run('songs', 'readwrite', (s) => s.put(song));
  },

  async remove(id: string): Promise<void> {
    await run('songs', 'readwrite', (s) => s.delete(id));
  },

  async scores(): Promise<ScoreRecord[]> {
    return run<ScoreRecord[]>('scores', 'readonly', (s) => s.getAll());
  },

  /** Keeps whichever attempt scored higher. */
  async submit(score: ScoreRecord): Promise<boolean> {
    // One readwrite transaction serializes competing attempts before reading the best.
    return withStore('scores', 'readwrite', (s, abort) => {
      let saved = false;
      const request = s.get([score.songId, score.diff]) as IDBRequest<ScoreRecord | undefined>;
      request.onsuccess = () => {
        if (request.result && request.result.ach >= score.ach) return;
        try { s.put(score); saved = true; }
        catch (error) { abort(error); }
      };
      return () => saved;
    });
  },
};

/** Small key-value corner of the same database, for things like the cached online catalog. */
export const meta = {
  get<T>(key: string): Promise<T | undefined> {
    return run<T | undefined>('meta', 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
  },
  async set(key: string, value: unknown): Promise<void> {
    await run('meta', 'readwrite', (s) => s.put(value, key));
  },
};

/** Stable id for a package, so re-importing the same file updates rather than duplicates it. */
export async function packageId(bytes: ArrayBuffer, name: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice(0, 1 << 16));
  const hex = [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex}:${bytes.byteLength}:${name}`;
}
