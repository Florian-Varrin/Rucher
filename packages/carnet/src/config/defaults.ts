import { CarnetError } from '../errors.ts';
import { GESTURES, parseConfig, type ConfigFile, type Source } from './schema.ts';

export const DEFAULT_PROFILE = 'off';

// research keeps the cheaper model its cold agent always had.
export const RUCHER_DEFAULTS: ConfigFile = {
  run: { default: { backend: 'claude' }, kinds: { research: 'claude/sonnet' } },
  autonomy: { profile: DEFAULT_PROFILE, shadow: false },
  decide: { model: 'none', fallback: 'none' },
  context: { coldAbove: 80_000 },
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
    apply: { target: options.bot ? 'branch' : 'main' },
    waves: { launch: options.supervisorGestures === 'auto' ? 'auto' : 'confirm' },
  };
}

// Every built-in profile fixes the same keys, so choosing one overwrites all of them.
const BUILT_IN_PROFILES: Record<string, ConfigFile> = {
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

export function profileSource(name: string): Source {
  const file = BUILT_IN_PROFILES[name];
  if (!file) {
    throw new CarnetError(
      'CONFIG_INVALID',
      `No profile named ${name}: use ${BUILT_IN_PROFILE_NAMES.join(', ')}`,
    );
  }
  return parseConfig(file, `profile ${name}`);
}
