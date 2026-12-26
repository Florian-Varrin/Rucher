import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// Sources, not the packages: this script runs while the workspace packages build.
import { parseFrontmatter } from '../../config/src/frontmatter.ts';
import {
  type KindFields,
  KindFieldsSchema,
  WorkflowFieldsSchema,
} from '../../protocol/src/kinds.ts';
import { type PresetFields, PresetFieldsSchema } from '../../protocol/src/preset.ts';
import { templateLiteral } from './prompt-core.ts';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const KINDS_DIRECTORY = `${repositoryRoot}docs/kinds`;
export const ACTIONS_DIRECTORY = `${repositoryRoot}docs/actions`;
export const WORKFLOWS_DIRECTORY = `${repositoryRoot}docs/workflows`;
export const PRESETS_DIRECTORY = `${repositoryRoot}docs/presets`;
export const PLUGIN_DIRECTORY = `${repositoryRoot}plugins/claude-code`;
export const SPEC_SKILL_SOURCE = `${repositoryRoot}docs/spec-skill/SKILL.md`;
export const GENERATED_DIRECTORY = `${repositoryRoot}packages/config/src/generated`;

export const KIND_NAMES = ['research', 'plan', 'implement', 'review', 'verify', 'free'] as const;
export type KindName = (typeof KIND_NAMES)[number];

export interface KindDoc {
  kind: KindName;
  fields: KindFields;
  intro: string;
  contract: string;
}

const GENERATED = (source: string) =>
  `<!-- Generated from ${source} by pnpm run build. Do not edit. -->`;

function sections(body: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const part of body.split(/^## /m).slice(1)) {
    const newline = part.indexOf('\n');
    result.set(part.slice(0, newline).trim(), part.slice(newline + 1).trim());
  }
  return result;
}

export function parseKind(kind: KindName, text: string): KindDoc {
  const { meta, body } = parseFrontmatter(text);
  const { name, ...rest } = meta;
  if (name !== kind) throw new Error(`docs/kinds/${kind}.md declares name ${String(name)}`);
  const parsed = KindFieldsSchema.safeParse(rest);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`docs/kinds/${kind}.md: ${issues.join('; ')}`);
  }
  const parts = sections(body);
  const contract = parts.get('Contract');
  if (!contract) throw new Error(`docs/kinds/${kind}.md needs a Contract section`);
  const intro = body
    .slice(0, body.search(/^## /m))
    .replace(/^# .*\n/m, '')
    .trim();
  return { kind, fields: parsed.data, intro, contract };
}

export interface ActionDoc {
  name: string;
  parts: Record<string, string>;
}

const NEXT_MARKER = /^<!-- next:(\w+) -->$/m;

// The text before the first marker is for human readers; Carnet returns only the marked parts.
export function parseAction(name: string, text: string): ActionDoc {
  const pieces = text.split(NEXT_MARKER);
  if (pieces.length < 3)
    throw new Error(`docs/actions/${name}.md has no <!-- next:<part> --> marker`);
  const parts: Record<string, string> = {};
  for (let index = 1; index < pieces.length; index += 2) {
    parts[pieces[index] ?? ''] = (pieces[index + 1] ?? '').trim();
  }
  return { name, parts };
}

export function readActions(): ActionDoc[] {
  return readdirSync(ACTIONS_DIRECTORY)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort()
    .map((file) => {
      const name = file.slice(0, -'.md'.length);
      return parseAction(name, readFileSync(`${ACTIONS_DIRECTORY}/${file}`, 'utf8'));
    });
}

export function readKinds(): KindDoc[] {
  return KIND_NAMES.map((kind) =>
    parseKind(kind, readFileSync(`${KINDS_DIRECTORY}/${kind}.md`, 'utf8')),
  );
}

// Plain YAML scalars break on ': ' and on a leading '[', which descriptions and hints use. The
// quote style matches the formatter's, so the generated files stay stable under vp check --fix.
function yamlValue(value: string | boolean): string {
  if (typeof value !== 'string' || !/[:#[\]{}"']/.test(value)) return String(value);
  return value.includes("'") ? JSON.stringify(value) : `'${value}'`;
}

function frontmatter(fields: Record<string, string | boolean>): string {
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${yamlValue(value)}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

export const START_ARGUMENTS =
  '<kind|workflow> <task> [--from <kind>] [--fork|--cold] [--model <model>] [--effort <level>] [--sandbox <name>] [--worktree] [--deliver <how>]';

const START_MARKER = '<!-- skill:start -->';

export function readStartBody(): string {
  const text = readFileSync(`${KINDS_DIRECTORY}/README.md`, 'utf8');
  const marker = text.indexOf(START_MARKER);
  if (marker < 0) throw new Error(`docs/kinds/README.md has no ${START_MARKER} marker`);
  return text.slice(marker + START_MARKER.length).trim();
}

export function renderStartSkill(body: string): string {
  return `${frontmatter({
    name: 'start',
    description:
      'Launch a Rucher agent, fork or cold: research answers one question, like how something works or why, and changes nothing; plan plans a wanted change and asks its questions (never the built-in Plan subagent or plan mode; for understanding alone, use research); implement codes in its own worktree; review reads a diff and reports findings; verify runs the full tests and the app, and fixes what is small; free, a custom kind, or a workflow (feature, bugfix…). Only when the human asks for an agent.',
    'argument-hint': START_ARGUMENTS,
  })}
${GENERATED('docs/kinds/README.md')}

# Launch an agent

Arguments: $ARGUMENTS

${body}
`;
}

export function renderNextSkill(): string {
  return `${frontmatter({
    name: 'next',
    description:
      'Next action of a finished Rucher agent (first waiting when none is named): inject, validate, apply, commit or triage. Only when the human asks.',
    'argument-hint': '[agent] [--text]',
  })}
${GENERATED('docs/actions/*.md')}

# Next action of an agent

Arguments: $ARGUMENTS

Call \`agent_report\` with the agent named in the arguments, or without a name for the first agent of "Waiting on the user". Show its summary as is, then follow its \`Next:\` steps; \`--text\` asks for the text mode they describe. Several matches: ask which one. Nothing waiting: say so in one line.
`;
}

const GENERATED_TS = (source: string) =>
  `// Generated from ${source} by pnpm run build. Do not edit.`;

export function renderNextSteps(actions: ActionDoc[]): string {
  const entries = actions.map((action) => {
    const parts = Object.entries(action.parts).map(
      ([part, text]) => `    ${part}: ${templateLiteral(text)},`,
    );
    const key = /^[a-z]+$/.test(action.name) ? action.name : `'${action.name}'`;
    return `  ${key}: {\n${parts.join('\n')}\n  },`;
  });
  return `${GENERATED_TS('docs/actions/*.md')}\nexport const NEXT_ACTIONS: Record<string, Record<string, string>> = {\n${entries.join('\n')}\n};\n`;
}

const PRINT_WIDTH = 100;

// Laid out as the formatter would, so vp check --fix leaves the generated file unchanged.
function fieldLine(key: string, value: unknown, indent: string): string {
  if (!Array.isArray(value)) return `${indent}${key}: ${literal(value)},`;
  const inline = `${indent}${key}: [${value.map(literal).join(', ')}],`;
  if (inline.length <= PRINT_WIDTH) return inline;
  return `${indent}${key}: [\n${value.map((item) => `${indent}  ${literal(item)},`).join('\n')}\n${indent}],`;
}

function literal(value: unknown): string {
  if (typeof value === 'string') return `'${value.replace(/[\\']/g, '\\$&')}'`;
  if (Array.isArray(value)) return `[${value.map(literal).join(', ')}]`;
  if (value && typeof value === 'object') {
    return `{ ${Object.entries(value)
      .map(([key, item]) => `${key}: ${literal(item)}`)
      .join(', ')} }`;
  }
  return String(value);
}

export function renderBuiltInKinds(docs: KindDoc[]): string {
  const kinds = docs.map((doc) => {
    const fields = Object.entries(doc.fields).map(([key, value]) =>
      fieldLine(key, value, '      '),
    );
    return `  {\n    name: '${doc.kind}',\n    fields: {\n${fields.join('\n')}\n    },\n    contract: ${templateLiteral(doc.contract)},\n  },`;
  });
  return `${GENERATED_TS('docs/kinds/*.md')}\nimport type { BuiltInKind } from '../kind-registry.ts';\n\nexport const BUILT_IN_KINDS: readonly BuiltInKind[] = [\n${kinds.join('\n')}\n];\n`;
}

export interface WorkflowDoc {
  name: string;
  source: string;
}

// Checked here so a broken built-in fails the build; Carnet parses the kept source itself.
export function parseWorkflow(file: string, text: string): WorkflowDoc {
  const { meta } = parseFrontmatter(text);
  const { name, extends: base, ...rest } = meta;
  if (name !== file) throw new Error(`docs/workflows/${file}.md declares name ${String(name)}`);
  if (base !== undefined) throw new Error(`docs/workflows/${file}.md: a built-in extends nothing`);
  const parsed = WorkflowFieldsSchema.safeParse(rest);
  const kindless = parsed.data?.steps?.some((step) => step.kind === undefined);
  if (!parsed.success || !parsed.data.steps || kindless) {
    const issues = parsed.success
      ? [kindless ? 'steps: each needs a kind' : 'steps: required']
      : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`docs/workflows/${file}.md: ${issues.join('; ')}`);
  }
  return { name, source: text.trim() };
}

export function readWorkflows(): WorkflowDoc[] {
  return readdirSync(WORKFLOWS_DIRECTORY)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort()
    .map((file) =>
      parseWorkflow(
        file.slice(0, -'.md'.length),
        readFileSync(`${WORKFLOWS_DIRECTORY}/${file}`, 'utf8'),
      ),
    );
}

export function renderBuiltInWorkflows(docs: WorkflowDoc[]): string {
  const workflows = docs.map(
    (doc) => `  {\n    name: '${doc.name}',\n    source: ${templateLiteral(doc.source)},\n  },`,
  );
  return `${GENERATED_TS('docs/workflows/*.md')}\nimport type { BuiltInWorkflow } from '../workflow-registry.ts';\n\nexport const BUILT_IN_WORKFLOWS: readonly BuiltInWorkflow[] = [\n${workflows.join('\n')}\n];\n`;
}

export interface PresetDoc {
  name: string;
  fields: PresetFields;
  text: string;
}

export function parsePreset(file: string, text: string): PresetDoc {
  const { meta, body } = parseFrontmatter(text);
  const { name, ...rest } = meta;
  if (name !== file) throw new Error(`docs/presets/${file}.md declares name ${String(name)}`);
  const parsed = PresetFieldsSchema.safeParse(rest);
  if (!parsed.success || !parsed.data.kind) {
    const issues = parsed.success
      ? ['kind: required']
      : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`docs/presets/${file}.md: ${issues.join('; ')}`);
  }
  return { name, fields: parsed.data, text: body.trim() };
}

export function readPresets(): PresetDoc[] {
  return readdirSync(PRESETS_DIRECTORY)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) =>
      parsePreset(
        file.slice(0, -'.md'.length),
        readFileSync(`${PRESETS_DIRECTORY}/${file}`, 'utf8'),
      ),
    );
}

export function renderBuiltInPresets(docs: PresetDoc[]): string {
  const presets = docs.map((doc) => {
    const fields = Object.entries(doc.fields).map(([key, value]) =>
      fieldLine(key, value, '      '),
    );
    return `  {\n    name: '${doc.name}',\n    fields: {\n${fields.join('\n')}\n    },\n    text: ${templateLiteral(doc.text)},\n  },`;
  });
  return `${GENERATED_TS('docs/presets/*.md')}\nimport type { BuiltInPreset } from '../preset-registry.ts';\n\nexport const BUILT_IN_PRESETS: readonly BuiltInPreset[] = [\n${presets.join('\n')}\n];\n`;
}

export function renderSpecSkill(text: string): string {
  return `${GENERATED_TS('docs/spec-skill/SKILL.md')}\nexport const SPEC_SKILL = ${templateLiteral(text)};\n`;
}

export function generatedFiles(
  docs: KindDoc[],
  actions: ActionDoc[],
  workflows: WorkflowDoc[] = readWorkflows(),
): Map<string, string> {
  return new Map([
    ['next-actions.ts', renderNextSteps(actions)],
    ['kinds.ts', renderBuiltInKinds(docs)],
    ['workflows.ts', renderBuiltInWorkflows(workflows)],
    ['presets.ts', renderBuiltInPresets(readPresets())],
    ['spec-skill.ts', renderSpecSkill(readFileSync(SPEC_SKILL_SOURCE, 'utf8'))],
  ]);
}

export function writeGeneratedDefinitions(directory = GENERATED_DIRECTORY): void {
  for (const [file, content] of generatedFiles(readKinds(), readActions())) {
    writeFileSync(`${directory}/${file}`, content);
  }
}

const COLD_BRIEF =
  'You do not see the conversation. Your first call is `agent_brief` with your name: your mission, the documents to read (open them from their path when the work needs them), and what the main attached.';

// Subagents share the main's working directory, so the worktree is reached by its path.
const IN_WORKTREE =
  'start every shell command with `cd <worktree> &&` and give files by absolute path.';
const COLD_WORKTREE = `Your brief names your worktree: ${IN_WORKTREE}`;
const COLD_MAYBE_WORKTREE = `When your brief names a worktree, ${IN_WORKTREE}`;

function firstSentence(text: string): string {
  const sentence = /^[^.]*\./.exec(text)?.[0] ?? text;
  return sentence.charAt(0).toLowerCase() + sentence.slice(1);
}

export function renderColdAgent(doc: KindDoc): string {
  const flag = doc.fields.mode === 'cold' ? '' : ' --cold';
  const description = `Cold Rucher ${doc.kind} agent: ${firstSentence(doc.intro)} Only through /rucher:start ${doc.kind}${flag} or a promotion that starts a new agent.`;
  // No model key: the model comes from the config at launch. The guard, not the tool list, keeps a
  // worktree agent's edits in its worktree.
  const fields: Record<string, string> = { name: doc.kind, description };
  const access = [doc.fields.access ?? []].flat();
  if (!access.includes('isolated')) fields.disallowedTools = 'Edit, NotebookEdit';
  const worktree = access[0] === 'isolated' ? COLD_WORKTREE : COLD_MAYBE_WORKTREE;
  const brief = access.includes('isolated') ? `${COLD_BRIEF} ${worktree}` : COLD_BRIEF;
  return `${frontmatter(fields)}
${GENERATED(`docs/kinds/${doc.kind}.md`)}

${brief}

${doc.contract}
`;
}

export const START_SKILL = 'skills/start/SKILL.md';

export function pluginFiles(docs: KindDoc[], startBody: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const doc of docs) files.set(`agents/${doc.kind}.md`, renderColdAgent(doc));
  files.set(START_SKILL, renderStartSkill(startBody));
  files.set('skills/next/SKILL.md', renderNextSkill());
  return files;
}

// Folders no longer generated: removed so a stale command never sits beside its new name.
const RETIRED_FOLDERS = [
  'commands/start',
  ...KIND_NAMES.map((kind) => `skills/${kind}`),
  ...['inject', 'validate', 'apply', 'triage', 'finish', 'report'].map(
    (action) => `skills/${action}`,
  ),
];

export function writeKindFiles(pluginDirectory = PLUGIN_DIRECTORY): void {
  for (const folder of RETIRED_FOLDERS) {
    rmSync(`${pluginDirectory}/${folder}`, { recursive: true, force: true });
  }
  if (
    existsSync(`${pluginDirectory}/commands`) &&
    !readdirSync(`${pluginDirectory}/commands`).length
  ) {
    rmSync(`${pluginDirectory}/commands`, { recursive: true });
  }
  for (const [path, content] of pluginFiles(readKinds(), readStartBody())) {
    const target = `${pluginDirectory}/${path}`;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
