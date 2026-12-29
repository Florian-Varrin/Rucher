import { builtInKind } from '@rucher/config';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  GENERATED_DIRECTORY,
  generatedFiles,
  KIND_NAMES,
  parseKind,
  PLUGIN_DIRECTORY,
  pluginFiles,
  readActions,
  readKinds,
  readStartBody,
  START_SKILL,
  writeKindFiles,
} from '../scripts/kinds.ts';

const files = pluginFiles(readKinds(), readStartBody());
const start = files.get(START_SKILL) ?? '';

function frontmatterOf(text: string): Record<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match?.[1]) throw new Error('no frontmatter');
  const fields: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const separator = line.indexOf(': ');
    const key = line.slice(0, separator);
    const raw = line.slice(separator + 2);
    // A plain YAML scalar can't hold ': ' or start with '[', so those must be quoted.
    if (raw.startsWith('"')) fields[key] = JSON.parse(raw) as string;
    else if (raw.startsWith("'")) fields[key] = raw.slice(1, -1).replaceAll("''", "'");
    else {
      expect(raw).not.toMatch(/: |^\[/);
      fields[key] = raw;
    }
  }
  return fields;
}

test('the plugin skills and agents are generated from docs/kinds', () => {
  for (const [path, content] of files) {
    expect(readFileSync(`${PLUGIN_DIRECTORY}/${path}`, 'utf8')).toBe(content);
  }
});

test('one start skill for every kind, a cold agent per built-in, and next covers every next action', () => {
  expect([...files.keys()].sort()).toEqual([
    'agents/free.md',
    'agents/implement.md',
    'agents/plan.md',
    'agents/research.md',
    'agents/review.md',
    'agents/spec-index.md',
    'agents/verify.md',
    'skills/next/SKILL.md',
    'skills/start/SKILL.md',
  ]);
  const next = files.get('skills/next/SKILL.md') ?? '';
  expect(frontmatterOf(next).name).toBe('next');
  expect(next).toContain('`agent_report`');
  expect(next).toContain('the first agent of "Waiting on the user"');
  expect(next).toContain('`Next:` steps');
  expect(next.length).toBeLessThan(1000);
});

test('Config holds every next step and contract, generated from docs/actions and docs/kinds', () => {
  const actions = readActions();
  for (const [file, content] of generatedFiles(readKinds(), actions)) {
    expect(readFileSync(`${GENERATED_DIRECTORY}/${file}`, 'utf8')).toBe(content);
  }
  const parts = Object.fromEntries(
    actions.map((action) => [action.name, Object.keys(action.parts)]),
  );
  expect(parts).toEqual({
    apply: [
      'ask',
      'nothing',
      'resume',
      'resume_server',
      'option',
      'steps',
      'steps_server',
      'now',
      'now_server',
      'commit',
    ],
    blocked: ['blocked', 'blocked_server'],
    close: ['option'],
    deliver: ['keep', 'option', 'commit', 'steps', 'push', 'pr'],
    discuss: ['discuss'],
    inject: ['option', 'steps', 'route'],
    later: ['option', 'after'],
    modify: ['option', 'option_server'],
    more: ['option', 'page'],
    plan: ['approve', 'split', 'unsplit', 'ask'],
    promote: ['option', 'option_server', 'job', 'job_server', 'route'],
    question: ['questions'],
    read: ['ask'],
    'resume-source': ['option', 'option_server', 'route', 'job', 'job_server'],
    spawn: ['option', 'option_server', 'route', 'job', 'job_server'],
    triage: ['triage', 'decide', 'route', 'after', 'after_server', 'promote', 'promote_server'],
    waves: ['option'],
    spec: ['loses', 'ask', 'ask_server'],
    step: [
      'alternatives',
      'worktree',
      'worktree_server',
      'ask',
      'back',
      'back_server',
      'waiting',
      'next',
    ],
  });
  const triage = actions.find((action) => action.name === 'triage')?.parts ?? {};
  expect(triage.decide).toContain('**Pass 1, what:**');
  expect(triage.route).toContain('**Accept all recommended (Recommended);**');
  expect(triage.route).toContain('{{routes}}');
  expect(triage.after).toContain(
    "attachments: [{type: 'findings', review: <review name>, n: [..]}]",
  );
  expect(Object.values(triage).join('\n')).not.toContain('review_brief');
  const apply = actions.find((action) => action.name === 'apply')?.parts ?? {};
  expect(apply.commit).toContain('**Commit (Recommended):**');
  expect(actions.find((action) => action.name === 'plan')?.parts.ask).toContain(
    '`rucher report <name> --edit`',
  );
  const inject = actions.find((action) => action.name === 'inject')?.parts.option ?? '';
  expect(inject).toContain('**Inject:**');
  expect(inject).toContain('**Inject and summarize:**');
});

test('the start skill names agents without a kind word, a review <target>-check, and launches as Carnet says', () => {
  expect(start).toContain('without a kind word');
  expect(start).toContain('`<target>-check`');
  expect(start).toContain('`Launch:` line');
  expect(start).not.toContain('## Contract');
  for (const kind of KIND_NAMES) expect(start).not.toContain(`rucher:${kind}`);
  expect(start.length).toBeLessThan(3000);
  const fields = frontmatterOf(start);
  expect(fields['argument-hint']).toMatch(/^<kind> <task> \[--fork\|--cold\]/);
  expect(start).toContain('`ISOLATION_REQUIRED`');
  expect(start).toContain('Arguments: $ARGUMENTS');
});

test('the start description routes understanding to research and planned changes to plan', () => {
  const description = String(frontmatterOf(start).description);
  expect(description).toContain('how something works');
  expect(description).toContain('for understanding alone, use research');
  expect(description).toContain('never the built-in Plan subagent or plan mode');
});

test('frontmatter is valid and every skill and agent stays reachable by the model', () => {
  for (const [path, content] of files) {
    const fields = frontmatterOf(content);
    const name = path.startsWith('agents/')
      ? path.slice('agents/'.length, -'.md'.length)
      : path.split('/').at(-2);
    expect(fields.name).toBe(name);
    expect(fields.description).toBeTruthy();
    expect(fields['disable-model-invocation']).toBeUndefined();
  }
  for (const kind of KIND_NAMES) {
    expect(frontmatterOf(files.get(`agents/${kind}.md`) ?? '').description).toContain(
      `/rucher:start ${kind}`,
    );
  }
});

test('writing the plugin removes the folders it no longer generates', () => {
  const plugin = mkdtempSync(join(tmpdir(), 'rucher-plugin-'));
  for (const stale of [
    'skills/validate',
    'skills/report',
    'skills/research',
    'commands/start/analyze',
    'commands/start/review',
  ]) {
    mkdirSync(join(plugin, stale), { recursive: true });
    writeFileSync(join(plugin, stale, 'SKILL.md'), 'stale');
  }
  mkdirSync(join(plugin, 'skills/rucher'), { recursive: true });
  writeFileSync(join(plugin, 'skills/rucher/SKILL.md'), 'kept');
  writeKindFiles(plugin);
  expect(existsSync(join(plugin, 'skills/validate'))).toBe(false);
  expect(existsSync(join(plugin, 'skills/report'))).toBe(false);
  expect(existsSync(join(plugin, 'skills/research'))).toBe(false);
  expect(existsSync(join(plugin, 'commands'))).toBe(false);
  expect(readFileSync(join(plugin, 'skills/rucher/SKILL.md'), 'utf8')).toBe('kept');
  expect(existsSync(join(plugin, START_SKILL))).toBe(true);
});

test('cold agents keep the contract, no fixed model, and Write only for their report', () => {
  for (const kind of ['research', 'review']) {
    const content = files.get(`agents/${kind}.md`) ?? '';
    const fields = frontmatterOf(content);
    expect(fields.name).toBe(kind);
    expect(fields.model).toBeUndefined();
    expect(fields.disallowedTools).toBe('Edit, NotebookEdit');
    expect(content).toContain('no Write except your report in the scratchpad');
    expect(content).toContain('agent_done');
  }
  expect(existsSync(`${PLUGIN_DIRECTORY}/agents/analyze.md`)).toBe(false);
});

test('the cold free agent has no tool fence, and works in a worktree only when its brief names one', () => {
  const free = files.get('agents/free.md') ?? '';
  expect(frontmatterOf(free).disallowedTools).toBeUndefined();
  expect(free).toContain('When your brief names a worktree, start every shell command');
});

test('the cold plan agent stays read-only, and the cold implement agent edits from its worktree', () => {
  const plan = files.get('agents/plan.md') ?? '';
  expect(frontmatterOf(plan).disallowedTools).toBe('Edit, NotebookEdit');
  expect(plan).toContain('`agent_brief`');
  const implement = files.get('agents/implement.md') ?? '';
  expect(frontmatterOf(implement).disallowedTools).toBeUndefined();
  expect(frontmatterOf(implement).model).toBeUndefined();
  expect(implement).toContain('`cd <worktree> &&`');
  expect(implement).toContain('git reset --hard');
  expect(implement).toContain('reset nothing');
});

test('each kind document declares the mode Carnet launches it in by default', () => {
  for (const doc of readKinds()) expect(doc.fields.mode).toBe(builtInKind(doc.kind)?.fields.mode);
});

test('a kind document must declare its name, valid fields and its contract', () => {
  expect(() => parseKind('research', '---\nname: analyze\n---\n')).toThrow(/declares name analyze/);
  expect(() => parseKind('research', '---\nname: research\nmode: sideways\n---\n')).toThrow(
    /docs\/kinds\/research.md: mode/,
  );
  expect(() => parseKind('research', '---\nname: research\n---\n## Launch\n\nx\n')).toThrow(
    /needs a Contract section/,
  );
});
