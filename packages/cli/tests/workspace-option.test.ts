import { createWorkspace, openWorkspaceCarnet, loadWorkspace } from '@rucher/carnet';
import { expect, test } from 'vite-plus/test';
import { workspaceChoices, workspaceLines } from '../src/commands/picker.ts';
import { withoutWorkspaceOption } from '../src/main.ts';
import { withWorkspace } from '../src/session.ts';
import { chooseWorkspace, namedWorkspace, openCliCarnet } from '../src/workspace-option.ts';
import { makeIo, tempDirectory } from './helpers.ts';

test('the workspace option and its value never read as positionals of a launch', () => {
  expect(withoutWorkspaceOption(['shop-auth', '--ws', 'shop', '--active'])).toEqual([
    'shop-auth',
    '--active',
  ]);
  expect(withoutWorkspaceOption(['--ws', 'shop', 'shop-auth'])).toEqual(['shop-auth']);
  expect(withoutWorkspaceOption(['--ws=shop', 'shop-auth', '--ws=shop'])).toEqual(['shop-auth']);
});

function twoWorkspaces() {
  const io = makeIo();
  const api = tempDirectory('repo-api-');
  createWorkspace('blog', { env: io.env });
  createWorkspace('shop', { env: io.env, repos: [api] });
  createWorkspace('wiki', { env: io.env });
  const carnet = openWorkspaceCarnet(loadWorkspace('shop', io.env), { env: io.env });
  carnet.sessions.create({ id: 'in-shop', kind: 'temp', cwd: api });
  carnet.close();
  return { io, api };
}

test('workspace choices list the most recently used first, then by name', () => {
  const { io } = twoWorkspaces();
  const choices = workspaceChoices(io.env);
  expect(choices.map((choice) => choice.name)).toEqual(['shop', 'blog', 'wiki']);
  expect(workspaceLines(choices)[1]).toMatch(/^2 {2}blog {2}never$/);
});

test('without a resolved workspace, a terminal asks and the choice acts like --ws', async () => {
  const { io, api } = twoWorkspaces();
  io.cwd = api;
  const offered: string[][] = [];
  await chooseWorkspace(io, undefined, {
    interactive: true,
    choose: async (choices) => {
      offered.push(choices.map((choice) => choice.name));
      return 'shop';
    },
  });
  expect(offered).toEqual([['shop', 'blog', 'wiki']]);
  expect(io.env.RUCHER_WS).toBe('shop');
  const carnet = openCliCarnet(io);
  expect(carnet.workspace?.name).toBe('shop');
  carnet.close();
});

test('nothing is asked with --ws, from a run directory, or without a terminal', async () => {
  const { io } = twoWorkspaces();
  const never = async (): Promise<string> => {
    throw new Error('asked');
  };
  await chooseWorkspace(io, 'blog', { interactive: true, choose: never });
  await chooseWorkspace(io, undefined, { interactive: false, choose: never });
  const inRun = { ...io, cwd: loadWorkspace('wiki', io.env).runDirectory };
  await chooseWorkspace(inRun, undefined, { interactive: true, choose: never });
  expect(io.env.RUCHER_WS).toBeUndefined();
  expect(() => openCliCarnet(io)).toThrowError(
    expect.objectContaining({
      code: 'NO_WORKSPACE',
      message: expect.stringContaining('--ws <name>'),
    }),
  );
});

test('hints carry the workspace, since the directory no longer picks it', () => {
  expect(withWorkspace('rucher resume x', 'shop')).toBe('rucher resume x --ws shop');
  expect(withWorkspace('rucher resume x', null)).toBe('rucher resume x');
});

test('a workspace named as an argument and by --ws must agree', () => {
  expect(namedWorkspace({ name: 'shop' })).toBe('shop');
  expect(namedWorkspace({ ws: 'shop' })).toBe('shop');
  expect(namedWorkspace({ name: 'shop', ws: 'shop' })).toBe('shop');
  expect(() => namedWorkspace({ name: 'shop', ws: 'store' })).toThrow('Two workspaces given');
});
