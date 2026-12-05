import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const KINDS_DIRECTORY = `${repositoryRoot}docs/kinds`;
export const PLUGIN_DIRECTORY = `${repositoryRoot}plugin`;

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
}

const LAUNCH_ARGUMENTS: Record<KindName, string> = {
  research: '<question> [--cold [--model <model>]] [--sandbox <name>]',
  plan: '<task>',
  implement: '<task>',
  review: '<agent | main[:<range>]> [--model <model>]',
};

const LAUNCH_DESCRIPTIONS: Record<KindName, string> = {
  research:
    'Launch a Rucher research agent: a fork, or a cold agent with --cold, that answers one question and changes nothing. Use for any question about how something works, why it behaves so, or what exists, when no change is asked yet. Use only when the human asks for an agent.',
  plan: 'Launch a Rucher plan agent: a fork, never the built-in Plan subagent or plan mode, that plans a change and asks its open questions, without implementing. Use only when the human asks for an agent, a change is wanted and its approach must be planned; for understanding alone, use research.',
  implement:
    'Launch a Rucher implement agent: a fork that implements a task in its own worktree. Use only when the human asks for an implementation fork.',
  review:
    'Launch a Rucher review agent: a cold agent that reviews an implement agent or the main repo. Use only when the human asks for a review.',
};

const COLD_DESCRIPTIONS: Partial<Record<KindName, string>> = {
  research:
    'Rucher research agent without the conversation: answers one question from code, docs and the web, changes nothing. Launched only through /rucher:start:research --cold.',
  review:
    'Rucher review agent without the conversation: reviews a diff against its task and plan, changes nothing. Launched only through /rucher:start:review.',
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
  };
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

## Contract to put in the prompt

${doc.contract}
`;
}

const RESOLUTION = `Arguments: $ARGUMENTS

Run it only when the human asked for it. \`agent_report(name?)\` picks the agent and shows its summary:

- named: the agent whose name starts with it, when only one does; otherwise Carnet lists the matches, so ask which one;
- not named: the first agent of "Waiting on you", the one the status line shows after \`next:\`;
- nothing waiting: say so in one line.

Show its text as is, then run the action of the agent's kind below, right after it. \`--text\` asks for the text mode of questions or findings.`;

export function renderNextSkill(docs: KindDoc[]): string {
  const actions = docs
    .map((doc) => `## ${doc.kind}: ${doc.action}\n\n${doc.nextAction}`)
    .join('\n\n');
  return `${frontmatter({
    name: 'next',
    description:
      "Run the next action of a finished Rucher agent, the top of Waiting on you when none is named: inject a research, validate a plan agent's questions and plan, apply an implement, commit a tested one, triage a review's findings. Use only when the human asks to handle the next agent, an agent's report, or to inject, validate, apply, commit or triage an agent.",
    'argument-hint': '[agent] [--text]',
  })}
${GENERATED('docs/kinds/*.md')}

# Next action of an agent

${RESOLUTION}

${actions}
`;
}

export function renderColdAgent(doc: KindDoc): string {
  const description = COLD_DESCRIPTIONS[doc.kind];
  if (!description) throw new Error(`${doc.kind} has no cold agent`);
  // No model key: the model comes from the config at launch.
  return `${frontmatter({
    name: doc.kind,
    description,
    disallowedTools: 'Edit, NotebookEdit',
  })}
${GENERATED(`docs/kinds/${doc.kind}.md`)}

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
  files.set('skills/next/SKILL.md', renderNextSkill(docs));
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
