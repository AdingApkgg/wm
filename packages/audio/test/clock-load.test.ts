import { afterEach, beforeEach, expect, test } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { AudioEngine } from '../src/clock';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Only browser/network boundaries are replaced; loadTrack and its state remain real.
class BrowserContext {
  destination = {};
  decodeAudioData = async (_data: ArrayBuffer) => ({ duration: 19 }) as AudioBuffer;
  createGain() { return { gain: { value: 1 }, connect() {} }; }
}

class BrowserAudio extends EventTarget {
  static instances: BrowserAudio[] = [];
  preload = '';
  src = '';
  duration = 73;
  listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  constructor() { super(); BrowserAudio.instances.push(this); }
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean) {
    if (listener) {
      const entries = this.listeners.get(type) ?? new Set();
      entries.add(listener);
      this.listeners.set(type, entries);
    }
    super.addEventListener(type, listener, options);
  }
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean) {
    if (listener) this.listeners.get(type)?.delete(listener);
    super.removeEventListener(type, listener, options);
  }
  pause() {}
  removeAttribute(name: string) { if (name === 'src') this.src = ''; }
  load() {}
}

const originals = { fetch: globalThis.fetch, Audio: globalThis.Audio, AudioContext: globalThis.AudioContext };
beforeEach(() => {
  BrowserAudio.instances = [];
  Object.assign(globalThis, {
    Audio: BrowserAudio,
    AudioContext: BrowserContext,
    fetch: async () => new Response(new Uint8Array([1])),
  });
});
afterEach(() => Object.assign(globalThis, originals));

async function setup() {
  const engine = new AudioEngine();
  await engine.init();
  return { engine, context: engine.context as unknown as BrowserContext };
}
function outcome(promise: Promise<void>) {
  return promise.then(() => 'resolved', (error: unknown) => error);
}
async function within<T>(promise: Promise<T>, ms = 200): Promise<T | 'pending'> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([promise, new Promise<'pending'>(resolve => {
      timer = setTimeout(() => resolve('pending'), ms);
    })]);
  } finally { clearTimeout(timer!); }
}
async function until(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i++) await sleep(1);
  expect(predicate()).toBe(true);
}
function expectReleased(el: BrowserAudio) {
  expect(el.src).toBe('');
  expect([...el.listeners.values()].every(entries => entries.size === 0)).toBe(true);
}

// Catches ignoring the public signal, including dependencies that ignore fetch's signal.
test('abort promptly rejects a stalled fetch without entering media fallback', async () => {
  const { engine } = await setup();
  const request = deferred<Response>();
  let fetchSignal: AbortSignal | null | undefined;
  globalThis.fetch = ((_url, init) => { fetchSignal = init?.signal; return request.promise; }) as typeof fetch;
  const controller = new AbortController();
  const result = outcome(engine.loadTrack('/slow', controller.signal));
  controller.abort();
  expect(await within(result)).toMatchObject({ name: 'AbortError' });
  expect(fetchSignal?.aborted).toBe(true);
  request.reject(new TypeError('late network failure'));
  await sleep(1);
  expect(BrowserAudio.instances).toHaveLength(0);
  expect(engine.duration).toBe(0);
});

test('an already aborted request leaves the current track intact', async () => {
  const { engine } = await setup();
  await engine.loadTrack('/current'); // Legacy one-argument call.
  const controller = new AbortController();
  controller.abort();
  expect(await outcome(engine.loadTrack('/cancelled', controller.signal))).toMatchObject({ name: 'AbortError' });
  expect(engine.duration).toBe(19);
});

// Removing the post-decode cancellation check would let the old buffer win.
test('a newer load wins even when the older decode completes later', async () => {
  const { engine, context } = await setup();
  const oldDecode = deferred<AudioBuffer>();
  let decoding = false;
  context.decodeAudioData = () => { decoding = true; return oldDecode.promise; };
  const oldResult = outcome(engine.loadTrack('/old'));
  await until(() => decoding);
  context.decodeAudioData = async () => ({ duration: 31 }) as AudioBuffer;
  await engine.loadTrack('/new');
  oldDecode.resolve({ duration: 97 } as AudioBuffer);
  expect(await within(oldResult)).toMatchObject({ name: 'AbortError' });
  await sleep(1);
  expect(engine.duration).toBe(31);
  expect(BrowserAudio.instances).toHaveLength(0);
});

for (const failure of ['cors', 'decode', 'http'] as const) {
  test(`${failure} failure still streams after canplay`, async () => {
    const { engine, context } = await setup();
    if (failure === 'cors') globalThis.fetch = async () => { throw new TypeError('CORS'); };
    if (failure === 'http') globalThis.fetch = async () => new Response(null, { status: 403 });
    if (failure === 'decode') context.decodeAudioData = async () => { throw new DOMException('bad audio', 'EncodingError'); };
    const result = outcome(engine.loadTrack('/stream'));
    await until(() => BrowserAudio.instances.length === 1);
    const el = BrowserAudio.instances[0]!;
    expect(engine.duration).toBe(0); // Not playable until readiness succeeds.
    el.dispatchEvent(new Event('canplay'));
    expect(await within(result)).toBe('resolved');
    expect(engine.duration).toBe(73);
    expect([...el.listeners.values()].every(entries => entries.size === 0)).toBe(true);
  }, 1000);
}

for (const ending of ['abort', 'error', 'supersede'] as const) {
  test(`media ${ending} releases pending media and ignores late events`, async () => {
    const { engine } = await setup();
    globalThis.fetch = async () => { throw new TypeError('CORS'); };
    const controller = new AbortController();
    const result = outcome(engine.loadTrack('/stream', controller.signal));
    await until(() => BrowserAudio.instances.length === 1);
    const el = BrowserAudio.instances[0]!;
    if (ending === 'error') el.dispatchEvent(new Event('error'));
    else if (ending === 'abort') controller.abort();
    globalThis.fetch = async () => new Response(new Uint8Array([1]));
    if (ending === 'supersede') await engine.loadTrack('/new');
    const error = await within(result);
    expect(error).toBeInstanceOf(Error);
    if (ending !== 'error') expect(error).toMatchObject({ name: 'AbortError' });
    expectReleased(el);
    el.dispatchEvent(new Event('canplay'));
    el.dispatchEvent(new Event('error'));
    if (ending !== 'supersede') await engine.loadTrack('/new');
    expect(engine.duration).toBe(19);
  });
}

// Readiness must not leave playable media behind if cancellation wins before loadTrack settles.
test('abort immediately after canplay rejects and releases the media', async () => {
  const { engine } = await setup();
  globalThis.fetch = async () => { throw new TypeError('CORS'); };
  const controller = new AbortController();
  const result = outcome(engine.loadTrack('/stream', controller.signal));
  await until(() => BrowserAudio.instances.length === 1);
  const el = BrowserAudio.instances[0]!;
  el.dispatchEvent(new Event('canplay'));
  controller.abort();
  expect(await within(result)).toMatchObject({ name: 'AbortError' });
  expect(engine.duration).toBe(0);
  expectReleased(el);
});

test('a fetch AbortError is not treated as a CORS failure', async () => {
  const { engine } = await setup();
  globalThis.fetch = async () => { throw new DOMException('aborted', 'AbortError'); };
  const result = outcome(engine.loadTrack('/aborted'));
  expect(await within(result)).toMatchObject({ name: 'AbortError' });
  expect(BrowserAudio.instances).toHaveLength(0);
});

// A single wall-clock deadline must cover fetch, body reading, decode and canplay.
// Real timers intentionally avoid mocking anything beyond browser/network boundaries.
test('the whole load is bounded even if fetch, body, decode or canplay never settles', async () => {
  const cases = await Promise.all(['fetch', 'body', 'decode', 'media'].map(async stage => {
    const { engine, context } = await setup();
    if (stage === 'decode') context.decodeAudioData = () => new Promise(() => {});
    return { stage, engine };
  }));
  const stalled = deferred<Response>();
  globalThis.fetch = (async (url: string) => {
    if (url === '/fetch') return stalled.promise; // Ignores abort deliberately.
    if (url === '/body') {
      const response = new Response(new Uint8Array([1]));
      response.arrayBuffer = () => new Promise(() => {});
      return response;
    }
    if (url === '/media') throw new TypeError('CORS');
    return new Response(new Uint8Array([1]));
  }) as typeof fetch;
  const results = cases.map(({ stage, engine }) => outcome(engine.loadTrack(`/${stage}`)));
  const values = await Promise.all(results.map(result => within(result, 15_500)));
  for (const value of values) expect(value).toMatchObject({ name: 'TimeoutError' });
  expect(BrowserAudio.instances).toHaveLength(1);
  expectReleased(BrowserAudio.instances[0]!);
  stalled.reject(new TypeError('late failure'));
  await sleep(1);
  for (const { engine } of cases) expect(engine.duration).toBe(0);
  expect(BrowserAudio.instances).toHaveLength(1);
}, 17_000);
