/** Display-only preferences: never alter sensor geometry or judgment windows. */
export interface SceneSettings {
  brightness: number;
  line: 'simple' | 'noLine' | 'blind';
  feedback: boolean;
  sensors: boolean;
  touchFeedback: boolean;
}

export function scenePreferences(value: unknown): SceneSettings {
  const v = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    brightness: typeof v.brightness === 'number' && Number.isFinite(v.brightness)
      ? Math.max(0, Math.min(40, Math.round(v.brightness))) : 18,
    line: v.line === 'noLine' || v.line === 'blind' ? v.line : 'simple',
    feedback: typeof v.feedback === 'boolean' ? v.feedback : true,
    sensors: typeof v.sensors === 'boolean' ? v.sensors : true,
    touchFeedback: typeof v.touchFeedback === 'boolean' ? v.touchFeedback : true,
  };
}
