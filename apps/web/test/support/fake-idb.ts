import { IDBDatabase, IDBFactory } from 'fake-indexeddb';
import { vi } from 'vitest';

export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), { once: true });
    request.addEventListener('error', () => reject(request.error), { once: true });
  });
}

export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => resolve(), { once: true });
    tx.addEventListener('abort', () => reject(tx.error ?? new DOMException('Aborted', 'AbortError')), { once: true });
  });
}

/** Each invocation (including each property sample) owns its factory and all real connections. */
export async function withFakeIDB<T>(body: (context: {
  factory: IDBFactory;
  idle: () => Promise<void>;
  unclosedConnections: () => IDBDatabase[];
  queueScoreSubmissions: <R>(count: number, submit: () => Promise<R>) => Promise<R>;
}) => Promise<T>): Promise<T> {
  const factory = new IDBFactory();
  const connections = new Set<IDBDatabase>();
  const closed = new Set<IDBDatabase>();
  const transactions = new Map<IDBTransaction, Promise<void>>();
  const originalOpen = IDBFactory.prototype.open;
  const originalTransaction = IDBDatabase.prototype.transaction;
  const originalClose = IDBDatabase.prototype.close;
  let onTransaction: ((tx: IDBTransaction) => void) | undefined;
  const observeTransaction = (tx: IDBTransaction) => {
    if (!transactions.has(tx)) {
      // Aborts are observed, not treated as successful operations. Tests assert API outcomes separately.
      transactions.set(tx, new Promise<void>(resolve => {
        tx.addEventListener('complete', () => resolve(), { once: true });
        tx.addEventListener('abort', () => resolve(), { once: true });
      }));
    }
  };
  const idle = async () => {
    let count: number;
    do {
      count = transactions.size;
      await Promise.all(transactions.values());
    } while (transactions.size !== count);
  };

  vi.stubGlobal('indexedDB', factory);
  vi.spyOn(IDBFactory.prototype, 'open').mockImplementation(function (this: IDBFactory, name, version) {
    const request = originalOpen.call(this, name, version);
    request.addEventListener('upgradeneeded', () => {
      connections.add(request.result);
      observeTransaction(request.transaction!);
    });
    request.addEventListener('success', () => connections.add(request.result));
    return request;
  });
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, names, mode, options) {
    const tx = originalTransaction.call(this, names, mode, options);
    observeTransaction(tx);
    onTransaction?.(tx);
    return tx;
  });
  vi.spyOn(IDBDatabase.prototype, 'close').mockImplementation(function (this: IDBDatabase) {
    originalClose.call(this);
    closed.add(this);
  });

  const queueScoreSubmissions = async <R>(count: number, submit: () => Promise<R>): Promise<R> => {
    // The caller creates the schema through the public API before entering this barrier.
    const db = await requestResult(factory.open('wmai', 2));
    const blocker = db.transaction('scores', 'readwrite');
    let queued = 0;
    let release = false;
    onTransaction = tx => {
      if (tx.objectStoreNames.contains('scores') && ++queued === count) release = true;
    };
    // A real pending request keeps the blocker active. No timer/microtask race or fake completion.
    const keepAlive = () => {
      const request = blocker.objectStore('scores').get(['barrier', -1]);
      request.addEventListener('success', () => { if (!release) keepAlive(); }, { once: true });
    };
    keepAlive();
    try {
      return await submit();
    } finally {
      release = true;
      onTransaction = undefined;
      db.close();
    }
  };

  try {
    return await body({ factory, idle, queueScoreSubmissions, unclosedConnections: () => [...connections].filter(db => !closed.has(db)) });
  } finally {
    try {
      await idle();
    } finally {
      for (const db of connections) originalClose.call(db);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  }
}
