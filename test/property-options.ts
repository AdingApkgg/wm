/** Shared fast-check controls. Replay one selected property with its printed seed/path. */
export function propertyOptions(): { numRuns: number; seed?: number; path?: string; endOnFailure?: boolean } {
  const integer = (key: string, fallback: number | undefined, min: number, max: number) => {
    const raw = process.env[key];
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!raw.trim() || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${key} must be an integer between ${min} and ${max}`);
    }
    return value;
  };
  const numRuns = integer('FC_RUNS', 200, 1, 10_000)!;
  const seed = integer('FC_SEED', undefined, -2_147_483_648, 2_147_483_647);
  const path = process.env.FC_PATH;
  if (path && seed === undefined) throw new Error('FC_PATH requires FC_SEED; select a single property when replaying');
  return {
    numRuns,
    ...(seed === undefined ? {} : { seed }),
    ...(path ? { path, endOnFailure: true } : {}),
  };
}
