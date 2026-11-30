import { fileURLToPath } from 'node:url';
import { browserTests, check } from './support/browser-tests.ts';

const moduleUrl = `/@fs${fileURLToPath(new URL('../../../packages/audio/src/button-cue.ts', import.meta.url))}`;
const test = browserTests({
  path: '/play/builtin%3Ajudgetest', state: 'ready',
  setup: async p => {
    // Unlock the real Game transport with user activation; pause music, not its Context.
    await p.locator('[data-act="start"]').tap();
    await p.waitForFunction(() => window.wmai.audio.context?.state === 'running');
    await p.evaluate(() => window.wmai.pause());
    check(await p.evaluate(() => window.wmai.audio.context.state === 'running'), 'pause suspended the shared Context');
    await p.evaluate(async url => {
      const { ButtonCueBank } = await new Function('url', 'return import(url)')(url);
      const ctx = window.wmai.audio.context, out = window.wmai.audio.output;
      const restorers = [], contexts = [], nodes = [], buffers = [], listeners = [], removed = [];
      const subscriptions = new Map();
      const assert = (ok, message) => { if (!ok) throw new Error(message); };
      const patch = (object, key, value) => {
        const descriptor = Object.getOwnPropertyDescriptor(object, key);
        Object.defineProperty(object, key, { configurable: true, writable: true, value });
        restorers.push(() => descriptor ? Object.defineProperty(object, key, descriptor) : delete object[key]);
      };
      // All spies forward to native Web Audio, and are restored even after assertion failures.
      const watch = context => {
        subscriptions.set(context, new Set());
        const create = context.createBufferSource, buffer = context.createBuffer;
        const add = context.addEventListener, remove = context.removeEventListener;
        patch(context, 'createBuffer', function (...args) {
          const value = buffer.apply(this, args); buffers.push(value); return value;
        });
        patch(context, 'createBufferSource', function (...args) {
          const node = create.apply(this, args);
          const record = { node, starts: [], stops: [], outputs: [], disconnects: 0 };
          nodes.push(record);
          for (const key of ['start', 'stop', 'connect', 'disconnect']) {
            const native = node[key];
            patch(node, key, function (...args) {
              if (key === 'start') record.starts.push({ args, time: context.currentTime });
              if (key === 'stop') record.stops.push(args);
              if (key === 'connect') record.outputs.push(args[0]);
              if (key === 'disconnect') record.disconnects++;
              return native.apply(this, args);
            });
          }
          return node;
        });
        patch(context, 'addEventListener', function (type, listener, ...rest) {
          if (type === 'statechange') {
            listeners.push({ context, listener }); subscriptions.get(context).add(listener);
          }
          return add.call(this, type, listener, ...rest);
        });
        patch(context, 'removeEventListener', function (type, listener, ...rest) {
          if (type === 'statechange') {
            removed.push({ context, listener }); subscriptions.get(context).delete(listener);
          }
          return remove.call(this, type, listener, ...rest);
        });
      };
      // Native operations/events have a local bound, independent of the harness timeout.
      const bounded = (promise, label) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`native timeout: ${label}`)), 2000);
        promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
      });
      const ended = node => bounded(new Promise(resolve => node.addEventListener('ended', resolve, { once: true })), 'ended');
      const waitFor = async (predicate, label) => {
        const deadline = performance.now() + 2000;
        while (!predicate()) {
          assert(performance.now() < deadline, `native timeout: ${label}`);
          await new Promise(resolve => setTimeout(resolve, 5));
        }
      };
      watch(ctx);
      window.__cue = {
        ButtonCueBank, ctx, out, nodes, buffers, listeners, removed, subscriptions, assert, patch, watch, bounded, ended, waitFor,
        bank: new ButtonCueBank(),
        async secondary() {
          const context = new AudioContext(); contexts.push(context); watch(context);
          await bounded(context.resume(), 'secondary resume'); return context;
        },
        async cleanup() {
          this.bank.stop();
          for (const { node } of nodes) {
            try { AudioScheduledSourceNode.prototype.stop.call(node); } catch {}
            try { AudioNode.prototype.disconnect.call(node); } catch {}
          }
          for (const restore of restorers.reverse()) restore();
          for (const context of contexts) {
            if (context.state !== 'closed') await bounded(context.close(), 'secondary close');
          }
        },
      };
    }, moduleUrl);
  },
});

// Catches lazy/silent/loud/long buffers, wrong routing, reused one-shot nodes or burst throttling.
test('prepares an independent quiet short click and starts every rapid press on the shared graph', async p => {
  await p.evaluate(async () => {
    const f = window.__cue, { bank, ctx, out, assert } = f;
    try {
      assert(bank.play() === undefined, 'uninitialized play must be dropped');
      bank.stop();
      const constructors = [];
      for (const name of ['AudioContext', 'OfflineAudioContext']) {
        const Native = window[name];
        f.patch(window, name, new Proxy(Native, { construct(target, args) {
          constructors.push(name); return Reflect.construct(target, args);
        } }));
      }
      const controls = [];
      for (const name of ['resume', 'close']) {
        const native = ctx[name];
        f.patch(ctx, name, function (...args) { controls.push(name); return native.apply(this, args); });
      }
      assert(bank.init(ctx, out) === undefined, 'init must prepare synchronously');
      assert(f.buffers.length === 1, 'init must pregenerate one buffer');
      const before = f.buffers.length;
      const sources = Array.from({ length: 24 }, () => bank.play());
      assert(sources.every(node => node instanceof AudioBufferSourceNode), 'rapid presses were swallowed');
      assert(new Set(sources).size === 24, 'a one-shot source was reused');
      const buffer = sources[0].buffer, data = buffer.getChannelData(0);
      assert(buffer instanceof AudioBuffer && buffer.numberOfChannels === 1, 'missing mono PCM');
      assert(buffer.sampleRate === ctx.sampleRate && buffer.duration >= 0.010 && buffer.duration <= 0.014, 'click is not about 12ms');
      assert([...data].every(Number.isFinite), 'non-finite PCM');
      const peak = Math.max(...data.map(Math.abs));
      assert(peak > 0.001 && peak <= 0.1, `silent or excessive amplitude: ${peak}`);
      assert(Math.abs(data[0]) < 0.001 && Math.abs(data[data.length - 1]) < 0.001, 'click lacks softened boundaries');
      assert(![...window.wmai.sfx.buffers.values()].includes(buffer), 'borrowed a hit/guide buffer');
      assert(f.buffers.length === before && sources.every(node => node.buffer === buffer), 'play regenerated PCM');
      for (const record of f.nodes) {
        assert(record.node.context === ctx && record.outputs.length === 1 && record.outputs[0] === out, 'not using supplied ctx/output');
        assert(record.starts.length === 1, 'source did not start exactly once');
        const { args, time } = record.starts[0];
        assert(args[0] === 0 || Math.abs(args[0] - time) < 0.003, 'cue was queued for later');
      }
      assert(constructors.length === 0 && controls.length === 0, 'bank took ownership of a Context');
      assert(ctx.state === 'running', 'bank changed shared Context state');
    } finally { await f.cleanup(); }
  });
});

// Catches global graph teardown, non-immediate cancellation, or retained stopped sources.
test('stop cancels only its own sources immediately and is repeatable', async p => {
  await p.evaluate(async () => {
    const f = window.__cue, { bank, ctx, out, assert } = f;
    try {
      const other = ctx.createBufferSource();
      other.buffer = ctx.createBuffer(1, 128, ctx.sampleRate); other.loop = true;
      other.connect(out); other.start(0);
      const foreign = f.nodes[0];
      bank.init(ctx, out);
      const sources = Array.from({ length: 4 }, () => bank.play());
      sources.forEach(node => { node.loop = true; });
      bank.stop();
      for (const record of f.nodes.slice(1)) {
        assert(record.stops.length === 1 && (record.stops[0][0] ?? 0) === 0, 'stop did not cancel immediately');
        assert(record.disconnects === 1 && record.node.onended === null, 'stop retained graph/handler');
      }
      bank.stop();
      assert(f.nodes.slice(1).every(record => record.stops.length === 1 && record.disconnects === 1), 'stopped nodes retained');
      assert(foreign.stops.length === 0 && foreign.disconnects === 0, 'bank touched an unrelated source');
      assert(bank.play() instanceof AudioBufferSourceNode, 'stop disabled subsequent input');
      assert(ctx.state === 'running', 'stop suspended/closed shared Context');
    } finally { await f.cleanup(); }
  });
});

// Catches ended nodes remaining tracked, including a handler that overwrites consumers' listeners.
test('natural native ended releases the source without a later stop touching it', async p => {
  await p.evaluate(async () => {
    const f = window.__cue, { bank, ctx, out, assert } = f;
    try {
      bank.init(ctx, out);
      const node = bank.play(), completion = f.ended(node), record = f.nodes[0];
      await completion;
      assert(record.disconnects === 1 && node.onended === null, 'ended retained source/handler');
      bank.stop();
      assert(record.stops.length === 0 && record.disconnects === 1, 'ended source remained tracked');
    } finally { await f.cleanup(); }
  });
});

// Catches suspended starts accumulating in the native graph, auto-resume, or missed state cleanup.
test('suspend stops active cues and drops presses without replay after real resume', async p => {
  await p.evaluate(async () => {
    const f = window.__cue, { bank, ctx, out, assert } = f;
    let resumeCalls = 0;
    const resume = ctx.resume;
    try {
      bank.init(ctx, out);
      const node = bank.play(); node.loop = true;
      const record = f.nodes[0];
      await f.bounded(ctx.suspend(), 'suspend');
      // Wait for the real statechange, not a synthetic event or replacement state getter.
      await f.waitFor(() => record.disconnects > 0, 'statechange cleanup');
      assert(record.stops.length === 1 && node.onended === null, 'suspend did not stop active cue');
      f.patch(ctx, 'resume', function (...args) { resumeCalls++; return resume.apply(this, args); });
      const before = f.nodes.length;
      for (let i = 0; i < 20; i++) assert(bank.play() === undefined, 'suspended input was accepted');
      assert(ctx.state === 'suspended' && resumeCalls === 0 && f.nodes.length === before, 'bank resumed or queued sources');
      await f.bounded(resume.call(ctx), 'resume');
      await new Promise(resolve => setTimeout(resolve, 80));
      assert(f.nodes.length === before && record.starts.length === 1, 'discarded presses replayed');
      assert(bank.play() instanceof AudioBufferSourceNode, 'fresh input after resume was lost');
    } finally {
      if (ctx.state === 'suspended') await f.bounded(resume.call(ctx), 'cleanup resume');
      await f.cleanup();
    }
  });
});

// Catches leaked old listeners, duplicate init subscriptions, or an old Context stopping new audio.
test('switching Context cancels old nodes and detaches its statechange listener', async p => {
  await p.evaluate(async () => {
    const f = window.__cue, { bank, ctx, out, assert } = f;
    const originalOwner = ctx.onstatechange;
    try {
      let ownerEvents = 0;
      const owner = () => { ownerEvents++; };
      ctx.onstatechange = owner;
      bank.init(ctx, out);
      const old = bank.play(); old.loop = true;
      const oldRecord = f.nodes[0], listener = f.listeners.find(item => item.context === ctx)?.listener;
      assert(listener && ctx.onstatechange === owner, 'bank clobbered owner state listener');
      const next = await f.secondary();
      bank.init(next, next.destination);
      assert(oldRecord.stops.length === 1 && oldRecord.disconnects === 1, 'switch left old cue active');
      assert(f.removed.some(item => item.context === ctx && item.listener === listener), 'old state listener not removed');
      // Reinitializing the same graph must not leave duplicate listeners either.
      bank.init(next, next.destination);
      assert(f.subscriptions.get(next).size === 1, 'reinit accumulated state listeners');
      const fresh = bank.play(); fresh.loop = true;
      const record = f.nodes[f.nodes.length - 1];
      assert(fresh.context === next && record.outputs[0] === next.destination, 'switch kept old graph');
      await f.bounded(ctx.suspend(), 'old suspend');
      await new Promise(resolve => setTimeout(resolve, 50));
      assert(ownerEvents > 0 && ctx.onstatechange === owner, 'owner listener stopped receiving state changes');
      assert(record.stops.length === 0 && record.disconnects === 0, 'old Context stopped new cue');
      await f.bounded(next.close(), 'new close');
      await f.waitFor(() => record.disconnects > 0, 'closed cleanup');
      assert(record.stops.length === 1 && bank.play() === undefined, 'closed Context was not cleaned/guarded');
    } finally {
      if (ctx.state === 'suspended') await f.bounded(ctx.resume(), 'old cleanup resume');
      ctx.onstatechange = originalOwner;
      await f.cleanup();
    }
  });
});

// Catches exceptions escaping input, partial graph leaks, and one broken node aborting all cleanup.
test('native creation/connect/start failures return undefined and cleanup survives per-node exceptions', async p => {
  await p.evaluate(async () => {
    const f = window.__cue, { bank, ctx, out, assert } = f;
    try {
      const other = await f.secondary();
      bank.init(ctx, other.destination); // Real native cross-Context connect must fail.
      assert(bank.play() === undefined, 'cross-Context native failure escaped/returned success');
      const failedConnect = f.nodes[0];
      assert(failedConnect.disconnects === 1 && failedConnect.node.onended === null, 'failed connect retained source');
      bank.init(ctx, out);
      const create = ctx.createBufferSource;
      f.patch(ctx, 'createBufferSource', function () { throw new DOMException('allocation fault', 'NotSupportedError'); });
      assert(bank.play() === undefined, 'creation failure escaped input');
      f.patch(ctx, 'createBufferSource', function (...args) {
        const node = create.apply(this, args), start = node.start;
        f.patch(node, 'start', function (...values) {
          start.apply(this, values);
          return start.apply(this, values); // Native one-shot InvalidStateError after actually starting.
        });
        return node;
      });
      assert(bank.play() === undefined, 'native start failure escaped/returned success');
      const failedStart = f.nodes[f.nodes.length - 1];
      assert(failedStart.stops.length === 1 && failedStart.disconnects === 1 && failedStart.node.onended === null, 'failed start left audible/tracked source');
      f.patch(ctx, 'createBufferSource', create);
      const a = bank.play(), b = bank.play(); a.loop = b.loop = true;
      const records = f.nodes.slice(-2), stop = a.stop, disconnect = a.disconnect;
      f.patch(a, 'stop', function (...args) { stop.apply(this, args); throw new Error('stop fault'); });
      f.patch(a, 'disconnect', function (...args) { disconnect.apply(this, args); throw new Error('disconnect fault'); });
      bank.stop();
      assert(records.every(r => r.stops.length === 1 && r.disconnects === 1 && r.node.onended === null), 'one broken node prevented cleanup of the rest');
      bank.stop();
      assert(records.every(r => r.stops.length === 1 && r.disconnects === 1), 'failed cleanup retained tracked nodes');
      assert(failedConnect.disconnects === 1 && failedStart.disconnects === 1, 'failed play stayed tracked');
      assert(bank.play() instanceof AudioBufferSourceNode && ctx.state === 'running', 'failure poisoned future input');
    } finally { await f.cleanup(); }
  });
});
