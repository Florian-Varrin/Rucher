// Drafts: names fixed so the server and the GUI can code against them; each shape is finalised,
// as a zod schema, by the item that owns it.
import type { BuiltInProfile, Gesture } from '../autonomy.ts';

export type Ref =
  | { doc: string }
  | { report: string; section?: string }
  | { deliverable: string }
  | { findings: string; accepted: true }
  | { note: number }
  | { planStep: string; step: number };

export type ConfigLevel = 'defaults' | 'global' | 'workspace' | 'session';

export type ConfigOrigin = 'default' | 'key' | { profile: string };

export interface ConfigSource {
  level: ConfigLevel;
  origin: ConfigOrigin;
}

export interface ResolvedConfig {
  values: Record<string, unknown>;
  sources: Record<string, ConfigSource>;
}

export interface AutonomyBudget {
  tokens?: number;
  waves?: number;
  timeout?: string;
  reviewRounds?: number;
}

export interface AutonomyProfile {
  profile: BuiltInProfile | (string & {});
  shadow: boolean;
  supervisor?: string;
  gestures?: Partial<Record<Gesture, 'auto' | 'human'>>;
  budget?: AutonomyBudget;
  stopAfterEscalations?: number;
}

export interface SessionOrigin {
  client: 'gui' | 'cli' | 'mobile' | (string & {});
  ref?: string;
}

export type TaskTemplate = {
  name: string;
  workspace: string;
  goal: string;
  done: string;
  autonomy?: string;
  budget?: AutonomyBudget;
} & ({ kind: string } | { workflow: string } | { plan: string });

export type PilotStateName = 'idle' | 'active' | 'stopped';

export interface PilotState {
  session: string;
  state: PilotStateName;
  profile: string;
  shadow: boolean;
  budgetUsed: AutonomyBudget;
  escalations: number;
}
