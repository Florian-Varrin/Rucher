import { DEFAULT_HARNESS, DEFAULT_INTERFACE, RucherError } from '@rucher/protocol';
import { GESTURES, parseConfig, type ConfigFile, type Source } from './schema.ts';

export const DEFAULT_PROFILE = 'off';

export const RUCHER_DEFAULTS: ConfigFile = {
  run: {
    default: { harness: DEFAULT_HARNESS },
    kinds: { 'spec-index': { model: 'sonnet', effort: 'medium' } },
  },
  interface: DEFAULT_INTERFACE,
  autonomy: { profile: DEFAULT_PROFILE, shadow: false, budget: { reviewRounds: 3 } },
  decide: { model: 'none', fallback: 'none' },
  context: { coldAbove: 180_000, compactAbove: 200_000, harnessMemory: false },
  systemOne: { light: 'none', dictation: 'none' },
  machine: {
    levels: {
      '1': 'Light: reads and edits files.',
      '2': 'Medium: runs a few tests or a small build.',
      '3': 'Heavy: keeps the application or a simulator open.',
      '4': 'Very heavy: keeps several heavy programs open at once, or a local model.',
    },
    close: { margin: 8, seconds: 60, availableMemory: 15, cpu: 85 },
    brake: { margin: 4, seconds: 20, availableMemory: 6 },
    ignoredSensors: [],
    sensors: {},
  },
  branches: { prefix: 'rucher/' },
  server: { idleMinutes: 15 },
  sessions: {
    promptSuggestions: false,
    age: {
      named: { past: 3, dormant: 10, archived: 60 },
      tmp: { past: 2, dormant: 4, archived: 10 },
    },
  },
};

type GestureValue = 'auto' | 'human';
type Mode = 'off' | 'shadow' | 'on';

function profile(options: {
  permissions: 'default' | 'auto';
  otherModes: Mode;
  supervisorGestures: GestureValue;
  bot: boolean;
}): ConfigFile {
  const delegated = ['read', 'question', 'launch', 'plan', 'triage', 'apply'];
  const gestures = Object.fromEntries(
    GESTURES.map((name) => [
      name,
      delegated.includes(name) ? options.supervisorGestures : options.bot ? 'auto' : 'human',
    ]),
  );
  const mode = (value: Mode) => ({ mode: value });
  return {
    autonomy: { permissions: options.permissions, gestures },
    decide: {
      decisions: {
        launch: mode(options.otherModes),
        routing: mode(options.otherModes),
        findings: mode(options.otherModes),
        notify: mode(options.otherModes),
      },
    },
    ...(options.bot ? { deliver: { level: 'pr', target: 'task' } } : {}),
    waves: { launch: options.supervisorGestures === 'auto' ? 'auto' : 'confirm' },
  };
}

// Choosing a profile replaces the one below it whole; deliver is bot's alone, the others leave
// each kind its own default.
export const BUILT_IN_PROFILES: Record<string, ConfigFile> = {
  off: profile({
    permissions: 'default',
    otherModes: 'off',
    supervisorGestures: 'human',
    bot: false,
  }),
  assist: profile({
    permissions: 'default',
    otherModes: 'on',
    supervisorGestures: 'human',
    bot: false,
  }),
  auto: profile({
    permissions: 'auto',
    otherModes: 'on',
    supervisorGestures: 'auto',
    bot: false,
  }),
  bot: profile({
    permissions: 'auto',
    otherModes: 'on',
    supervisorGestures: 'auto',
    bot: true,
  }),
};

export const BUILT_IN_PROFILE_NAMES = Object.keys(BUILT_IN_PROFILES);

export const BUILT_IN_PROFILE_NOTES: Record<string, string> = {
  off: 'Every gesture is yours and the decider is off.',
  assist: 'The decider runs elsewhere; every gesture stays yours.',
  auto: 'The supervisor takes every gesture up to apply; commit, push and PR stay yours.',
  bot: 'Everything is automatic on a task branch: commits and pushes there, a PR at the end.',
};

export function builtInProfileSource(name: string): Source {
  const file = BUILT_IN_PROFILES[name];
  if (!file) {
    throw new RucherError(
      'CONFIG_INVALID',
      `No profile named ${name}: use ${BUILT_IN_PROFILE_NAMES.join(', ')}`,
    );
  }
  return parseConfig(file, `profile ${name}`);
}
