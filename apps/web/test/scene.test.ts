import { describe, expect, test } from 'vitest';
import { scenePreferences } from '../src/scene';

describe('scene preferences', () => {
  test('touch outlines and raw feedback are independently configurable without changing hit rings', () => {
    expect(scenePreferences({ sensors: false, touchFeedback: false, feedback: true })).toEqual({
      brightness: 18, line: 'simple', feedback: true, sensors: false, touchFeedback: false,
    });
    expect(scenePreferences({ sensors: 'false', touchFeedback: 0, feedback: false })).toEqual({
      brightness: 18, line: 'simple', feedback: false, sensors: true, touchFeedback: true,
    });
  });
  test('missing preferences keep a readable ring and subdued background', () => {
    expect(scenePreferences(null)).toEqual({ brightness: 18, line: 'simple', feedback: true, sensors: true, touchFeedback: true });
  });

  test('corrupt stored values cannot erase the line or hide feedback', () => {
    expect(scenePreferences({ brightness: NaN, line: 'sensor', feedback: 'false' })).toEqual({
      brightness: 18, line: 'simple', feedback: true, sensors: true, touchFeedback: true,
    });
  });

  test('brightness is bounded without changing valid line and feedback choices', () => {
    expect(scenePreferences({ brightness: 100, line: 'noLine', feedback: false })).toEqual({
      brightness: 40, line: 'noLine', feedback: false, sensors: true, touchFeedback: true,
    });
    expect(scenePreferences({ brightness: -20, line: 'blind', feedback: true }).brightness).toBe(0);
    expect(scenePreferences({ brightness: 23.6 }).brightness).toBe(24);
  });
});
