import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { reportOnce } from '../src/commands/report.ts';
import { makeCarnet, makeIo, SESSION } from './helpers.ts';

function planAgent() {
  const made = makeCarnet();
  const path = join(made.root, 'cache.md');
  writeFileSync(path, '# cache\n\n## Understanding\n\nu\n\n## Plan\n\n### 1. Step\n');
  made.carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  made.carnet.questions.add(SESSION, 'cache', [{ text: 'Where?', recommendation: 'Redis' }]);
  made.carnet.agents.finish(SESSION, 'cache', { reportPath: path, hasQuestions: true });
  return { ...made, path };
}

test('prints the plan with each question beside its answer', () => {
  const { carnet } = planAgent();
  const io = makeIo();
  expect(reportOnce(carnet, io, 'cache', {})).toBe(0);
  const text = io.output.join('');
  expect(text).toContain('## Plan\n\n### 1. Step');
  expect(text).toContain('1. Where?\n   Recommended: Redis\n   Answered: open\n');
});

test('a compacted agent says so on a first line, only when printing', () => {
  const { carnet, path } = planAgent();
  const printed = (options = {}) => {
    const io = makeIo();
    reportOnce(carnet, io, 'cache', options);
    return io.output.join('');
  };
  expect(printed()).not.toContain('compacted');
  carnet.events.compacted(carnet.agents.require(SESSION, 'cache'), [{ uuid: 'a' }]);
  expect(printed().split('\n')[0]).toBe('compacted once');
  expect(printed({ path: true })).toBe(`${path}\n`);
  expect(printed({ prBody: true })).not.toContain('compacted');
});

test('--path prints the report path alone', () => {
  const { carnet, path } = planAgent();
  const io = makeIo();
  reportOnce(carnet, io, 'cache', { path: true });
  expect(io.output.join('')).toBe(`${path}\n`);
});

test('--edit opens the report in $EDITOR, else $VISUAL, and fails without either', () => {
  const { carnet, path } = planAgent();
  const opened: string[] = [];
  const openEditor = (editor: string, file: string) => {
    opened.push(`${editor} ${file}`);
    return 0;
  };
  reportOnce(carnet, makeIo({ env: { EDITOR: 'nano', VISUAL: 'code' } }), 'cache', {
    edit: true,
    openEditor,
  });
  reportOnce(carnet, makeIo({ env: { VISUAL: 'code' } }), 'cache', { edit: true, openEditor });
  expect(opened).toEqual([`nano ${path}`, `code ${path}`]);
  expect(() =>
    reportOnce(carnet, makeIo({ env: {} }), 'cache', { edit: true, openEditor }),
  ).toThrow('No editor set');
});

test('without --session, the agent is found in any open session of the workspace', () => {
  const { carnet, root } = planAgent();
  const other = '7a1c2e90-5b44-4f0e-9d3a-0c8e1f2b3a4d';
  carnet.sessions.upsertFromHook({ session_id: other, cwd: root, source: 'startup' });
  expect(carnet.sessions.default()?.id).toBe(other);
  const io = makeIo();
  expect(reportOnce(carnet, io, 'cache', {})).toBe(0);
  expect(io.output.join('')).toContain('## Plan');
  expect(() => reportOnce(carnet, makeIo(), 'cache', { session: other })).toThrow(
    'No agent "cache"',
  );
});

test('an unknown agent is an error', () => {
  const { carnet } = planAgent();
  expect(() => reportOnce(carnet, makeIo(), 'nope', {})).toThrow('No agent "nope"');
});

test('--commit-message and --pr-body give a PR from an implement report', () => {
  const made = makeCarnet();
  const path = join(made.root, 'fix.md');
  writeFileSync(
    path,
    '# fix\n\n## Done\n\n- a.ts\n\n## To test\n\nrun it\n\n## Risks\n\nnone\n\n## Commit message\n\nFix the cache\n',
  );
  made.carnet.agents.start(SESSION, { name: 'fix', task: 't', kind: 'implement' });
  made.carnet.agents.finish(SESSION, 'fix', { reportPath: path, hasQuestions: false });
  const title = makeIo();
  reportOnce(made.carnet, title, 'fix', { commitMessage: true });
  expect(title.output.join('')).toBe('Fix the cache\n');
  const body = makeIo();
  reportOnce(made.carnet, body, 'fix', { prBody: true });
  expect(body.output.join('')).toBe(
    '## Done\n\n- a.ts\n\n## To test\n\nrun it\n\n## Risks\n\nnone\n',
  );
});
