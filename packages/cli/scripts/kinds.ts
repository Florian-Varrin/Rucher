import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { templateLiteral } from './prompt-core.ts';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const KINDS_DIRECTORY = `${repositoryRoot}docs/kinds`;
export const PLUGIN_DIRECTORY = `${repositoryRoot}plugin`;
export const CARNET_PROMPT_DIRECTORY = `${repositoryRoot}packages/carnet/src/prompt`;

export const KIND_NAMES = ['research', 'plan', 'implement', 'review'] as const;
export type KindName = (typeof KIND_NAMES)[number];

export interface KindDoc {
  kind: KindName;
  meta: Record<string, string>;
  intro: string;
  launch: string;
  contract: string;
  action: string;
  nextAction: string;
  nextSteps: Record<string, string>;
}

const LAUNCH_ARGUMENTS: Record<KindName, string> = {
  research: '<question> [--cold [--model <model>]] [--sandbox <name>]',
  plan: '<task> [--cold [--model <model>]] [--sandbox <name>]',
  implement: '<task> [--cold [--model <model>]]',
  review: '<agent | main[:<range>]> [--model <model>]',
};

const LAUNCH_DESCRIPTIONS: Record<KindName, string> = {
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

function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match?.[1]) throw new Error('kind document has no frontmatter');
  const meta: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const [key, ...rest] = line.split(':');
    if (key && rest.length) meta[key.trim()] = rest.join(':').trim();
  }
  return { meta, body: text.slice(match[0].length) };
}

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
  if (meta.kind !== kind) throw new Error(`docs/kinds/${kind}.md declares kind ${meta.kind}`);
  const parts = sections(body);
  const actionTitle = [...parts.keys()].find((title) => title.startsWith('Next action: '));
  const launch = parts.get('Launch');
  const contract = parts.get('Contract');
  if (!launch || !contract || !actionTitle) {
    throw new Error(`docs/kinds/${kind}.md needs Launch, Contract and Next action sections`);
  }
  const intro = body
    .slice(0, body.search(/^## /m))
    .replace(/^# .*\n/m, '')
    .trim();
  return {
    kind,
    meta,
    intro,
    launch,
    contract,
    action: actionTitle.slice('Next action: '.length),
    nextAction: parts.get(actionTitle) ?? '',
    nextSteps: nextStepParts(kind, parts.get(actionTitle) ?? ''),
  };
}

const NEXT_MARKER = /^<!-- next:(\w+) -->$/m;

// The text before the first marker is for human readers; Carnet returns only the marked parts.
function nextStepParts(kind: KindName, nextAction: string): Record<string, string> {
  const pieces = nextAction.split(NEXT_MARKER);
  if (pieces.length < 3)
    throw new Error(`docs/kinds/${kind}.md has no <!-- next:<state> --> marker`);
  const steps: Record<string, string> = {};
  for (let index = 1; index < pieces.length; index += 2) {
    steps[pieces[index] ?? ''] = (pieces[index + 1] ?? '').trim();
  }
  return steps;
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
  return `${frontmatter({
    name: doc.kind,
    description: LAUNCH_DESCRIPTIONS[doc.kind],
    'argument-hint': LAUNCH_ARGUMENTS[doc.kind],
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
${GENERATED('docs/kinds/*.md')}

# Next action of an agent

Arguments: $ARGUMENTS

Only when the human asked. Call \`agent_report\` with the agent named in the arguments, or without a name for the first agent of "Waiting on you". Show its summary as is, then follow its \`Next:\` steps right after it; \`--text\` asks for the text mode they describe. Several matches: ask which one. Nothing waiting: say so in one line.
`;
}

const GENERATED_TS = (source: string) =>
  `// Generated from ${source} by pnpm run build. Do not edit.`;

export function renderNextSteps(docs: KindDoc[]): string {
  const kinds = docs.map((doc) => {
    const states = Object.entries(doc.nextSteps).map(
      ([state, text]) => `    ${state}: ${templateLiteral(text)},`,
    );
    return `  ${doc.kind}: {\n${states.join('\n')}\n  },`;
  });
  return `${GENERATED_TS('docs/kinds/*.md')}\nexport const NEXT_STEPS: Record<string, Record<string, string>> = {\n${kinds.join('\n')}\n};\n`;
}

export function renderKindContracts(docs: KindDoc[]): string {
  const kinds = docs.map((doc) => `  ${doc.kind}: ${templateLiteral(doc.contract)},`);
  return `${GENERATED_TS('docs/kinds/*.md')}\nexport const KIND_CONTRACTS: Record<string, string> = {\n${kinds.join('\n')}\n};\n`;
}

export function carnetPromptFiles(docs: KindDoc[]): Map<string, string> {
  return new Map([
    ['next-actions.ts', renderNextSteps(docs)],
    ['kind-contracts.ts', renderKindContracts(docs)],
  ]);
}

export function writeCarnetPrompts(directory = CARNET_PROMPT_DIRECTORY): void {
  for (const [file, content] of carnetPromptFiles(readKinds())) {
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
  if (doc.meta.tools !== 'full') fields.disallowedTools = 'Edit, NotebookEdit';
  const brief = doc.meta.worktree === 'true' ? `${COLD_BRIEF} ${COLD_WORKTREE}` : COLD_BRIEF;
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
    files.set(`${LAUNCH_DIRECTORY}/${doc.kind}/SKILL.md`, renderLaunchSkill(doc));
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
