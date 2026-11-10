import { describe, expect, test } from 'bun:test';
import { scenePreferences } from '../src/scene';

describe('scene preferences', () => {
  test('missing preferences keep a readable ring and subdued background', () => {
    expect(scenePreferences(null)).toEqual({ brightness: 18, line: 'simple', feedback: true });
  });

  test('corrupt stored values cannot erase the line or hide feedback', () => {
    expect(scenePreferences({ brightness: NaN, line: 'sensor', feedback: 'false' })).toEqual({
      brightness: 18, line: 'simple', feedback: true,
    });
  });

  test('brightness is bounded without changing valid line and feedback choices', () => {
    expect(scenePreferences({ brightness: 100, line: 'noLine', feedback: false })).toEqual({
      brightness: 40, line: 'noLine', feedback: false,
    });
    expect(scenePreferences({ brightness: -20, line: 'blind', feedback: true }).brightness).toBe(0);
    expect(scenePreferences({ brightness: 23.6 }).brightness).toBe(24);
  });
});
