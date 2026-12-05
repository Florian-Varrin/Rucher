import * as z from 'zod/v4';

// Same names as the kinds' `supervisor` field and `autonomy.gestures`.
export const GESTURES = [
  'permission',
  'read',
  'question',
  'launch',
  'plan',
  'triage',
  'apply',
  'commit',
  'push',
  'pr',
] as const;
export const GestureSchema = z.enum(GESTURES);
export type Gesture = z.infer<typeof GestureSchema>;

export const PROFILES = ['off', 'assist', 'auto', 'bot'] as const;
export type BuiltInProfile = (typeof PROFILES)[number];
