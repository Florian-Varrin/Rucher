import { DEFAULT_HARNESS, DEFAULT_INTERFACE, RucherError } from '@rucher/protocol';
import { GESTURES, parseConfig, type ConfigFile, type Source } from './schema.ts';

export const DEFAULT_PROFILE = 'off';

export const RUCHER_DEFAULTS: ConfigFile = {
  run: { default: { harness: DEFAULT_HARNESS } },
  interface: DEFAULT_INTERFACE,
  autonomy: { profile: DEFAULT_PROFILE, shadow: false, budget: { reviewRounds: 3 } },
  decide: { model: 'none', fallback: 'none' },
  context: { coldAbove: 180_000, compactAbove: 80 },
  branches: { prefix: 'rucher/' },
  server: { idleMinutes: 15 },
};

type GestureValue = 'auto' | 'human';
type Mode = 'off' | 'shadow' | 'on';

function profile(options: {
  permissionMode: Mode;
  otherModes: Mode;
  supervisorGestures: GestureValue;
  bot: boolean;
}): ConfigFile {
  const delegated = ['permission', 'read', 'question', 'launch', 'plan', 'triage', 'apply'];
  const gestures = Object.fromEntries(
    GESTURES.map((name) => [
      name,
      delegated.includes(name) ? options.supervisorGestures : options.bot ? 'auto' : 'human',
    ]),
  );
  const mode = (value: Mode) => ({ mode: value });
  return {
    autonomy: { gestures },
    decide: {
      decisions: {
        permission: mode(options.permissionMode),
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
    permissionMode: 'off',
    otherModes: 'off',
    supervisorGestures: 'human',
    bot: false,
  }),
  assist: profile({
    permissionMode: 'shadow',
    otherModes: 'on',
    supervisorGestures: 'human',
    bot: false,
  }),
  auto: profile({ permissionMode: 'on', otherModes: 'on', supervisorGestures: 'auto', bot: false }),
  bot: profile({ permissionMode: 'on', otherModes: 'on', supervisorGestures: 'auto', bot: true }),
};

export const BUILT_IN_PROFILE_NAMES = Object.keys(BUILT_IN_PROFILES);

export const BUILT_IN_PROFILE_NOTES: Record<string, string> = {
  off: 'Every gesture is yours and the decider is off.',
  assist: 'The decider shadows permissions and runs elsewhere; every gesture stays yours.',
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
