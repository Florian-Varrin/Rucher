import type { LaunchProposalView, PendingItem } from '@rucher/protocol';
import { expect, test, vi } from 'vite-plus/test';
import { createSeries } from '../src/item/store.ts';
import { createLauncher } from '../src/launch/store.ts';
import { createSaveUnsent } from '../src/shell/save-unsent.ts';

const question = { id: 'q1', options: [], expected: { who: 'human', why: '' } };

function world() {
  const listed = { s1: [question], s2: [question] } as unknown as Record<string, PendingItem[]>;
  const kept: string[] = [];
  const series = createSeries({
    desk: { request: vi.fn() as never, refresh: () => Promise.resolve() },
    chat: { keepUnsent: async (_, content) => void kept.push(content.text) },
    items: (session) => listed[session] ?? [],
  });
  const launcher = createLauncher();
  const saveMessages = vi.fn(() => Promise.resolve(true));
  const drafts: Record<string, string> = {};
  const view = { proposals: [{ id: 7 }], jobs: [{ id: 3, can: { done: {} } }] };
  const sessions = [{ id: 's1', view }] as never;
  const save = createSaveUnsent({
    chat: { saveUnsent: saveMessages },
    series,
    launcher,
    jobDone: { drafts },
    sessions: () => sessions,
  });
  return { listed, kept, series, launcher, drafts, save, saveMessages };
}

test('with nothing else written, the messages are saved and the app may restart', async () => {
  const { save, saveMessages, series } = world();
  series.open('s1');
  series.write('q1', ' ');
  expect(await save()).toBe(true);
  expect(saveMessages).toHaveBeenCalledOnce();
});

test.each([
  ['a text', (series: ReturnType<typeof world>['series']) => series.write('q1', 'half')],
  ['a pick', (series: ReturnType<typeof world>['series']) => series.pickAnswer('q1', 0, ['redis'])],
])('%s in an answer left aside holds the restart', async (_, write) => {
  const { save, saveMessages, series } = world();
  series.open('s1');
  write(series);
  series.open('s2');
  expect(await save()).toBe(false);
  expect(saveMessages).not.toHaveBeenCalled();
});

test('an answer whose item is gone goes to the drafts instead', async () => {
  const { save, series, listed, kept } = world();
  series.open('s1');
  series.write('q1', 'half');
  series.open('s2');
  listed.s1 = [];
  expect(await save()).toBe(true);
  expect(kept).toEqual(['half']);
});

test('an instruction not sent holds the restart until it is cleared', async () => {
  const { save, launcher } = world();
  await launcher.open('s1', null);
  launcher.setTask('Audit the TTLs');
  launcher.close();
  expect(await save()).toBe(false);
  await launcher.open('s1', null);
  launcher.setTask('');
  launcher.close();
  expect(await save()).toBe(true);
});

test.each([
  ['holds the restart', 7, false],
  ['holds nothing once its proposal is gone', 8, true],
])('a mission changed on a proposal %s', async (_, id, restarts) => {
  const { save, launcher } = world();
  const proposal = { id, request: {}, fields: { mission: 'Audit' } };
  await launcher.openProposal('s1', null, proposal as unknown as LaunchProposalView);
  launcher.close();
  expect(await save()).toBe(true);
  await launcher.openProposal('s1', null, proposal as unknown as LaunchProposalView);
  launcher.setMission('Audit the TTLs');
  launcher.close();
  expect(await save()).toBe(restarts);
});

test('the summary of a job holds the restart while the job can be declared done', async () => {
  const { save, drafts } = world();
  drafts['s1/4'] = 'of a job that is gone';
  expect(await save()).toBe(true);
  drafts['s1/3'] = 'half';
  expect(await save()).toBe(false);
});
