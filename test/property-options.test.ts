import { afterEach, expect, test, vi } from 'vitest';
import * as options from './property-options';

afterEach(() => vi.unstubAllEnvs());
const clear = () => { for (const key of ['FC_RUNS', 'FC_SEED', 'FC_PATH']) vi.stubEnv(key, undefined); };

test('property runs cannot be silently disabled by zero or malformed counts', () => {
  clear();
  expect(typeof options.propertyOptions).toBe('function');
  expect(options.propertyOptions()).toEqual({ numRuns: 200 });
  for (const value of ['0', '-1', '1.5', '', 'Infinity', '10001']) {
    vi.stubEnv('FC_RUNS', value);
    expect(() => options.propertyOptions()).toThrow('FC_RUNS');
  }
});

test('replay carries the exact signed seed, shrink path and run count', () => {
  clear(); vi.stubEnv('FC_RUNS', '75'); vi.stubEnv('FC_SEED', '-123456'); vi.stubEnv('FC_PATH', '3:0:1');
  expect(options.propertyOptions()).toEqual({ numRuns: 75, seed: -123456, path: '3:0:1', endOnFailure: true });
});

test('a shrink path without its seed is rejected instead of replaying unrelated randomness', () => {
  clear(); vi.stubEnv('FC_PATH', '0:1');
  expect(() => options.propertyOptions()).toThrow('FC_PATH requires FC_SEED');
});

test('invalid seeds are rejected and an absent path does not stop normal shrinking', () => {
  clear(); vi.stubEnv('FC_SEED', '17');
  expect(options.propertyOptions()).toEqual({ numRuns: 200, seed: 17 });
  for (const value of ['', 'NaN', '1.5', '2147483648', '-2147483649']) {
    vi.stubEnv('FC_SEED', value);
    expect(() => options.propertyOptions()).toThrow('FC_SEED');
  }
});
