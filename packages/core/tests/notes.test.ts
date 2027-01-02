import { toolPayload } from './guard-helpers.ts';
import { notesPath, reportPath } from '@rucher/system';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  agentCallContext,
  agentFence,
  type Carnet,
  checkToolCall,
  compactionBrief,
  createWorkspace,
  guardServerCall,
  openWorkspaceCarnet,
  prepareServerNew,
  subagentVerdict,
} from '../src/index.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { tempDirectory } from './helpers.ts';

function serverSession(): { carnet: Carnet; session: string; repo: string } {
  const root = tempDirectory('notes-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'shop-api');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: start.session.id, repo };
}

function agent(carnet: Carnet, session: string, name: string, kind = 'research') {
  const created = carnet.agents.create(session, { name, task: 't', kind, fork: true }).agent;
  return { id: created.id, notes: notesPath(carnet.workspace!, name, created.id) };
}

function writes(carnet: Carnet, id: number, path: string): boolean {
  const { access, context } = agentCallContext(carnet, id);
  return checkToolCall(access, { action: 'write-file', filePath: path }, context).allow;
}

test('a read-only brief names the notes, a worktree brief has no Notes section', () => {
  const { carnet, session } = serverSession();
  const look = agent(carnet, session, 'look');
  agent(carnet, session, 'build', 'implement');
  expect(renderBrief(carnet.brief(session, 'look'))).toContain(
    `## Notes\n\nKeep working notes in \`${look.notes}\``,
  );
  expect(renderBrief(carnet.loaded(session, 'look'))).toContain(look.notes);
  expect(renderBrief(carnet.brief(session, 'build'))).not.toContain('## Notes');
  expect(existsSync(dirname(look.notes))).toBe(true);
});

test('an agent writes its own notes, never those of another, in both modes', () => {
  const { carnet, session, repo } = serverSession();
  const look = agent(carnet, session, 'look');
  const other = agent(carnet, session, 'other');
  writeFileSync(other.notes, 'theirs\n');
  carnet.agents.pairSubagent(session, 'sub-look', ['look'], 'fork');
  const terminal = (path: string) =>
    subagentVerdict(
      carnet,
      toolPayload({
        session_id: session,
        agent_id: 'sub-look',
        tool_name: 'Write',
        file_path: path,
      }),
      [],
      ['look'],
    ).allow;
  const server = (path: string) =>
    guardServerCall(carnet, {
      session,
      agent: look.id,
      tool: 'Write',
      input: { file_path: path },
      cwd: carnet.workspace!.runDirectory,
      access: 'read-only',
      fenced: true,
    }) === undefined;
  const folder = dirname(look.notes);
  const refused = [
    other.notes,
    `${folder}/../notes/other-${other.id}.md`,
    `${look.notes}/../other-${other.id}.md`,
    join(folder, 'new.md'),
    `${look.notes}.bak`,
    folder,
    join(repo, 'cart.ts'),
  ];
  for (const write of [terminal, server, (path: string) => writes(carnet, look.id, path)]) {
    expect(write(look.notes)).toBe(true);
    for (const path of refused) expect([path, write(path)]).toEqual([path, false]);
  }
});

test('a link or a folder where the notes go opens nothing', () => {
  const { carnet, session, repo } = serverSession();
  const linked = agent(carnet, session, 'linked');
  const folder = agent(carnet, session, 'folder');
  const target = join(repo, 'cart.ts');
  writeFileSync(target, 'cart\n');
  symlinkSync(target, linked.notes);
  mkdirSync(folder.notes);
  expect(writes(carnet, linked.id, linked.notes)).toBe(false);
  expect(writes(carnet, linked.id, target)).toBe(false);
  expect(writes(carnet, folder.id, join(folder.notes, 'x.md'))).toBe(false);
  for (const name of ['linked', 'folder']) {
    expect(renderBrief(carnet.brief(session, name))).not.toContain('## Notes');
  }
});

test('an agent promoted in place keeps its notes', () => {
  const { carnet, session } = serverSession();
  const look = agent(carnet, session, 'look', 'plan');
  carnet.agents.finishWith(session, 'look', {
    reportPath: reportPath(carnet.workspace!, 'look', look.id),
  });
  carnet.agents.update(session, 'look', { status: 'review' });
  const promoted = carnet.agents.promoteWith(session, 'look', { kind: 'implement' }).agent;
  expect(agentFence(carnet, promoted).roots).toContain(look.notes);
  expect(writes(carnet, look.id, look.notes)).toBe(true);
});

test('a refused write names the notes of an agent that has them', () => {
  const { carnet, session, repo } = serverSession();
  const look = agent(carnet, session, 'look');
  carnet.agents.pairSubagent(session, 'sub-look', ['look'], 'fork');
  const file = join(repo, 'cart.ts');
  const reason = `the research contract is read-only: write only to the report in your scratchpad and the notes ${look.notes}`;
  expect(
    subagentVerdict(
      carnet,
      toolPayload({
        session_id: session,
        agent_id: 'sub-look',
        tool_name: 'Write',
        file_path: file,
      }),
      [],
      ['look'],
    ),
  ).toMatchObject({ allow: false, reason });
  const report = reportPath(carnet.workspace!, 'look', look.id);
  const { access, context } = agentCallContext(carnet, look.id);
  expect(
    checkToolCall(
      access,
      { action: 'write-file', filePath: file },
      { ...context, roots: undefined },
    ),
  ).toMatchObject({
    allow: false,
    reason: expect.stringContaining(`the report ${report}, the notes ${look.notes} and`),
  });
});

test('the compaction brief follows the agent type, a custom kind its extends chain', () => {
  const of = (name: string, root?: string) =>
    compactionBrief({
      role: 'agent',
      name,
      kindDef: {
        name,
        layer: root ? 'user' : 'built-in',
        ...(root ? { root } : { root: name }),
        abbr: 'xx',
        mode: 'fork',
        access: ['read-only'],
        target: 'none',
        produces: ['report'],
        contract: 'x',
      },
    });
  expect(of('implement')).toContain('files you changed');
  expect(of('implement')).toContain('checks you ran');
  expect(of('review')).toContain('file:line');
  expect(of('review')).toContain('ruled out');
  expect(of('plan')).toContain("human's decisions");
  expect(of('plan')).toContain('mission');
  expect(of('research')).toContain('with its source');
  expect(of('verify')).toContain('left to check');
  expect(of('free')).toContain('what is left');
  expect(of('secure-review', 'review')).toBe(of('review'));
  expect(compactionBrief({ role: 'orchestrator', name: 'conductor', kindDef: null })).toContain(
    'state of the steps',
  );
  expect(compactionBrief({ role: 'orchestrator', name: 'conductor', kindDef: null })).toContain(
    'waits for an answer',
  );
});
