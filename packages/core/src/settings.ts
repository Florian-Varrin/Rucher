import {
  deliverProblems,
  editJsonKey,
  GESTURES,
  globalConfigPath,
  parseConfig,
  readJsonKey,
  REMOVE,
  kindBases,
  resolveConfig,
  resolveDeliver,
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
  type SettingColumn,
  type SettingControl,
  type SettingRow,
  SettingsListResultSchema,
  type HarnessLoginStatus,
  type RunChoices,
} from '@rucher/protocol';
import { exists, lstat, readFile, realPath, rucherPaths, writeFileAtomic } from '@rucher/system';
import { createHash } from 'node:crypto';
import { globalConfigProblem, keepValidGlobal, keepValidWorkspace } from './config-store.ts';
import { configLevels, definitions, resolvedConfig } from './config.ts';
import { type EditorCatalogue, editorRunChoices } from './editor-choices.ts';
import { keySet, keyVariable, keysProblem, keysSet } from './keys.ts';
import { loadWorkspace, workspaceFilePath } from './workspace/workspace.ts';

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
  locked?: string | null;
  columns?: SettingColumn[] | null;
  version?: string | null;
  keyId?: string;
  item?: string;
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
    applies:
      'The tools that run your agents. One that is off is no longer offered anywhere. Applies to the next agents.',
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
      item: 'default',
    },
    {
      key: 'run.effort',
      path: ['run', 'effort'],
      label: 'Effort',
      explanation: 'Effort of every agent whose entry names none.',
      category: 'agents',
      group: null,
      control: 'list',
      item: 'default',
    },
    ...kindNames.flatMap((kind, index) => [
      {
        key: `run.kinds.${kind}`,
        path: ['run', 'kinds', kind],
        label: kind[0]!.toUpperCase() + kind.slice(1),
        explanation: KIND_TEXT[kind] ?? `Used for ${kind} agents when the launch names none.`,
        category: 'agents' as const,
        group: index ? null : 'By agent type',
        control: 'run' as const,
        item: kind,
      },
      {
        key: `deliver.kinds.${kind}.level`,
        path: ['deliver', 'kinds', kind, 'level'],
        label: 'How far the code goes',
        explanation: `Where a ${kind} agent stops once its changes are ready.`,
        category: 'agents' as const,
        group: null,
        control: 'list' as const,
        item: kind,
      },
      {
        key: `deliver.kinds.${kind}.target`,
        path: ['deliver', 'kinds', kind, 'target'],
        label: 'Where the code goes',
        explanation: `Your checkout, one branch for the whole task, or one branch per ${kind} agent.`,
        category: 'agents' as const,
        group: null,
        control: 'list' as const,
        item: kind,
      },
    ]),
    {
      key: 'run.allowed',
      path: ['run', 'allowed'],
      label: 'Models an agent may choose from',
      explanation:
        'When nothing is said, the owner of the job picks in this list. Empty: always the default.',
      category: 'agents',
      group: 'Automatic choice',
      control: 'chips',
      item: 'default',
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
    {
      key: 'harness.claude-code.enabled',
      path: ['harness', 'claude-code', 'enabled'],
      label: 'Claude Code',
      explanation: 'Off: no new agent starts on this harness.',
      category: 'harnesses',
      group: 'Claude Code',
      control: 'switch',
      globalOnly: true,
    },
    {
      key: 'harness.claude-code.login',
      path: ['harness', 'claude-code', 'login'],
      label: 'Claude Code account',
      explanation: 'Claude Code signs in on its own.',
      category: 'harnesses',
      group: 'Claude Code',
      control: 'login',
      globalOnly: true,
    },
    {
      key: 'harness.claude-code.billing',
      path: ['harness', 'claude-code', 'billing'],
      label: 'Claude billing',
      explanation: 'ANTHROPIC_API_KEY replaces the Claude subscription.',
      category: 'harnesses',
      group: 'Claude Code',
      control: 'env',
      globalOnly: true,
    },
    {
      key: 'harness.grok-build.enabled',
      path: ['harness', 'grok-build', 'enabled'],
      label: 'Grok Build',
      explanation: 'Off: no new agent starts on this harness.',
      category: 'harnesses',
      group: 'Grok Build',
      control: 'switch',
      globalOnly: true,
    },
    {
      key: 'harness.grok-build.login',
      path: ['harness', 'grok-build', 'login'],
      label: 'Grok Build account',
      explanation:
        'Sign in with your browser. Grok Build keeps the key itself, Rucher never stores it.',
      category: 'harnesses',
      group: 'Grok Build',
      control: 'login',
      globalOnly: true,
    },
    {
      key: 'harness.opencode.enabled',
      path: ['harness', 'opencode', 'enabled'],
      label: 'OpenCode',
      explanation: 'Coming later.',
      category: 'harnesses',
      group: 'OpenCode',
      control: 'switch',
      globalOnly: true,
      locked: 'Coming later',
    },
    {
      key: 'tokens.nearHours',
      path: ['tokens', 'nearHours'],
      label: 'Back soon within',
      explanation: 'A token limit that ends within this many hours is said to be back soon.',
      category: 'harnesses',
      group: 'Out of tokens',
      control: 'text',
      globalOnly: true,
      unit: 'hours',
      input: 'number',
    },
    {
      key: 'tokens.equivalents',
      path: ['tokens', 'equivalents'],
      label: 'Equivalents',
      explanation: 'What goes on in place of an agent whose model is out of tokens.',
      category: 'harnesses',
      group: 'Out of tokens',
      control: 'records',
      globalOnly: true,
      columns: [
        {
          id: 'from',
          label: 'From',
          control: 'text',
          values: null,
          unit: null,
          readOnly: false,
        },
        {
          id: 'to',
          label: 'To',
          control: 'text',
          values: null,
          unit: null,
          readOnly: false,
        },
      ],
    },
    {
      key: 'decide.model',
      path: ['decider'],
      label: 'Decider',
      explanation: 'Takes the simple decisions, to save tokens.',
      category: 'systemOne',
      group: 'Which model does what',
      control: 'list',
      version: '0.11',
    },
    {
      key: 'systemOne.light',
      path: ['systemOne', 'light'],
      label: 'Small actions',
      explanation: 'Short texts, such as a title or a one-line summary.',
      category: 'systemOne',
      group: null,
      control: 'list',
      version: '0.11',
    },
    {
      key: 'systemOne.dictation',
      path: ['systemOne', 'dictation'],
      label: 'Dictation',
      explanation: 'The model that turns speech into text.',
      category: 'systemOne',
      group: null,
      control: 'list',
      version: '0.14',
    },
    {
      key: 'providers.cloudflare.account',
      path: ['providers', 'cloudflare', 'account'],
      label: 'Account',
      explanation: 'Account that pays for the calls.',
      category: 'systemOne',
      group: 'Provider: Cloudflare',
      control: 'text',
      globalOnly: true,
      placeholder: 'account id',
      input: 'text',
    },
    {
      key: 'providers.cloudflare.token',
      path: ['providers', 'cloudflare', 'token'],
      label: 'API key',
      explanation: 'Kept in its own file, readable only by you, never in the config.',
      category: 'systemOne',
      group: null,
      control: 'key',
      globalOnly: true,
      keyId: 'cloudflare',
    },
    {
      key: 'providers.typesafe',
      path: ['providers', 'typesafe', 'token'],
      label: 'API key',
      explanation: 'Kept in its own file, readable only by you, never in the config.',
      category: 'systemOne',
      group: 'Provider: Typesafe',
      control: 'key',
      globalOnly: true,
      keyId: 'typesafe',
    },
    {
      key: 'providers.ollama.url',
      path: ['providers', 'ollama', 'url'],
      label: 'Server address',
      explanation: 'Runs on your network, nothing leaves it.',
      category: 'systemOne',
      group: 'Provider: Ollama',
      control: 'text',
      globalOnly: true,
      placeholder: 'http://localhost:11434',
      input: 'text',
    },
  ];
  return rows;
}

export interface HarnessLive {
  login: Partial<Record<string, HarnessLoginStatus>>;
}

type PageLive = {
  workspace?: string | undefined;
  live?: HarnessLive | undefined;
  catalogues?: Partial<Record<string, EditorCatalogue>> | undefined;
};

interface UndoRecord {
  path: string;
  jsonPath: string[];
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
  if (row.control === 'key' || row.control === 'env') {
    throw new RucherError('CONFIG_INVALID', `${row.key}: kept in the keys file`);
  }
  if (row.control === 'list') {
    if (typeof raw !== 'string' || raw === '') {
      throw new RucherError('CONFIG_INVALID', `${row.key}: a value of the list`);
    }
    return raw;
  }
  if (row.control === 'chips' || row.control === 'records') {
    if (!Array.isArray(raw)) throw new RucherError('CONFIG_INVALID', `${row.key}: a list`);
    if (row.key === 'tokens.equivalents') {
      const map: Record<string, string> = {};
      for (const item of raw) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          throw new RucherError('CONFIG_INVALID', `${row.key}: from and to`);
        }
        const fromRaw = (item as { from?: unknown }).from;
        const toRaw = (item as { to?: unknown }).to;
        if (typeof fromRaw !== 'string' || typeof toRaw !== 'string') {
          throw new RucherError('CONFIG_INVALID', `${row.key}: from and to`);
        }
        const from = fromRaw.trim();
        const to = toRaw.trim();
        if (!from || !to) throw new RucherError('CONFIG_INVALID', `${row.key}: from and to`);
        if (map[from] !== undefined) {
          throw new RucherError('CONFIG_INVALID', `${row.key}: ${from} is listed twice`);
        }
        map[from] = to;
      }
      return map;
    }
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
  catalogues: Partial<Record<string, EditorCatalogue>> = {},
): { value: unknown; label: string }[] | null {
  if (row.key === 'interface') return INTERFACES.map((value) => ({ value, label: value }));
  if (row.key === 'deliver.level' || row.key.endsWith('.level')) {
    return DELIVER_LEVELS.map((value) => ({ value, label: value }));
  }
  if (row.key === 'deliver.target' || row.key.endsWith('.target')) {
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
    return allowedChoices(env, workspace, catalogues);
  }
  if (row.key === 'decide.model') {
    return withCurrent(
      [
        { value: 'none', label: 'none' },
        { value: 'cloudflare/clef-flash', label: 'cloudflare/clef-flash' },
        { value: 'cloudflare/clef', label: 'cloudflare/clef' },
        { value: 'typesafe/jev', label: 'typesafe/jev' },
        { value: 'ollama/d1-omni', label: 'ollama/d1-omni' },
      ],
      resolvedValue(env, workspace, row.key).value,
    );
  }
  if (row.key === 'systemOne.light') {
    return withCurrent(
      [
        { value: 'none', label: 'none' },
        { value: 'harness-small', label: 'small model of the harness' },
        { value: 'cloudflare/clef-flash', label: 'cloudflare/clef-flash' },
        { value: 'ollama/d1-omni', label: 'ollama/d1-omni' },
      ],
      resolvedValue(env, workspace, row.key).value,
    );
  }
  if (row.key === 'systemOne.dictation') {
    return withCurrent(
      [
        { value: 'none', label: 'none' },
        { value: 'whisper.cpp', label: 'whisper.cpp' },
      ],
      resolvedValue(env, workspace, row.key).value,
    );
  }
  return null;
}

function withCurrent(
  values: { value: string; label: string }[],
  current: unknown,
): { value: string; label: string }[] {
  if (typeof current === 'string' && !values.some((entry) => entry.value === current)) {
    return [...values, { value: current, label: current }];
  }
  return values;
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
  const kindDeliver = /^deliver\.kinds\.([^.]+)\.(level|target)$/.exec(key);
  if (kindDeliver) {
    const found = kindDeliverValue(env, workspace, kindDeliver[1]!);
    const field = kindDeliver[2] as 'level' | 'target';
    return { value: found.value[field], source: found.source };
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
          : key.endsWith('.enabled') && key.startsWith('harness.')
            ? key !== 'harness.opencode.enabled'
            : key === 'tokens.nearHours'
              ? 5
              : key === 'tokens.equivalents'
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
      const kindDeliver = /^deliver\.kinds\.([^.]+)\.(level|target)$/.exec(key);
      if (kindDeliver) {
        const kinds = definitions(env, null).kinds();
        const found = resolveDeliver({
          kind: kindDeliver[1]!,
          bases: kindBases(kinds, kindDeliver[1]!),
          kindDefault: kinds.resolved.get(kindDeliver[1]!)?.value.deliver,
          config: { profiles: configLevels(env, null, { strict: false }).profiles },
        });
        return found.value[kindDeliver[2] as 'level' | 'target'];
      }
      const resolved = resolveConfig({
        profiles: configLevels(env, null, { strict: false }).profiles,
      });
      return resolvedValueFrom(resolved, key) ?? defaultValue(key);
    }
    const loaded = loadedWorkspace(env, workspace);
    const kindDeliver = /^deliver\.kinds\.([^.]+)\.(level|target)$/.exec(key);
    if (kindDeliver) {
      const kinds = definitions(env, loaded).kinds();
      const found = resolveDeliver({
        kind: kindDeliver[1]!,
        bases: kindBases(kinds, kindDeliver[1]!),
        kindDefault: kinds.resolved.get(kindDeliver[1]!)?.value.deliver,
        config: {
          global: configLevels(env, loaded, { strict: false }).global,
          profiles: configLevels(env, loaded, { strict: false }).profiles,
        },
      });
      return found.value[kindDeliver[2] as 'level' | 'target'];
    }
    const resolved = resolveConfig({
      global: configLevels(env, loaded, { strict: false }).global,
      profiles: configLevels(env, loaded, { strict: false }).profiles,
    });
    return resolvedValueFrom(resolved, key) ?? defaultValue(key);
  } catch {
    return defaultValue(key);
  }
}

function resolvedValueFrom(resolved: ReturnType<typeof resolveConfig>, key: string): unknown {
  if (key === 'deliver.level' || key === 'deliver.target') {
    const deliver = resolved.values.get('deliver') as
      | { level?: string; target?: string }
      | undefined;
    return deliver?.[key === 'deliver.level' ? 'level' : 'target'];
  }
  const kindDeliver = /^deliver\.kinds\.([^.]+)\.(level|target)$/.exec(key);
  if (kindDeliver) {
    const deliver = resolved.values.get(`deliver.kinds.${kindDeliver[1]}`) as
      | { level?: string; target?: string }
      | undefined;
    return deliver?.[kindDeliver[2] as 'level' | 'target'];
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
  if (key === 'harness.opencode.enabled') return false;
  if (key.startsWith('harness.') && key.endsWith('.enabled')) return true;
  if (key === 'tokens.nearHours') return 5;
  if (key === 'tokens.equivalents') return {};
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

function resolvedOrDefault(env: NodeJS.ProcessEnv, workspace: string | undefined) {
  const loaded = loadedWorkspace(env, workspace);
  try {
    return resolvedConfig(env, loaded, { strict: false });
  } catch {
    return resolveConfig();
  }
}

function harnessOff(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  harness: string,
): boolean {
  return resolvedOrDefault(env, workspace).values.get(`harness.${harness}.enabled`) === false;
}

function allowedHarness(item: unknown): string | null {
  if (typeof item === 'string') return item.split('/')[0] || null;
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const harness = (item as { harness?: unknown }).harness;
    return typeof harness === 'string' ? harness : null;
  }
  return null;
}

function refuseNewOffAllowed(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  next: unknown,
): void {
  if (!Array.isArray(next)) return;
  const current = resolvedValue(env, workspace, 'run.allowed').value;
  const kept = new Set((Array.isArray(current) ? current : []).map((item) => JSON.stringify(item)));
  for (const item of next) {
    if (kept.has(JSON.stringify(item))) continue;
    const harness = allowedHarness(item);
    if (harness && harnessOff(env, workspace, harness)) {
      throw new RucherError('CONFIG_INVALID', `${harness} is off in Harnesses.`);
    }
  }
}

function refuseNewOffRun(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  key: string,
  next: unknown,
): void {
  const harness = allowedHarness(next);
  if (!harness || !harnessOff(env, workspace, harness)) return;
  if (allowedHarness(resolvedValue(env, workspace, key).value) === harness) return;
  throw new RucherError('CONFIG_INVALID', `${harness} is off in Harnesses.`);
}

function allowedLabel(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  harness: string,
  model?: string,
): string {
  const name = model ? `${harness}/${model}` : harness;
  return harnessOff(env, workspace, harness) ? `${name} (off)` : name;
}

function allowedChoices(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  catalogues: Partial<Record<string, EditorCatalogue>>,
): { value: unknown; label: string }[] {
  const chips: { value: unknown; label: string }[] = [];
  for (const harness of runChoices(env, workspace, false, catalogues).harnesses) {
    for (const model of harness.models) {
      chips.push({
        value: { harness: harness.id, model: model.id },
        label: allowedLabel(env, workspace, harness.id, model.id),
      });
    }
  }
  const current = resolvedValue(env, workspace, 'run.allowed').value;
  for (const item of Array.isArray(current) ? current : []) {
    if (chips.some((chip) => JSON.stringify(chip.value) === JSON.stringify(item))) continue;
    const harness = allowedHarness(item);
    const model =
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as { model?: unknown }).model
        : undefined;
    chips.push({
      value: item,
      label: harness
        ? allowedLabel(env, workspace, harness, typeof model === 'string' ? model : undefined)
        : typeof item === 'string'
          ? item
          : JSON.stringify(item),
    });
  }
  return chips;
}

function keepCurrentRun(choices: RunChoices, value: unknown): RunChoices {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return choices;
  const run = value as { harness?: unknown; model?: unknown; effort?: unknown };
  if (typeof run.harness !== 'string' || typeof run.model !== 'string') return choices;
  const harness = choices.harnesses.find((item) => item.id === run.harness);
  if (!harness) return choices;
  let model = harness.models.find((item) => item.id === run.model);
  const effort =
    typeof run.effort === 'string' && (EFFORTS as readonly string[]).includes(run.effort)
      ? (run.effort as (typeof EFFORTS)[number])
      : undefined;
  if (!model) {
    model = {
      id: run.model,
      label: run.model,
      efforts: effort ? [effort] : [],
    };
    harness.models.push(model);
  } else if (effort && !model.efforts.includes(effort)) {
    model.efforts.push(effort);
  }
  return choices;
}

function runChoices(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  kind: boolean,
  catalogues: Partial<Record<string, EditorCatalogue>> = {},
): RunChoices {
  try {
    const choices = editorRunChoices(env, loadedWorkspace(env, workspace), catalogues, false);
    choices.empty.start = null;
    if (kind) choices.empty.harness = 'Same as default';
    return choices;
  } catch {
    const resolved = resolvedOrDefault(env, workspace);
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
        off: resolved.values.get(`harness.${id}.enabled`) === false,
        models: [],
      })),
      starts: null,
    };
  }
}

function equivalentsRows(value: unknown): { from: string; to: string }[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).map(([from, to]) => ({
    from,
    to: String(to),
  }));
}

function loginValue(row: CatalogRow, live: HarnessLive | undefined): HarnessLoginStatus {
  const harness = row.key.includes('grok-build') ? 'grok-build' : 'claude-code';
  const found = live?.login[harness];
  if (found) return found;
  return {
    harness,
    state: 'out',
    variable: null,
    installed: false,
    version: null,
    error: null,
    status: harness === 'claude-code' ? 'Claude Code signs in on its own' : 'Not signed in',
    action: null,
  };
}

function harnessExplain(row: CatalogRow, live: HarnessLive | undefined): string {
  if (row.key === 'harness.opencode.enabled') return row.explanation;
  const id = row.key.includes('grok-build')
    ? 'grok-build'
    : row.key.includes('claude-code')
      ? 'claude-code'
      : null;
  if (!id || !row.key.endsWith('.enabled')) return row.explanation;
  const status = live?.login[id];
  if (!status) return row.explanation;
  const installed = status.installed
    ? `Installed${status.version ? `, version ${status.version}` : ''}.`
    : 'Not installed.';
  if (id === 'claude-code' && status.installed) {
    return `${installed} Claude Code signs in on its own. ${row.explanation}`;
  }
  return `${installed} ${row.explanation}`;
}

function keyRow(
  env: NodeJS.ProcessEnv,
  row: CatalogRow,
): Pick<
  SettingRow,
  | 'control'
  | 'value'
  | 'explanation'
  | 'error'
  | 'changed'
  | 'reset'
  | 'source'
  | 'sourceText'
  | 'default'
  | 'inherited'
> {
  const id = row.keyId!;
  const variable = keyVariable(env, id);
  const problem = keysProblem(env);
  if (variable) {
    const found = !!env[variable];
    return {
      control: 'env',
      value: { id, variable, found },
      explanation: 'Read from a variable of your environment. Rucher never copies it.',
      error: null,
      changed: false,
      reset: null,
      source: { level: 'global', origin: 'key' },
      sourceText: 'From this computer.',
      default: { id, variable: null, found: false },
      inherited: { id, variable: null, found: false },
    };
  }
  const set = keySet(env, id);
  return {
    control: 'key',
    value: { id, set, variable: null },
    explanation: row.explanation,
    error: problem,
    changed: set,
    reset: set ? 'Back to default' : null,
    source: set ? { level: 'global', origin: 'key' } : { level: 'default', origin: 'default' },
    sourceText: set ? 'Set here.' : 'Default.',
    default: { id, set: false, variable: null },
    inherited: { id, set: false, variable: null },
  };
}

function rowOf(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  row: CatalogRow,
  live?: HarnessLive,
  catalogues: Partial<Record<string, EditorCatalogue>> = {},
): SettingRow {
  const page = workspace !== undefined;
  if (row.control === 'key' && row.keyId) {
    const special = keyRow(env, row);
    return {
      key: row.key,
      label: row.label,
      explanation: special.explanation,
      category: row.category,
      group: row.group,
      control: special.control,
      values: null,
      value: special.value,
      source: special.source as SettingRow['source'],
      default: special.default,
      inherited: special.inherited,
      version: null,
      error: special.error,
      locked: null,
      unit: null,
      placeholder: null,
      input: null,
      typed: null,
      parts: null,
      columns: null,
      fixed: null,
      choices: null,
      reading: null,
      sourceText: special.sourceText,
      changed: special.changed,
      reset: special.reset,
    };
  }
  const billing = row.key === 'harness.claude-code.billing';
  const anthropic = typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY !== '';
  const login = row.control === 'login' ? loginValue(row, live) : null;
  const { value, source } = resolvedValue(env, workspace, row.key);
  const inherited = inheritedValue(env, workspace, row.key);
  const fallback = defaultValue(row.key);
  const shown =
    row.key === 'tokens.equivalents'
      ? equivalentsRows(value ?? fallback ?? {})
      : row.key === 'harness.opencode.enabled'
        ? false
        : login
          ? login
          : billing
            ? { id: 'anthropic', variable: 'ANTHROPIC_API_KEY', found: anthropic }
            : (value ?? fallback ?? null);
  const changed =
    row.control !== 'login' &&
    row.control !== 'env' &&
    row.key !== 'harness.opencode.enabled' &&
    source.origin === 'key' &&
    source.level === (page ? 'workspace' : 'global');
  return {
    key: row.key,
    label: row.label,
    explanation: harnessExplain(row, live),
    category: row.category,
    group: row.group,
    control: row.control,
    values: valuesOf(env, workspace, row, catalogues),
    value: shown,
    source: (row.control === 'login' || row.control === 'env'
      ? { level: 'global', origin: 'key' }
      : source) as SettingRow['source'],
    default: fallback ?? null,
    inherited: inherited ?? fallback ?? null,
    version: row.version ?? null,
    error: billing && anthropic ? 'ANTHROPIC_API_KEY replaces the Claude subscription.' : null,
    locked: row.locked ?? null,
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
      row.columns ??
      (row.control === 'records'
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
        : null),
    fixed: row.control === 'records' ? false : null,
    choices:
      row.control === 'run'
        ? keepCurrentRun(runChoices(env, workspace, row.key !== 'run.default', catalogues), shown)
        : null,
    reading: null,
    sourceText:
      row.control === 'login' || row.control === 'env'
        ? 'From this computer.'
        : sourceText(source, page, changed),
    changed,
    reset: changed ? (page ? 'Use the inherited value' : 'Back to default') : null,
    item: row.item ?? null,
  };
}

function kindDeliverValue(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  kind: string,
): { value: { level: string; target: string }; source: { level: string; origin: string } } {
  const loaded = loadedWorkspace(env, workspace);
  const kinds = definitions(env, loaded).kinds();
  const resolved = kinds.resolved.get(kind);
  try {
    const found = resolveDeliver({
      kind,
      bases: kindBases(kinds, kind),
      kindDefault: resolved?.value.deliver,
      config: configLevels(env, loaded, { strict: false }),
    });
    if (found.source === 'kind' || found.source === 'launch') {
      return { value: found.value, source: { level: 'default', origin: 'default' } };
    }
    return { value: found.value, source: found.source.source };
  } catch {
    return {
      value: resolved?.value.deliver ?? { level: 'apply', target: 'main' },
      source: { level: 'default', origin: 'default' },
    };
  }
}

function rowsFor(env: NodeJS.ProcessEnv, workspace: string | undefined): CatalogRow[] {
  const loaded = loadedWorkspace(env, workspace);
  const kinds = [...definitions(env, loaded).kinds().resolved.keys()];
  const anthropic = typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY !== '';
  return catalog(kinds).filter((row) => {
    if (workspace && row.globalOnly) return false;
    if (row.key === 'harness.claude-code.billing' && !anthropic) return false;
    return true;
  });
}

function findRow(env: NodeJS.ProcessEnv, workspace: string | undefined, key: string): CatalogRow {
  const row = rowsFor(env, workspace).find((candidate) => candidate.key === key);
  if (!row) throw new RucherError('CONFIG_INVALID', `No setting ${key} on this page`);
  return row;
}

export function settingsList(env: NodeJS.ProcessEnv, params: PageLive) {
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
    settings: rowsFor(env, workspace).map((row) =>
      rowOf(env, workspace, row, params.live, params.catalogues),
    ),
  };
  return SettingsListResultSchema.parse(result);
}

function applyChange(
  env: NodeJS.ProcessEnv,
  workspace: string | undefined,
  key: string,
  value: unknown,
  catalogues: Partial<Record<string, EditorCatalogue>> = {},
): { setting: SettingRow; undo: string; message: string } {
  refuseBroken(env, workspace);
  const row = findRow(env, workspace, key);
  if (row.locked) throw new RucherError('CONFIG_INVALID', row.locked);
  if (row.control === 'login' || row.control === 'env') {
    throw new RucherError('CONFIG_INVALID', `${key} is not a config setting`);
  }
  if (key === 'run.allowed' && value !== REMOVE) refuseNewOffAllowed(env, workspace, value);
  if (row.control === 'run' && value !== REMOVE) refuseNewOffRun(env, workspace, key, value);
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
    jsonPath: written.path,
    key,
    workspace: workspace ?? null,
    previous,
    had,
    after: stamp(next),
  });
  return {
    setting: rowOf(env, workspace, row, undefined, catalogues),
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
  params: PageLive & { key: string; value: unknown },
) {
  const row = findRow(env, params.workspace, params.key);
  return applyChange(
    env,
    params.workspace,
    params.key,
    parseValue(row, params.value),
    params.catalogues,
  );
}

export function settingsReset(env: NodeJS.ProcessEnv, params: PageLive & { key: string }) {
  const row = findRow(env, params.workspace, params.key);
  if (row.control === 'key' && row.keyId) {
    refuseBroken(env, params.workspace);
    keysSet(env, { id: row.keyId, value: '' });
    return {
      setting: rowOf(env, params.workspace, row, params.live, params.catalogues),
      undo: null,
      message: 'Key removed.',
    };
  }
  return applyChange(env, params.workspace, params.key, REMOVE, params.catalogues);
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
  if (row.key === 'decide.model') {
    try {
      const root = JSON.parse(before) as { decider?: unknown; decide?: { model?: unknown } };
      if (root.decider === undefined && root.decide?.model !== undefined) {
        return { path: ['decide', 'model'], value };
      }
    } catch {
      // A broken file is refused before a write.
    }
    return { path: ['decider'], value };
  }
  const kindDeliver = /^deliver\.kinds\.([^.]+)\.(level|target)$/.exec(row.key);
  if (row.key !== 'deliver.level' && row.key !== 'deliver.target' && !kindDeliver) {
    return { path: row.path, value };
  }
  const own = pageDeliver(before);
  const loaded = loadedWorkspace(env, workspace);
  let resolved: { level?: string; target?: string } | undefined;
  try {
    const values = resolvedConfig(env, loaded, { strict: false }).values;
    const key = kindDeliver ? `deliver.kinds.${kindDeliver[1]}` : 'deliver';
    resolved = (values.get(key) ?? values.get('deliver')) as
      | { level?: string; target?: string }
      | undefined;
  } catch {
    resolved = undefined;
  }
  if (kindDeliver) {
    const kinds = {
      ...(own.kinds as Record<string, { level?: string; target?: string }> | undefined),
    };
    const written = kinds[kindDeliver[1]!];
    const current = {
      ...(typeof written === 'string' ? { level: written } : written),
    };
    const field = kindDeliver[2] as 'level' | 'target';
    if (value === REMOVE) {
      delete current[field];
      if (field === 'level') delete current.target;
    } else current[field] = value as string;
    if (value !== REMOVE && field === 'target' && current.level === undefined) {
      current.level = kindDeliverValue(env, workspace, kindDeliver[1]!).value.level;
    }
    if (Object.keys(current).length) kinds[kindDeliver[1]!] = current;
    else delete kinds[kindDeliver[1]!];
    if (Object.keys(kinds).length) own.kinds = kinds;
    else delete own.kinds;
    return { path: ['deliver'], value: Object.keys(own).length ? own : REMOVE };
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

export function settingsUndo(env: NodeJS.ProcessEnv, params: PageLive & { token: string }) {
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
  const restore: unknown = record.had ? record.previous : REMOVE;
  const next = editJsonKey(current, record.jsonPath, restore);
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
    setting: rowOf(env, params.workspace, row, params.live, params.catalogues),
    undo: null,
    message: 'Undone.',
  };
}

export function inspectSettingsFile(env: NodeJS.ProcessEnv, workspace?: string) {
  return fileBroken(env, workspace);
}
