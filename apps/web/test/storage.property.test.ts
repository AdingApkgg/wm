import fc from 'fast-check';
import { expect, it } from 'vitest';
import { propertyOptions } from '../../../test/property-options.ts';
import { library, meta, type SongRecord } from '../src/storage.ts';
import { withFakeIDB } from './support/fake-idb.ts';

const id = fc.constantFrom('a', 'b', 'c', 'd');
const text = fc.string({ maxLength: 12 });

// Break caught: lost updates, incorrect deletes, sorting ascending, or returning mutable cached records.
it('models bounded random song CRUD and descending addedAt order', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.record({
    kind: fc.constantFrom('put', 'remove'), id, title: text,
    addedAt: fc.integer({ min: -10, max: 10 }),
  }), { maxLength: 16 }), async operations => {
    await withFakeIDB(async () => {
      const model = new Map<string, { title: string; addedAt: number }>();
      for (const operation of operations) {
        if (operation.kind === 'put') {
          model.set(operation.id, { title: operation.title, addedAt: operation.addedAt });
          await library.put({
            id: operation.id, name: 'fixture.adx', artist: 'artist', levels: { 3: '12' },
            title: operation.title, addedAt: operation.addedAt,
          });
        } else {
          model.delete(operation.id);
          await library.remove(operation.id);
        }
        const stored = await library.songs();
        const expected: SongRecord[] = [...model].map(([key, value]) => ({
          id: key, name: 'fixture.adx', artist: 'artist', levels: { 3: '12' },
          title: value.title, addedAt: value.addedAt,
        }));
        expect(stored.map(row => row.addedAt)).toEqual(expected.map(row => row.addedAt).sort((a, b) => b - a));
        // Tie order is intentionally unspecified: compare contents independently of ordering.
        expect([...stored].sort((a, b) => a.id.localeCompare(b.id)))
          .toEqual(expected.sort((a, b) => a.id.localeCompare(b.id)));
        if (stored[0]) stored[0].title = 'caller mutation';
      }
      // Read again after the final returned record was mutated.
      expect(new Map((await library.songs()).map(row => [row.id, { title: row.title, addedAt: row.addedAt }])))
        .toEqual(model);
    });
  }), propertyOptions());
});

type MetaValue = { label: string; nested: { numbers: number[] }; enabled: boolean };
const metaValue: fc.Arbitrary<MetaValue> = fc.record({
  label: text,
  nested: fc.record({ numbers: fc.array(fc.integer({ min: -20, max: 20 }), { maxLength: 5 }) }),
  enabled: fc.boolean(),
});

// Break caught: aliasing values in either direction, key collisions, or replacing the wrong meta key.
it('models random structured meta overwrites and read/write isolation', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ key: id, value: metaValue }), { maxLength: 16 }), async writes => {
    await withFakeIDB(async () => {
      const model = new Map<string, MetaValue>();
      for (const { key, value } of writes) {
        model.set(key, structuredClone(value));
        const input = structuredClone(value);
        await meta.set(key, input);
        input.label = 'caller mutation';
        input.nested.numbers.push(999);
        for (const candidate of ['a', 'b', 'c', 'd']) {
          const actual = await meta.get<MetaValue>(candidate);
          expect(actual).toEqual(model.get(candidate));
          if (actual) {
            actual.label = 'read mutation';
            actual.nested.numbers.length = 0;
          }
          expect(await meta.get(candidate)).toEqual(model.get(candidate));
        }
      }
    });
  }), propertyOptions());
});

// Break caught: non-atomic read/compare/write lets a queued lower attempt overwrite the maximum.
it('keeps Math.max of a random concurrent batch for the same score key', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 101 }), { minLength: 2, maxLength: 16 }), async attempts => {
    await withFakeIDB(async ({ queueScoreSubmissions }) => {
      await library.scores();
      // Queue the whole batch behind a real transaction; no sleeps or synthetic results.
      await queueScoreSubmissions(attempts.length, () => Promise.all(attempts.map((ach, at) => library.submit({
        songId: 'same', diff: 3, ach, at, clear: 'clear', combo: 10, notes: 20,
      }))));
      const rows = await library.scores();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ songId: 'same', diff: 3, ach: Math.max(...attempts) });
    });
  }), propertyOptions());
});
