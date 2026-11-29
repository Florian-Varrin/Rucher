import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const KINDS_DIRECTORY = `${repositoryRoot}docs/kinds`;
export const PLUGIN_DIRECTORY = `${repositoryRoot}plugin`;

export const KIND_NAMES = ['research', 'analyze', 'implement', 'review'] as const;
export type KindName = (typeof KIND_NAMES)[number];

export interface KindDoc {
  kind: KindName;
  meta: Record<string, string>;
  intro: string;
  launch: string;
  contract: string;
  action: string;
  finalAction: string;
}

const LAUNCH_ARGUMENTS: Record<KindName, string> = {
  research: '<question> [--cold]',
  analyze: '<task>',
  implement: '<task>',
  review: '<agent | main[:<range>]>',
};

const LAUNCH_DESCRIPTIONS: Record<KindName, string> = {
  research:
    'Launch a Rucher research agent: a fork, or a cold agent with --cold, that answers one question and changes nothing. Use only when the human asks for a research agent.',
  analyze:
    'Launch a Rucher analyze agent: a fork that plans a task and asks its open questions, without implementing. Use only when the human asks for an analysis.',
  implement:
    'Launch a Rucher implement agent: a fork that implements a task in its own worktree. Use only when the human asks for an implementation fork.',
  review:
    'Launch a Rucher review agent: a cold agent that reviews an implement agent or the main repo. Use only when the human asks for a review.',
};

const COLD_DESCRIPTIONS: Partial<Record<KindName, string>> = {
  research:
    'Rucher research agent without the conversation: answers one question from code, docs and the web, changes nothing. Launched only through /rucher:research --cold.',
  review:
    'Rucher review agent without the conversation: reviews a diff against its task and plan, changes nothing. Launched only through /rucher:review.',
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
  const actionTitle = [...parts.keys()].find((title) => title.startsWith('Final action: '));
  const launch = parts.get('Launch');
  const contract = parts.get('Contract');
  if (!launch || !contract || !actionTitle) {
    throw new Error(`docs/kinds/${kind}.md needs Launch, Contract and Final action sections`);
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
    action: actionTitle.slice('Final action: '.length),
    finalAction: parts.get(actionTitle) ?? '',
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

Run a final action only when the human asked for it. Which agent:

- named: the agent whose name starts with it, when only one does; otherwise ask which one;
- not named, one agent waiting on a final action (\`agent_list\` shows \`→ <action>\`): that one;
- several: list them and let the human choose, with \`AskUserQuestion\` when possible, in no imposed order;
- none: say so in one line.

The agent's kind picks the action below. \`--text\` asks for the text mode of questions or findings.`;

export function renderFinishSkill(docs: KindDoc[]): string {
  const actions = docs
    .map((doc) => `## ${doc.kind}: ${doc.action}\n\n${doc.finalAction}`)
    .join('\n\n');
  return `${frontmatter({
    name: 'finish',
    description:
      "Run the final action of a finished Rucher agent, chosen by its kind: inject a research, validate an analyze's questions and plan, apply an implement, triage a review's findings. Use only when the human asks to handle, finish, inject, validate, apply or triage an agent.",
    'argument-hint': '[agent] [--text]',
  })}
${GENERATED('docs/kinds/*.md')}

# Final action of an agent

${RESOLUTION}

${actions}
`;
}

// A shortcut the human types; the model reaches the same procedure through finish.
export function renderAliasSkill(doc: KindDoc): string {
  return `${frontmatter({
    name: doc.action,
    description: `Shortcut of /rucher:finish for ${article(doc.kind)} agent: ${doc.action}.`,
    'argument-hint': doc.kind === 'implement' ? '[agent]' : '[agent] [--text]',
    'disable-model-invocation': true,
  })}
${GENERATED(`docs/kinds/${doc.kind}.md`)}

# ${doc.action[0]?.toUpperCase()}${doc.action.slice(1)} ${article(doc.kind)} agent

${RESOLUTION.replace("The agent's kind picks the action below.", `Only ${doc.kind} agents qualify.`)}

${doc.finalAction}
`;
}

export function renderColdAgent(doc: KindDoc): string {
  const description = COLD_DESCRIPTIONS[doc.kind];
  const model = doc.meta.cold_model;
  if (!description || !model) throw new Error(`${doc.kind} has no cold agent`);
  return `${frontmatter({
    name: doc.kind,
    description,
    model,
    disallowedTools: 'Edit, Write, NotebookEdit',
  })}
${GENERATED(`docs/kinds/${doc.kind}.md`)}

${doc.contract}
`;
}

export function pluginFiles(docs: KindDoc[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const doc of docs) {
    files.set(`skills/${doc.kind}/SKILL.md`, renderLaunchSkill(doc));
    files.set(`skills/${doc.action}/SKILL.md`, renderAliasSkill(doc));
    if (COLD_DESCRIPTIONS[doc.kind]) files.set(`agents/${doc.kind}.md`, renderColdAgent(doc));
  }
  files.set('skills/finish/SKILL.md', renderFinishSkill(docs));
  return files;
}

export function writeKindFiles(): void {
  for (const [path, content] of pluginFiles(readKinds())) {
    const target = `${PLUGIN_DIRECTORY}/${path}`;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
