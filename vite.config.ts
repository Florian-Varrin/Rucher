import { defineConfig } from 'vite-plus';

// What each package may import from the others; any other internal import fails the lint.
const ALLOWED_IMPORTS: Record<string, readonly string[]> = {
  protocol: [],
  system: [],
  config: ['protocol'],
  carnet: ['protocol'],
  render: ['protocol', 'config', 'carnet'],
  core: ['protocol', 'config', 'carnet', 'system', 'render'],
  'harness-claude-code': ['protocol', 'config', 'carnet', 'system', 'render', 'core'],
  mcp: ['protocol', 'config', 'carnet', 'system', 'render', 'core'],
  server: [
    'protocol',
    'config',
    'carnet',
    'system',
    'render',
    'core',
    'harness-claude-code',
    'mcp',
  ],
  cli: [
    'protocol',
    'config',
    'carnet',
    'system',
    'render',
    'core',
    'harness-claude-code',
    'mcp',
    'server',
  ],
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
