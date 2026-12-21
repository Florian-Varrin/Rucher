import { defineConfig } from 'vite-plus';

// What each package may import from the others; any other internal import fails the lint.
const ALLOWED_IMPORTS: Record<string, readonly string[]> = {
  protocol: [],
  system: [],
  config: ['protocol'],
  carnet: ['protocol'],
  render: ['protocol', 'config', 'carnet'],
  core: ['protocol', 'config', 'carnet', 'system', 'render'],
  'harness-claude-code': ['protocol', 'system', 'core'],
  mcp: ['protocol', 'core'],
  server: ['protocol', 'system', 'core', 'harness-claude-code', 'mcp'],
  cli: ['protocol', 'system', 'core', 'harness-claude-code', 'mcp', 'server'],
  gui: ['protocol'],
};

const PACKAGES = Object.keys(ALLOWED_IMPORTS);

// Sources only: a package's tests may run it with the packages above it, as the CLI does.
const zones = PACKAGES.map((name) => ({
  target: `./packages/${name}/src`,
  from: PACKAGES.filter((other) => other !== name && !ALLOWED_IMPORTS[name]!.includes(other)).map(
    (other) => `./packages/${other}`,
  ),
  message: `@rucher/${name} may only import ${ALLOWED_IMPORTS[name]!.map((other) => `@rucher/${other}`).join(', ') || 'no other package'}.`,
}));

type Restriction = { message: string; regex?: string; group?: string[] };
type RestrictedNames = { name: string; importNames: string[]; message: string };

const OS_ACCESS: Restriction = {
  regex: '^(node:)?(fs|child_process|os)(/.*)?$',
  message: 'Files, processes and the machine are reached through @rucher/system.',
};

const tool = (scope: string, owner: string): Restriction => ({
  group: [`${scope}/*`],
  message: `Only @rucher/${owner} knows ${scope}.`,
});

// A tool's SDK stays in the one package that translates it.
const TOOLS: Record<string, Restriction[]> = Object.fromEntries(
  PACKAGES.map((name) => [
    name,
    [
      ...(name.startsWith('harness-') ? [] : [tool('@anthropic-ai', 'harness-claude-code')]),
      ...(name === 'mcp' ? [] : [tool('@modelcontextprotocol', 'mcp')]),
    ],
  ]),
);

// Config only reads its definition files.
const CONFIG_WRITES: RestrictedNames[] = [
  {
    name: 'node:fs',
    importNames: [
      'appendFileSync',
      'copyFileSync',
      'cpSync',
      'default',
      'mkdirSync',
      'renameSync',
      'rmSync',
      'unlinkSync',
      'writeFileSync',
    ],
    message: '@rucher/config only reads its definition files.',
  },
];

const OWN_IMPORTS: Record<string, { paths?: RestrictedNames[]; patterns: Restriction[] }> = {
  carnet: { patterns: [OS_ACCESS] },
  core: { patterns: [OS_ACCESS] },
  config: {
    paths: CONFIG_WRITES,
    patterns: [{ ...OS_ACCESS, regex: '^(node:)?(fs/promises|child_process|os)(/.*)?$' }],
  },
};

// Core files that still reach the OS directly: move them behind @rucher/system, then drop them here.
const CORE_OS_DEBT = [
  'actions/agents.ts',
  'actions/launch.ts',
  'brief.ts',
  'carnet.ts',
  'code/git-trees.ts',
  'context-files.ts',
  'documents.ts',
  'guard.ts',
  'launch-plan.ts',
  'prompt/prompt.ts',
  'render.ts',
  'report.ts',
  'run-directory-files.ts',
  'sandbox.ts',
  'search.ts',
  'shell.ts',
  'status/line.ts',
  'workspace/backup.ts',
  'workspace/merge.ts',
  'workspace/rename.ts',
  'workspace/undo.ts',
  'workspace/workspace.ts',
];

const CODE_ACCESS: Restriction = {
  regex: '^\\.{1,2}/(\\.\\./)*code/',
  message:
    'The generic core does not know code (rule 9): go through the workspace provider or list the file in CODE_DEBT.',
};

// Generic core files that still import the code module, until a second domain shows the abstraction.
const CODE_DEBT = [
  // Resolves deliver and makes the promote's worktree requirement text.
  'actions/launch.ts',
  // Cleans the git branches and worktrees of an archived session.
  'actions/sessions.ts',
  // Reads where an agent's deliver stands.
  'next-steps.ts',
  // Moves the git trees of the merged workspaces.
  'workspace/merge.ts',
  // Moves the git trees of the renamed workspace.
  'workspace/rename.ts',
];

// The code module itself, the package's public face and the composition point of the domains.
const CODE_ALLOWED = ['code/**', 'index.ts', 'domains.ts'];

const knowsCode = (file: string) =>
  file.startsWith('code/') || CODE_ALLOWED.includes(file) || CODE_DEBT.includes(file);

const restricted = (paths: RestrictedNames[], patterns: Restriction[]) => ({
  'no-restricted-imports': ['error', { paths, patterns }] as ['error', object],
});

const overrides = [
  ...PACKAGES.map((name) => ({
    files: [`packages/${name}/src/**`],
    rules: restricted(OWN_IMPORTS[name]?.paths ?? [], [
      ...(OWN_IMPORTS[name]?.patterns ?? []),
      ...(name === 'core' ? [CODE_ACCESS] : []),
      ...TOOLS[name]!,
    ]),
  })),
  // A later override replaces the rule's options, so each debt file gets the limits it still keeps.
  // A glob comes first so the files it covers can still override it.
  ...[...new Set([...CODE_ALLOWED, ...CORE_OS_DEBT, ...CODE_DEBT])].map((file) => ({
    files: [`packages/core/src/${file}`],
    rules: restricted(
      [],
      [
        ...(CORE_OS_DEBT.includes(file) ? [] : [OS_ACCESS]),
        ...(knowsCode(file) ? [] : [CODE_ACCESS]),
        ...TOOLS.core!,
      ],
    ),
  })),
  {
    files: ['packages/cli/scripts/**'],
    rules: restricted(
      [],
      [
        {
          regex: '^@rucher/carnet(/|$)|/carnet/src/',
          message: 'Build scripts write to config, never to Carnet (rule 7).',
        },
      ],
    ),
  },
];

export default defineConfig({
  staged: {
    '*': 'vp check --fix',
  },
  fmt: { singleQuote: true },
  lint: {
    jsPlugins: [
      { name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' },
      // Oxlint's native import plugin has no no-restricted-paths.
      { name: 'import-js', specifier: 'eslint-plugin-import' },
    ],
    rules: {
      'vite-plus/prefer-vite-plus-imports': 'error',
      // `then` is a field of kind definitions, never awaited.
      'unicorn/no-thenable': 'off',
      'import-js/no-restricted-paths': ['error', { zones }],
    },
    overrides,
    settings: {
      // The development condition resolves a package to its sources, so zones match without a build.
      'import/resolver': { typescript: { conditionNames: ['development', 'import', 'default'] } },
    },
    options: { typeAware: true, typeCheck: true },
  },
  run: {
    cache: true,
  },
});
