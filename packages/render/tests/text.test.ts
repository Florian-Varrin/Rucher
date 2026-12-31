import { expect, test } from 'vite-plus/test';
import {
  coldMissionText,
  commandEndedText,
  eventUsage,
  formatTokens,
  formatUsage,
  INSTRUCTIONS,
  launchRequestText,
} from '../src/index.ts';

test('MCP server instructions stay under the 4096-character cut', () => {
  expect(INSTRUCTIONS.length).toBeLessThan(4096);
});

test('token counts read in k and M', () => {
  expect([formatTokens(950), formatTokens(12_400), formatTokens(2_350_000)]).toEqual([
    '950',
    '12k',
    '2.4M',
  ]);
});

test('usage is read back from an event payload only when it is whole', () => {
  const usage = {
    turns: 3,
    input: 1000,
    cacheRead: 20_000,
    cacheCreation: 500,
    output: 800,
    firstContext: 15_000,
    lastContext: 21_000,
  };
  expect(eventUsage({ payload: { usage } })).toEqual(usage);
  expect(eventUsage({ payload: { usage: { turns: 3 } } })).toBeUndefined();
  expect(formatUsage(usage)).toBe('22k in · 800 out · starts at 15k · 3 turns');
});

test('a command is said to be cut only when a restart left it without a return code', () => {
  const said = (exitCode: number | null, recovered: boolean) =>
    commandEndedText({ command: 'pnpm test', exitCode, recovered });
  const cut = said(null, true);
  expect(cut).toContain('`pnpm test` ended without a return code: a restart');
  expect(cut).toContain('run it again with `rucher run`');
  for (const recovered of [true, false]) {
    expect(said(1, recovered)).toBe(
      'Your background command `pnpm test` ended with code 1. Its output is where the call that started it said. Go on with your task.',
    );
  }
  expect(said(null, false)).toBe(
    'Your background command `pnpm test` ended without a return code. Its output is where the call that started it said. Go on with your task.',
  );
});

test('a cold mission is the task, then the step and the attachments', () => {
  expect(coldMissionText({ task: 'Review the cart', attachments: [] })).toBe('Review the cart.');
  expect(
    coldMissionText({
      task: 'Review the cart.',
      step: { chain: 'plan-implement', index: 2 },
      attachments: [
        { type: 'doc', label: 'docs/cart.md' },
        { type: 'for_main', agent: 'cart' },
      ],
    }),
  ).toBe(
    'Review the cart.\n\nStep 3 of the plan-implement chain. Attached: docs/cart.md and the report of cart.',
  );
  expect(coldMissionText({ task: undefined, attachments: [] })).toBe('');
});

test('a launch request keeps what the human chose and tells the main not to launch', () => {
  const text = launchRequestText({
    proposal: 4,
    instruction: 'Plan the cache',
    kind: 'plan',
    attachments: [{ type: 'doc', label: 'docs/cache.md' }],
    attachmentInputs: [{ type: 'doc', path: '/r/docs/cache.md' }],
  });
  expect(text).toBe(
    [
      'Launch request 4.',
      '',
      'Plan the cache',
      '',
      'Kind: plan, chosen by the human, keep it.',
      'Attached: docs/cache.md. Pass them on as `attachments`: [{"type":"doc","path":"/r/docs/cache.md"}].',
      'A fork needs no mission.',
      'Call `launch_prepare` with proposal 4: a name, a one-line task label, the mode, and for a cold agent a mission, `why` and `done` written from the conversation. Do not launch it: the supervisor does.',
    ].join('\n'),
  );
  expect(launchRequestText({ proposal: 1, instruction: 'x', attachments: [] })).toContain(
    'not chosen, pick it',
  );
});
