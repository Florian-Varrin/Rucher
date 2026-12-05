import { expect, test } from 'vite-plus/test';
import { handleSessionStart, resumeContext, resumeSummary, rulesVersion } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

test('resume context keeps the status and drops the oldest events to fit', () => {
  const { carnet } = withSession();
  for (let index = 0; index < 30; index++)
    carnet.events.log(SESSION, { type: 'tested', note: `step ${index}` });
  const session = carnet.sessions.require(SESSION);
  const full = resumeContext(carnet, session);
  expect(full).toContain('Waiting on you');
  expect(full).not.toContain('step 9\n');
  expect(full).toContain('step 10');
  expect(full.endsWith('step 29')).toBe(true);

  const small = resumeContext(carnet, session, { maxCharacters: 400 });
  expect(small.length).toBeLessThanOrEqual(400);
  expect(small).toContain('Waiting on you');
  expect(small.endsWith('step 29')).toBe(true);
  expect(resumeContext(carnet, session, { maxCharacters: 50 })).toHaveLength(50);
});

test('resume context lists the last events by time', () => {
  const { carnet } = withSession();
  carnet.events.log(SESSION, { type: 'tested', note: 'recent' });
  carnet.db
    .prepare("INSERT INTO events (session, at, type, note) VALUES (?, ?, 'tested', 'moved')")
    .run(SESSION, '2026-10-30T09:00:00.000Z');
  const context = resumeContext(carnet, carnet.sessions.require(SESSION));
  expect(context.indexOf('moved')).toBeLessThan(context.indexOf('recent'));
  expect(context.endsWith('recent')).toBe(true);
});

test('a session started by rucher gets context only on resume', () => {
  const { carnet, root } = withSession();
  const base = { session_id: SESSION, cwd: root };
  const env = {
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(carnet.requireWorkspace(), {}),
  };
  expect(handleSessionStart(carnet, { ...base, source: 'startup' }, env).additionalContext).toBe(
    undefined,
  );
  const resumed = handleSessionStart(carnet, { ...base, source: 'resume' }, env);
  expect(resumed.additionalContext).toContain('resumed: no open agent');
});

test('resume context shows the session notes as a summary line', () => {
  const { carnet } = withSession();
  carnet.notes.add({
    kind: 'decision',
    text: 'auth stays cookie based: partners need cookies',
    session: SESSION,
  });
  const context = resumeContext(carnet, carnet.sessions.require(SESSION));
  expect(context).toContain('Notes  1 added');
  expect(context).not.toContain('+ #1');
});

test('resume injects the one-line summary only: the transcript keeps the notes', () => {
  const { carnet, root } = withSession();
  carnet.notes.add({
    kind: 'decision',
    text: 'auth stays cookie based',
    session: SESSION,
  });
  const base = { session_id: SESSION, cwd: root };
  const env = {
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(carnet.requireWorkspace(), {}),
  };
  expect(
    handleSessionStart(carnet, { ...base, source: 'startup' }, env).additionalContext,
  ).toContain('auth stays cookie based');
  const resumed = handleSessionStart(carnet, { ...base, source: 'resume' }, env);
  expect(resumed.contextParts[0]).toContain('resumed:');
  expect(resumed.contextParts[0]).not.toContain('\n');
  expect(resumed.additionalContext).not.toContain('auth stays cookie based');
});

test('the resume summary is one line naming what waits, what runs and the last step', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'theme-vue', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'theme-pass', task: 't', kind: 'plan' });
  carnet.agents.finish(SESSION, 'theme-pass', { reportPath: 'p.md', hasQuestions: false });
  carnet.table.set(SESSION, { text: 'Reviewing the theme' });
  const summary = resumeSummary(carnet, carnet.sessions.require(SESSION));
  expect(summary).not.toContain('\n');
  expect(summary).toMatch(/^Rucher session .+ resumed: Main: Reviewing the theme; /);
  expect(summary).toContain('1 waiting on you, first theme-pass (plan validate');
  expect(summary).toContain('1 running');
  expect(summary).toMatch(/last event \d\d:\d\d {2}finished {2}theme-pass/);
  expect(summary.endsWith('Full state: session_resume_info.')).toBe(true);
});
