import {
  deliverProblems,
  editJsonKey,
  GESTURES,
  globalConfigPath,
  parseConfig,
  readJsonKey,
  REMOVE,
  resolveConfig,
  type Source,
  workspaceConfig,
} from '@rucher/config';
import {
  CountSchema,
  DELIVER_LEVELS,
  DELIVER_TARGETS,
  DurationSchema,
  EFFORTS,
  HARNESS_IDS,
  INTERFACES,
  RucherError,
  type SettingCategory,
  type SettingControl,
  type SettingRow,
  SettingsListResultSchema,
} from '@rucher/protocol';
import { exists, lstat, readFile, realPath, rucherPaths, writeFileAtomic } from '@rucher/system';
import { createHash } from 'node:crypto';
import { globalConfigProblem, keepValidGlobal, keepValidWorkspace } from './config-store.ts';
import { configLevels, definitions, resolvedConfig } from './config.ts';
import { loadWorkspace, workspaceFilePath } from './workspace/workspace.ts';

type Page = { workspace?: string | undefined };

interface CatalogRow {
  key: string;
  path: string[];
  label: string;
  explanation: string;
  category: SettingCategory;
  group: string | null;
  control: SettingControl;
  globalOnly?: boolean;
  unit?: string | null;
  placeholder?: string | null;
  input?: 'text' | 'number' | null;
}

const CATEGORIES = [
  {
    id: 'interface' as const,
    label: 'Interface',
    global: true,
    workspace: false,
    applies: 'Kept on this device. Applies right away.',
    device: true,
  },
  {
    id: 'general' as const,
    label: 'General',
    global: true,
    workspace: true,
    applies: 'Applies to the next agents.',
    device: false,
  },
  {
    id: 'agents' as const,
    label: 'Agents',
    global: true,
    workspace: true,
    applies: 'Applies to the next agents.',
    device: false,
  },
  {
    id: 'presets' as const,
    label: 'Presets',
    global: true,
    workspace: true,
    applies: 'Applies to the next launches.',
    device: false,
  },
  {
    id: 'harnesses' as const,
    label: 'Harnesses',
    global: true,
    workspace: false,
    applies: 'Applies to the next agents.',
    device: false,
  },
  {
    id: 'systemOne' as const,
    label: 'System One',
    global: true,
    workspace: true,
    applies: 'Applies at the next call.',
    device: false,
  },
  {
    id: 'autonomy' as const,
    label: 'Autonomy',
    global: true,
    workspace: true,
    applies: 'Applies right away, running jobs included.',
    device: false,
  },
  {
    id: 'context' as const,
    label: 'Context',
    global: true,
    workspace: true,
    applies: 'Applies to the next agents.',
    device: false,
  },
  {
    id: 'machine' as const,
    label: 'Machine',
    global: true,
    workspace: false,
    applies: 'Applies right away.',
    device: false,
  },
  {
    id: 'instructions' as const,
    label: 'Instructions',
    global: true,
    workspace: true,
    applies: 'Given to the next agents. Agents already running keep what they received.',
    device: false,
  },
];

const GESTURE_LABEL: Record<(typeof GESTURES)[number], [string, string]> = {
  read: ['Read a report', 'A finished report is taken in without you.'],
  question: ['Answer a question', 'The owner of the job answers the agents.'],
  launch: ['Launch an agent', 'Agents start without your approval.'],
  plan: ['Approve a plan', 'A plan starts without your approval.'],
  triage: ['Sort review findings', 'Findings go back to the agent, or are dismissed.'],
  apply: ['Apply changes', 'Finished changes land in the target.'],
  commit: ['Commit', 'A commit stays local.'],
  push: ['Push', 'Needs a task branch or an agent branch, unless the project pushes to main.'],
  pr: ['Open a PR', 'Needs a task branch or an agent branch.'],
};

const KIND_TEXT: Record<string, string> = {
  research: 'Explores and reports.',
  plan: 'Splits the work into steps. A fork keeps the model of the session.',
  implement: 'Writes the code.',
  review: 'Reads the code and lists findings.',
  verify: 'Runs the full test suite, tries the result if needed.',
  free: 'Anything that fits no other type.',
  'spec-index': 'Writes the index of a spec folder.',
};

function catalog(kindNames: readonly string[]): CatalogRow[] {
  const rows: CatalogRow[] = [
    {
      key: 'interface',
      path: ['interface'],
      label: 'Interface',
      explanation: 'What you type in. In claude-code, the session runs in the terminal.',
      category: 'general',
      group: null,
      control: 'list',
    },
    {
      key: 'deliver.level',
      path: ['deliver', 'level'],
      label: 'How far the code goes',
      explanation: 'Where an agent stops once its changes are ready.',
      category: 'general',
      group: 'Code',
      control: 'list',
    },
    {
      key: 'deliver.target',
      path: ['deliver', 'target'],
      label: 'Where the code goes',
      explanation: 'Your checkout, one branch for the whole task, or one branch per agent.',
      category: 'general',
      group: 'Code',
      control: 'list',
    },
    {
      key: 'apply.check',
      path: ['apply', 'check'],
      label: 'Check command',
      explanation:
        'Runs after every apply and before every commit. Keep it light, for example a type check.',
      category: 'general',
      group: null,
      control: 'text',
      placeholder: 'none',
      input: 'text',
    },
    {
      key: 'branches.prefix',
      path: ['branches', 'prefix'],
      label: 'Branch prefix',
      explanation: 'Rucher only touches branches under this prefix.',
      category: 'general',
      group: null,
      control: 'text',
      input: 'text',
    },
    {
      key: 'heavy',
      path: ['heavy'],
      label: 'Heavy commands',
      explanation: 'Commands that agents and sessions may run only through rucher run.',
      category: 'general',
      group: null,
      control: 'records',
    },
    {
      key: 'sessions.promptSuggestions',
      path: ['sessions', 'promptSuggestions'],
      label: 'Next message suggestion',
      explanation: 'Propose your next message in a server session.',
      category: 'general',
      group: 'Sessions',
      control: 'switch',
    },
    {
      key: 'sessions.age.named',
      path: ['sessions', 'age', 'named'],
      label: 'Aging of named sessions',
      explanation: 'Working days without activity before a session is past, hidden, then archived.',
      category: 'general',
      group: 'Sessions',
      control: 'triple',
    },
    {
      key: 'sessions.age.tmp',
      path: ['sessions', 'age', 'tmp'],
      label: 'Aging of temporary sessions',
      explanation: 'Same steps, for sessions without a name.',
      category: 'general',
      group: 'Sessions',
      control: 'triple',
    },
    {
      key: 'server.idleMinutes',
      path: ['server', 'idleMinutes'],
      label: 'Idle minutes',
      explanation: 'Minutes the server stays up with no client and no session open. 0 never stops.',
      category: 'general',
      group: 'Sessions',
      control: 'text',
      globalOnly: true,
      input: 'number',
    },
    {
      key: 'run.default',
      path: ['run', 'default'],
      label: 'Default',
      explanation: 'Used when neither you, the step nor the preset says anything.',
      category: 'agents',
      group: null,
      control: 'run',
    },
    {
      key: 'run.effort',
      path: ['run', 'effort'],
      label: 'Effort',
      explanation: 'Effort of every agent whose entry names none.',
      category: 'agents',
      group: null,
      control: 'list',
    },
    ...kindNames.map((kind, index) => ({
      key: `run.kinds.${kind}`,
      path: ['run', 'kinds', kind],
      label: kind[0]!.toUpperCase() + kind.slice(1),
      explanation: KIND_TEXT[kind] ?? `Used for ${kind} agents when the launch names none.`,
      category: 'agents' as const,
      group: index ? null : 'By agent type',
      control: 'run' as const,
    })),
    {
      key: 'run.allowed',
      path: ['run', 'allowed'],
      label: 'Models an agent may choose from',
      explanation:
        'When nothing is said, the owner of the job picks in this list. Empty: always the default.',
      category: 'agents',
      group: 'Automatic choice',
      control: 'chips',
    },
    {
      key: 'autonomy.profile',
      path: ['autonomy', 'profile'],
      label: 'Profile',
      explanation:
        'A set of values for everything below. Anything you change below wins over the profile.',
      category: 'autonomy',
      group: null,
      control: 'list',
    },
    {
      key: 'autonomy.shadow',
      path: ['autonomy', 'shadow'],
      label: 'Shadow',
      explanation:
        'Only record what the profile would have allowed. Everything still waits for you.',
      category: 'autonomy',
      group: null,
      control: 'switch',
    },
    {
      key: 'autonomy.permissions',
      path: ['autonomy', 'permissions'],
      label: 'Tool permissions',
      explanation: 'How the harness handles its own tool permissions.',
      category: 'autonomy',
      group: null,
      control: 'list',
    },
    ...GESTURES.map((gesture, index) => ({
      key: `autonomy.gestures.${gesture}`,
      path: ['autonomy', 'gestures', gesture],
      label: GESTURE_LABEL[gesture][0],
      explanation: GESTURE_LABEL[gesture][1],
      category: 'autonomy' as const,
      group: index ? null : 'Who decides',
      control: 'list' as const,
    })),
    {
      key: 'waves.launch',
      path: ['waves', 'launch'],
      label: 'Start the next wave',
      explanation: 'Ask before each wave of a plan, or go on.',
      category: 'autonomy',
      group: null,
      control: 'list',
    },
    {
      key: 'autonomy.budget.tokens',
      path: ['autonomy', 'budget', 'tokens'],
      label: 'Tokens per job',
      explanation: 'Past this, the job is suspended and you are told.',
      category: 'autonomy',
      group: 'Limits of a job',
      control: 'text',
      input: 'number',
    },
    {
      key: 'autonomy.budget.waves',
      path: ['autonomy', 'budget', 'waves'],
      label: 'Waves per job',
      explanation: 'Most waves a job can run.',
      category: 'autonomy',
      group: 'Limits of a job',
      control: 'text',
      input: 'number',
    },
    {
      key: 'autonomy.budget.timeout',
      path: ['autonomy', 'budget', 'timeout'],
      label: 'Time per job',
      explanation: 'Longest a job can run.',
      category: 'autonomy',
      group: 'Limits of a job',
      control: 'text',
      input: 'text',
    },
    {
      key: 'autonomy.budget.reviewRounds',
      path: ['autonomy', 'budget', 'reviewRounds'],
      label: 'Review rounds',
      explanation: 'Most round trips between an implement and its review.',
      category: 'autonomy',
      group: 'Limits of a job',
      control: 'text',
      input: 'number',
    },
    {
      key: 'autonomy.stopAfterEscalations',
      path: ['autonomy', 'stopAfterEscalations'],
      label: 'Stop after escalations',
      explanation: 'Suspend the job when it has come back to you this many times.',
      category: 'autonomy',
      group: 'Limits of a job',
      control: 'text',
      input: 'number',
    },
    {
      key: 'context.compactAt',
      path: ['context', 'compactAt'],
      label: 'Compact at',
      explanation: 'Size at which an agent compacts its context.',
      category: 'context',
      group: null,
      control: 'text',
      unit: 'tokens',
      placeholder: '100k',
      input: 'number',
    },
    {
      key: 'context.compactAbove',
      path: ['context', 'compactAbove'],
      label: 'Suggest compacting above',
      explanation: 'Share of that size at which Rucher suggests it for the session.',
      category: 'context',
      group: null,
      control: 'text',
      unit: '%',
      input: 'number',
    },
    {
      key: 'context.coldAbove',
      path: ['context', 'coldAbove'],
      label: 'Suggest a cold start above',
      explanation:
        'Past this size, a new agent starts with a brief instead of the whole discussion.',
      category: 'context',
      group: null,
      control: 'text',
      unit: 'tokens',
      placeholder: '180k',
      input: 'number',
    },
    {
      key: 'context.harnessMemory',
      path: ['context', 'harnessMemory'],
      label: 'Automatic memory of the harness',
      explanation:
        'Let Claude Code keep its own notes between sessions. Off when Rucher launches the agent.',
      category: 'context',
      group: null,
      control: 'switch',
    },
  ];
  return rows;
}

interface UndoRecord {
  path: string;
  key: string;
  workspace: string | null;
  previous: unknown;
  had: boolean;
  after: string;
}

const undos = new Map<string, UndoRecord>();
let undoSeq = 0;

function loadedWorkspace(env: NodeJS.ProcessEnv, workspace: string | undefined) {
  if (!workspace) return null;
  try {
    return loadWorkspace(workspace, env);
  } catch {
    return null;
  }
}

function fileOf(env: NodeJS.ProcessEnv, workspace: string | undefined) {
  if (workspace) {
    return {
      path: workspaceFilePath(workspace, env),
      workspace: loadedWorkspace(env, workspace),
      global: false,
    };
  }
  return {
    path: globalConfigPath(rucherPaths(env).config),
    workspace: null,
    global: true,
  };
}

function liveText(path: string): string {
  return exists(path) ? readFile(path) : '{}\n';
}

function fileBroken(env: NodeJS.ProcessEnv, workspace: string | undefined) {
  if (!workspace) {
    const problem = globalConfigProblem(env);
    return problem ? { message: problem.message, line: problem.line } : null;
  }
  try {
    const loaded = loadWorkspace(workspace, env);
    if (!loaded.configProblem) return null;
    const line = /invalid JSON at line (\d+)/.exec(loaded.configProblem);
    return { message: loaded.configProblem, line: line ? Number(line[1]) : null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const line = /invalid JSON at line (\d+)/.exec(message);
    return { message, line: line ? Number(line[1]) : null };
  }
}

function refuseBroken(env: NodeJS.ProcessEnv, workspace: string | undefined): void {
  const broken = fileBroken(env, workspace);
  if (broken) throw new RucherError('CONFIG_INVALID', broken.message);
  const global = globalConfigProblem(env);
  if (workspace && global) throw new RucherError('CONFIG_INVALID', global.message);
}

function stamp(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function parseValue(row: CatalogRow, raw: unknown): unknown {
  if (row.control === 'switch') {
    if (typeof raw === 'boolean') return raw;
    if (raw === 'true' || raw === 'false') return raw === 'true';
    throw new RucherError('CONFIG_INVALID', `${row.key}: true or false`);
  }
  if (row.control === 'run') {
    if (raw === null || raw === undefined || raw === '') return REMOVE;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new RucherError('CONFIG_INVALID', `${row.key}: a harness, a model and an effort`);
    }
    return raw;
  }
  if (row.control === 'chips' || row.control === 'records') {
    if (!Array.isArray(raw)) throw new RucherError('CONFIG_INVALID', `${row.key}: a list`);
    return raw;
  }
  if (row.control === 'triple') {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new RucherError('CONFIG_INVALID', `${row.key}: past, dormant and archived`);
    }
    const parts = raw as Record<string, unknown>;
    const parsed: Record<string, number> = {};
    for (const name of ['past', 'dormant', 'archived']) {
      const value = Number(parts[name]);
      if (!Number.isInteger(value) || value <= 0) {
        throw new RucherError('CONFIG_INVALID', `${row.key}.${name}: a positive integer`);
      }
      parsed[name] = value;
    }
    return parsed;
  }
  if (
    row.key === 'context.coldAbove' ||
    row.key === 'context.compactAt' ||
    row.key === 'autonomy.budget.tokens'
  ) {
    const parsed = CountSchema.safeParse(
      typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw,
    );
    if (!parsed.success)
      throw new RucherError('CONFIG_INVALID', `${row.key}: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  }
  if (row.key === 'autonomy.budget.timeout') {
    const parsed = DurationSchema.safeParse(
      typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw,
    );
    if (!parsed.success)
      throw new RucherError('CONFIG_INVALID', `${row.key}: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  }
  if (row.input === 'number') {
    if (typeof raw !== 'number' && typeof raw !== 'string') {
      throw new RucherError('CONFIG_INVALID', `${row.key}: a number`);
    }
    if (typeof raw === 'string' && raw.trim() === '') {
      throw new RucherError('CONFIG_INVALID', `${row.key}: a number`);
    }
    const value = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(value)) throw new RucherError('CONFIG_INVALID', `${row.key}: a number`);
    return value;
  }
  return raw;
}

function sourceOfPage(env: NodeJS.ProcessEnv, workspace: string | undefined, text: string): Source {
  const value = JSON.parse(text) as Record<string, unknown>;
  return workspace ? workspaceConfig(value, 'workspace.json') : parseConfig(value, 'config.json');
}

function checkWrite(env: NodeJS.ProcessEnv, workspace: string | undefined, nextText: string): void {
  const page = sourceOfPage(env, workspace, nextText);
  const loaded = loadedWorkspace(env, workspace);
  const resolved = resolveConfig({
    ...configLevels(env, loaded, { strict: false }),
    ...(workspace ? { workspace: page } : { global: page }),
  });
  const problems = [...resolved.problems, ...deliverProblems(resolved.values)];
  if (problems.length) throw new RucherError('CONFIG_INVALID', problems[0]!);
}

function writeText(path: string, text: string): void {
  try {
    if (lstat(path).isSymbolicLink() && !exists(path)) {
      throw new RucherError('CONFIG_INVALID', `${path}: the link has no target`);
    }
  } catch (error) {
    if (error instanceof RucherError) throw error;
  }
  writeFileAtomic(exists(path) ? realPath(path) : path, text);
}

function valuesOf(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  row: CatalogRow,
): { value: unknown; label: string }[] | null {
  if (row.key === 'interface') return INTERFACES.map((value) => ({ value, label: value }));
  if (row.key === 'deliver.level') {
    return DELIVER_LEVELS.map((value) => ({ value, label: value }));
  }
  if (row.key === 'deliver.target') {
    return DELIVER_TARGETS.map((value) => ({ value, label: value }));
  }
  if (row.key === 'run.effort') return EFFORTS.map((value) => ({ value, label: value }));
  if (row.key === 'autonomy.profile') {
    const loaded = loadedWorkspace(env, workspace);
    return [...definitions(env, loaded).profiles().resolved.keys()].map((value) => ({
      value,
      label: value,
    }));
  }
  if (row.key === 'autonomy.permissions') {
    return [
      { value: 'default', label: 'Harness default' },
      { value: 'auto', label: 'Automatic' },
    ];
  }
  if (row.key.startsWith('autonomy.gestures.')) {
    return [
      { value: 'human', label: 'Ask you' },
      { value: 'auto', label: 'Automatic' },
    ];
  }
  if (row.key === 'waves.launch') {
    return [
      { value: 'confirm', label: 'Ask you' },
      { value: 'auto', label: 'Automatic' },
    ];
  }
  if (row.key === 'run.allowed') {
    return HARNESS_IDS.map((harness) => ({
      value: { harness },
      label: harness,
    }));
  }
  return null;
}

function typedOf(row: CatalogRow, value: unknown): string | null {
  if (row.control !== 'text') return null;
  if (value === undefined || value === null) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

function resolvedValue(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  key: string,
): { value: unknown; source: { level: string; origin: string } } {
  const loaded = loadedWorkspace(env, workspace);
  let resolved;
  try {
    resolved = resolvedConfig(env, loaded, { strict: false });
  } catch {
    resolved = resolveConfig();
  }
  if (key === 'deliver.level' || key === 'deliver.target') {
    const deliver = resolved.values.get('deliver') as
      | { level?: string; target?: string }
      | undefined;
    const field = key === 'deliver.level' ? 'level' : 'target';
    return {
      value: deliver?.[field] ?? (field === 'level' ? 'apply' : 'main'),
      source: resolved.sources.get('deliver') ?? { level: 'default', origin: 'default' },
    };
  }
  if (key === 'sessions.age.named' || key === 'sessions.age.tmp') {
    const kind = key.endsWith('tmp') ? 'tmp' : 'named';
    return {
      value: {
        past: resolved.values.get(`sessions.age.${kind}.past`),
        dormant: resolved.values.get(`sessions.age.${kind}.dormant`),
        archived: resolved.values.get(`sessions.age.${kind}.archived`),
      },
      source: resolved.sources.get(`sessions.age.${kind}.past`) ?? {
        level: 'default',
        origin: 'default',
      },
    };
  }
  const fallback =
    key === 'apply.check'
      ? ''
      : key === 'run.allowed' || key === 'heavy'
        ? []
        : key.startsWith('run.kinds.')
          ? {}
          : undefined;
  return {
    value: resolved.values.has(key) ? resolved.values.get(key) : fallback,
    source: resolved.sources.get(key) ?? { level: 'default', origin: 'default' },
  };
}

function inheritedValue(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  key: string,
): unknown {
  try {
    if (!workspace) {
      const resolved = resolveConfig({
        profiles: configLevels(env, null, { strict: false }).profiles,
      });
      return resolvedValueFrom(resolved, key);
    }
    const loaded = loadedWorkspace(env, workspace);
    const resolved = resolveConfig({
      global: configLevels(env, loaded, { strict: false }).global,
      profiles: configLevels(env, loaded, { strict: false }).profiles,
    });
    return resolvedValueFrom(resolved, key);
  } catch {
    return resolvedValueFrom(resolveConfig(), key);
  }
}

function resolvedValueFrom(resolved: ReturnType<typeof resolveConfig>, key: string): unknown {
  if (key === 'deliver.level' || key === 'deliver.target') {
    const deliver = resolved.values.get('deliver') as
      | { level?: string; target?: string }
      | undefined;
    return deliver?.[key === 'deliver.level' ? 'level' : 'target'];
  }
  if (key === 'sessions.age.named' || key === 'sessions.age.tmp') {
    const kind = key.endsWith('tmp') ? 'tmp' : 'named';
    return {
      past: resolved.values.get(`sessions.age.${kind}.past`),
      dormant: resolved.values.get(`sessions.age.${kind}.dormant`),
      archived: resolved.values.get(`sessions.age.${kind}.archived`),
    };
  }
  return resolved.values.get(key);
}

function defaultValue(key: string): unknown {
  return resolvedValueFrom(resolveConfig(), key);
}

function sourceText(
  source: { level: string; origin: string },
  workspace: boolean,
  changed: boolean,
): string {
  if (changed) return 'Set here.';
  if (source.origin.startsWith('profile ')) return `From ${source.origin}.`;
  if (workspace && source.level === 'global') return 'From the global config.';
  if (source.level === 'default') return 'Default.';
  return 'Set here.';
}

function runChoices(kind: boolean) {
  return {
    empty: {
      harness: kind ? 'Same as default' : 'Harness default',
      model: 'Default',
      effort: 'Default effort',
      start: null,
    },
    harnesses: HARNESS_IDS.map((id) => ({
      id,
      label: id === 'claude-code' ? 'Claude Code' : 'Grok Build',
      off: false,
      models: [],
    })),
    starts: null,
  };
}

function rowOf(env: NodeJS.ProcessEnv, workspace: string | undefined, row: CatalogRow): SettingRow {
  const page = workspace !== undefined;
  const { value, source } = resolvedValue(env, workspace, row.key);
  const inherited = inheritedValue(env, workspace, row.key);
  const fallback = defaultValue(row.key);
  const changed = source.origin === 'key' && source.level === (page ? 'workspace' : 'global');
  return {
    key: row.key,
    label: row.label,
    explanation: row.explanation,
    category: row.category,
    group: row.group,
    control: row.control,
    values: valuesOf(env, workspace, row),
    value: value ?? fallback ?? null,
    source: source as SettingRow['source'],
    default: fallback ?? null,
    inherited: inherited ?? fallback ?? null,
    version: null,
    error: null,
    locked: null,
    unit: row.unit ?? null,
    placeholder: row.placeholder ?? null,
    input: row.input ?? null,
    typed: typedOf(row, value ?? fallback),
    parts:
      row.control === 'triple'
        ? [
            { id: 'past', label: 'Past' },
            { id: 'dormant', label: 'Hidden' },
            { id: 'archived', label: 'Archived' },
          ]
        : null,
    columns:
      row.control === 'records'
        ? [
            {
              id: 'command',
              label: 'Command',
              control: 'text',
              values: null,
              unit: null,
              readOnly: false,
            },
            {
              id: 'points',
              label: 'Points',
              control: 'text',
              values: null,
              unit: null,
              readOnly: false,
            },
          ]
        : null,
    fixed: row.control === 'records' ? false : null,
    choices: row.control === 'run' ? runChoices(row.key !== 'run.default') : null,
    reading: null,
    sourceText: sourceText(source, page, changed),
    changed,
    reset: changed ? (page ? 'Use the inherited value' : 'Back to default') : null,
  };
}

function rowsFor(env: NodeJS.ProcessEnv, workspace: string | undefined): CatalogRow[] {
  const loaded = loadedWorkspace(env, workspace);
  const kinds = [...definitions(env, loaded).kinds().resolved.keys()];
  return catalog(kinds).filter((row) => !(workspace && row.globalOnly));
}

function findRow(env: NodeJS.ProcessEnv, workspace: string | undefined, key: string): CatalogRow {
  const row = rowsFor(env, workspace).find((candidate) => candidate.key === key);
  if (!row) throw new RucherError('CONFIG_INVALID', `No setting ${key} on this page`);
  return row;
}

export function settingsList(env: NodeJS.ProcessEnv, params: Page) {
  const workspace = params.workspace;
  const file = fileOf(env, workspace);
  const globalPath = globalConfigPath(rucherPaths(env).config);
  const broken = fileBroken(env, workspace);
  const globalBroken = workspace ? fileBroken(env, undefined) : null;
  const result = {
    workspace: workspace ?? null,
    file: { path: file.path, broken },
    global: workspace ? { path: globalPath, broken: globalBroken } : null,
    writable: !broken && !globalBroken,
    categories: CATEGORIES.filter((category) => (workspace ? category.workspace : category.global)),
    settings: rowsFor(env, workspace).map((row) => rowOf(env, workspace, row)),
  };
  return SettingsListResultSchema.parse(result);
}

function applyChange(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  key: string,
  value: unknown,
): { setting: SettingRow; undo: string; message: string } {
  refuseBroken(env, workspace);
  const row = findRow(env, workspace, key);
  const file = fileOf(env, workspace);
  const before = liveText(file.path);
  const written = deliverWrite(env, workspace, row, value, before);
  const previous = readJsonKey(before, written.path);
  const had = previous !== undefined;
  const next = editJsonKey(before, written.path, written.value);
  checkWrite(env, workspace, next);
  if (liveText(file.path) !== before) {
    throw new RucherError('CONFIG_INVALID', 'The file changed since: nothing was written');
  }
  writeText(file.path, next);
  if (workspace) keepValidWorkspace(env, workspace, next);
  else keepValidGlobal(env, next);
  const token = `${key}:${++undoSeq}`;
  undos.set(token, {
    path: file.path,
    key,
    workspace: workspace ?? null,
    previous,
    had,
    after: stamp(next),
  });
  return {
    setting: rowOf(env, workspace, row),
    undo: token,
    message:
      value === REMOVE
        ? workspace
          ? 'Using the inherited value.'
          : 'Back to default.'
        : workspace
          ? 'Saved to workspace.json.'
          : 'Saved to config.json.',
  };
}

export function settingsSet(
  env: NodeJS.ProcessEnv,
  params: Page & { key: string; value: unknown },
) {
  const row = findRow(env, params.workspace, params.key);
  return applyChange(env, params.workspace, params.key, parseValue(row, params.value));
}

export function settingsReset(env: NodeJS.ProcessEnv, params: Page & { key: string }) {
  return applyChange(env, params.workspace, params.key, REMOVE);
}

function pageDeliver(text: string): Record<string, unknown> {
  try {
    const deliver = (JSON.parse(text) as { deliver?: unknown }).deliver;
    if (typeof deliver === 'string') return { level: deliver, target: 'main' };
    if (deliver !== null && typeof deliver === 'object' && !Array.isArray(deliver)) {
      return { ...(deliver as Record<string, unknown>) };
    }
  } catch {
    // A broken file is refused before a write.
  }
  return {};
}

function deliverWrite(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  row: CatalogRow,
  value: unknown,
  before: string,
): { path: string[]; value: unknown } {
  if (row.key !== 'deliver.level' && row.key !== 'deliver.target') {
    return { path: row.path, value };
  }
  const own = pageDeliver(before);
  const loaded = loadedWorkspace(env, workspace);
  let resolved: { level?: string; target?: string } | undefined;
  try {
    resolved = resolvedConfig(env, loaded, { strict: false }).values.get('deliver') as
      | { level?: string; target?: string }
      | undefined;
  } catch {
    resolved = undefined;
  }
  if (value === REMOVE) {
    if (row.key === 'deliver.level') {
      delete own.level;
      delete own.target;
    } else {
      delete own.target;
      const inheritedLevel = inheritedValue(env, workspace, 'deliver.level');
      const inheritedTarget = inheritedValue(env, workspace, 'deliver.target');
      if (own.level !== undefined && own.level === inheritedLevel) delete own.level;
      else if (own.level !== undefined) {
        own.target = typeof inheritedTarget === 'string' ? inheritedTarget : 'main';
      }
    }
    return { path: ['deliver'], value: Object.keys(own).length ? own : REMOVE };
  }
  if (row.key === 'deliver.level') {
    own.level = value;
    if (own.target === undefined) own.target = resolved?.target ?? 'main';
  } else {
    own.target = value;
    if (own.level === undefined) own.level = resolved?.level ?? 'apply';
  }
  return { path: ['deliver'], value: own };
}

export function settingsUndo(env: NodeJS.ProcessEnv, params: Page & { token: string }) {
  const record = undos.get(params.token);
  if (!record) throw new RucherError('CONFIG_INVALID', 'Nothing to undo');
  if (record.workspace !== (params.workspace ?? null)) {
    throw new RucherError('CONFIG_INVALID', 'Nothing to undo');
  }
  refuseBroken(env, params.workspace);
  const current = liveText(record.path);
  if (stamp(current) !== record.after) {
    throw new RucherError('CONFIG_INVALID', 'The file changed since: nothing was undone');
  }
  const row = findRow(env, params.workspace, record.key);
  const path =
    record.key === 'deliver.level' || record.key === 'deliver.target' ? ['deliver'] : row.path;
  const restore: unknown = record.had ? record.previous : REMOVE;
  const next = editJsonKey(current, path, restore);
  checkWrite(env, params.workspace, next);
  if (liveText(record.path) !== current) {
    throw new RucherError('CONFIG_INVALID', 'The file changed since: nothing was undone');
  }
  writeText(record.path, next);
  const written = liveText(record.path);
  if (params.workspace) keepValidWorkspace(env, params.workspace, written);
  else keepValidGlobal(env, written);
  undos.delete(params.token);
  return {
    setting: rowOf(env, params.workspace, row),
    undo: null,
    message: 'Undone.',
  };
}

export function inspectSettingsFile(env: NodeJS.ProcessEnv, workspace?: string) {
  return fileBroken(env, workspace);
}
