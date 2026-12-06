import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// Sources, not the packages: this script runs while the workspace packages build.
import { parseFrontmatter } from '../../carnet/src/frontmatter.ts';
import { type KindFields, KindFieldsSchema } from '../../protocol/src/kinds.ts';
import { templateLiteral } from './prompt-core.ts';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const KINDS_DIRECTORY = `${repositoryRoot}docs/kinds`;
export const ACTIONS_DIRECTORY = `${repositoryRoot}docs/actions`;
export const PLUGIN_DIRECTORY = `${repositoryRoot}plugin`;
export const CARNET_PROMPT_DIRECTORY = `${repositoryRoot}packages/carnet/src/prompt`;

export const KIND_NAMES = ['research', 'plan', 'implement', 'review', 'free'] as const;
export type KindName = (typeof KIND_NAMES)[number];

export interface KindDoc {
  kind: KindName;
  fields: KindFields;
  intro: string;
  // Absent for a kind with no start command of its own.
  launch: string | undefined;
  contract: string;
}

const LAUNCH_ARGUMENTS: Partial<Record<KindName, string>> = {
  research: '<question> [--cold [--model <model>]] [--sandbox <name>]',
  plan: '<task> [--cold [--model <model>]] [--sandbox <name>]',
  implement: '<task> [--cold [--model <model>]]',
  review: '<agent | main[:<range>]> [--model <model>]',
};

const LAUNCH_DESCRIPTIONS: Partial<Record<KindName, string>> = {
  research:
    'Launch a Rucher research agent (fork, or cold with --cold): answers one question, like how something works or why, and changes nothing. Only when the human asks for an agent.',
  plan: 'Launch a Rucher plan agent (fork, or cold with --cold; never the built-in Plan subagent or plan mode): plans a wanted change and asks its questions; for understanding alone, use research. Only when the human asks for an agent.',
  implement:
    'Launch a Rucher implement agent (fork, or cold with --cold) coding in its own worktree. Only when the human asks for one.',
  review:
    'Launch a Rucher review agent: a cold agent reviewing an implement agent or the main repo. Only when the human asks.',
};

const COLD_DESCRIPTIONS: Partial<Record<KindName, string>> = {
  research:
    'Cold Rucher research agent: answers one question, changes nothing. Only through /rucher:start:research --cold.',
  plan: 'Cold Rucher plan agent: plans a change from its brief, changes nothing. Only through /rucher:start:plan --cold or a cold promotion.',
  implement:
    'Cold Rucher implement agent: implements its brief in its worktree. Only through /rucher:start:implement --cold or a cold promotion.',
  review:
    'Cold Rucher review agent: reviews a diff, changes nothing. Only through /rucher:start:review.',
};

const article = (kind: KindName) => (/^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`);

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
  const launch = parts.get('Launch');
  const contract = parts.get('Contract');
  if (!contract) throw new Error(`docs/kinds/${kind}.md needs a Contract section`);
  if (launch && !LAUNCH_ARGUMENTS[kind]) {
    throw new Error(`docs/kinds/${kind}.md has a Launch section but no launch arguments`);
  }
  const intro = body
    .slice(0, body.search(/^## /m))
    .replace(/^# .*\n/m, '')
    .trim();
  return { kind, fields: parsed.data, intro, launch, contract };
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

export function renderLaunchSkill(doc: KindDoc): string {
  const description = LAUNCH_DESCRIPTIONS[doc.kind];
  const argumentHint = LAUNCH_ARGUMENTS[doc.kind];
  if (!doc.launch || !description || !argumentHint) {
    throw new Error(`${doc.kind} has no start command`);
  }
  return `${frontmatter({
    name: doc.kind,
    description,
    'argument-hint': argumentHint,
  })}
${GENERATED(`docs/kinds/${doc.kind}.md`)}

# Launch ${article(doc.kind)} agent

${doc.intro}

Arguments: $ARGUMENTS

${doc.launch}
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

Only when the human asked. Call \`agent_report\` with the agent named in the arguments, or without a name for the first agent of "Waiting on you". Show its summary as is, then follow its \`Next:\` steps right after it; \`--text\` asks for the text mode they describe. Several matches: ask which one. Nothing waiting: say so in one line.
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

export function carnetPromptFiles(docs: KindDoc[], actions: ActionDoc[]): Map<string, string> {
  return new Map([
    ['next-actions.ts', renderNextSteps(actions)],
    ['kinds.ts', renderBuiltInKinds(docs)],
  ]);
}

// Files no longer generated, removed so a stale copy never compiles beside its replacement.
const RETIRED_PROMPTS = ['kind-contracts.ts'];

export function writeCarnetPrompts(directory = CARNET_PROMPT_DIRECTORY): void {
  for (const file of RETIRED_PROMPTS) rmSync(`${directory}/${file}`, { force: true });
  for (const [file, content] of carnetPromptFiles(readKinds(), readActions())) {
    writeFileSync(`${directory}/${file}`, content);
  }
}

const COLD_BRIEF =
  'You do not see the conversation. Your first call is `agent_brief` with your name: your mission, the documents to read (open them from their path when the work needs them), and what the main attached.';

// Subagents share the main's working directory, so the worktree is reached by its path.
const COLD_WORKTREE =
  'Your brief names your worktree: start every shell command with `cd <worktree> &&` and give files by absolute path.';

export function renderColdAgent(doc: KindDoc): string {
  const description = COLD_DESCRIPTIONS[doc.kind];
  if (!description) throw new Error(`${doc.kind} has no cold agent`);
  // No model key: the model comes from the config at launch. The guard, not the tool list, keeps an
  // implement agent's edits in its worktree.
  const fields: Record<string, string> = { name: doc.kind, description };
  const access = [doc.fields.access ?? []].flat();
  if (!access.includes('worktree')) fields.disallowedTools = 'Edit, NotebookEdit';
  const brief = access.includes('worktree') ? `${COLD_BRIEF} ${COLD_WORKTREE}` : COLD_BRIEF;
  return `${frontmatter(fields)}
${GENERATED(`docs/kinds/${doc.kind}.md`)}

${brief}

${doc.contract}
`;
}

// Claude Code names a command by its folder under commands/, so start/<kind> reads /rucher:start:<kind>;
// skills/ is read one level deep and can't nest.
export const LAUNCH_DIRECTORY = 'commands/start';

export function pluginFiles(docs: KindDoc[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const doc of docs) {
    if (doc.launch) files.set(`${LAUNCH_DIRECTORY}/${doc.kind}/SKILL.md`, renderLaunchSkill(doc));
    if (COLD_DESCRIPTIONS[doc.kind]) files.set(`agents/${doc.kind}.md`, renderColdAgent(doc));
  }
  files.set('skills/next/SKILL.md', renderNextSkill());
  return files;
}

// Folders no longer generated: removed so a stale command never sits beside its new name.
const RETIRED_FOLDERS = [
  ...KIND_NAMES.map((kind) => `skills/${kind}`),
  ...['inject', 'validate', 'apply', 'triage', 'finish', 'report'].map(
    (action) => `skills/${action}`,
  ),
];

export function writeKindFiles(pluginDirectory = PLUGIN_DIRECTORY): void {
  for (const folder of [...RETIRED_FOLDERS, LAUNCH_DIRECTORY]) {
    rmSync(`${pluginDirectory}/${folder}`, { recursive: true, force: true });
  }
  for (const [path, content] of pluginFiles(readKinds())) {
    const target = `${pluginDirectory}/${path}`;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
