import { createSSRApp, reactive } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, test, vi } from 'vite-plus/test';
import { ERROR_CODES, type JobView, memoryTransportPair, ProtocolError } from '@rucher/protocol';
import { createEarly, type EarlyState } from '../src/desk/early.ts';
import { createJobDone, emptyJobDone, jobKey, jobSubject } from '../src/desk/job-done.ts';
import JobDone from '../src/desk/JobDone.vue';
import { createDesk, type Desk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';

const ref = { session: 's', job: 1 };
const key = jobKey(ref);

const refusal = (data: object) => Object.assign(new Error('refused'), { data });

function setup(answers: (() => unknown)[], readsAtOnce = true, online = true) {
  const state = reactive(emptyJobDone());
  const sent: unknown[] = [];
  let refreshed = 0;
  const early: EarlyState = reactive({});
  const read = (): void => {
    effects.reading('state')();
    effects.reading('sessions')();
  };
  const effects = createEarly({
    state: early,
    online: () => online,
    read: () => {
      refreshed++;
      if (readsAtOnce) queueMicrotask(read);
    },
  });
  const jobDone = createJobDone(
    state,
    async (_method, params) => {
      sent.push(params);
      return answers.shift()!() as never;
    },
    effects,
  );
  const words = () => render(job(offer), { state, early });
  return { state, sent, jobDone, early, read, words, refreshed: () => refreshed };
}

const ok = () => ({ summary: 'x' });

describe('declaring a job done', () => {
  test('sends no summary and no commit when the user gives none', async () => {
    const { state, sent, jobDone, refreshed } = setup([ok]);
    jobDone.start(ref);
    state.drafts[key] = '  ';

    expect(await jobDone.declare(ref, { busy: 'Marking as done…' })).toBe('done');

    expect(sent).toEqual([ref]);
    expect(state.open).toBeNull();
    expect(state.drafts[key]).toBeUndefined();
    expect(refreshed()).toBe(1);
  });

  test('a refusal keeps the list and the summary', async () => {
    const missing = [{ text: 'redis is still at work.', agent: 'redis' }];
    const { state, jobDone } = setup([
      () => {
        throw refusal({ missing, stamp: 'now' });
      },
    ]);
    jobDone.start(ref);
    state.drafts[key] = 'Half';

    expect(await jobDone.declare(ref, { busy: 'Marking as done…' })).toBe('refused');

    expect(state.missing[key]).toEqual({ points: missing, stamp: 'now' });
    expect(state.drafts[key]).toBe('Half');
    expect(state.open).toBeNull();
  });

  test('the commit question leaves the dialog open, then the choice is sent', async () => {
    const ask = { text: 'Not committed.', choices: [] };
    const { state, sent, jobDone } = setup([
      () => {
        throw refusal({ ask, stamp: 'now' });
      },
      ok,
    ]);
    jobDone.start(ref);

    expect(await jobDone.declare(ref, { busy: 'Marking as done…' })).toBe('asked');
    expect(state.asks[key]).toEqual({ ...ask, stamp: 'now' });
    expect(state.open).toEqual(ref);

    expect(await jobDone.declare(ref, { busy: 'Marking as done…', commit: false })).toBe('done');
    expect(sent.at(-1)).toEqual({ ...ref, commit: false });
  });

  test('cannot be asked twice while under way', async () => {
    let release = () => {};
    const { early, sent, jobDone } = setup([
      () => new Promise((resolve) => (release = () => resolve(ok()))),
    ]);

    const first = jobDone.declare(ref, { busy: 'Committing…', commit: true });
    expect(await jobDone.declare(ref, { busy: 'Committing…', commit: true })).toBeUndefined();
    expect(early[jobSubject(ref)]?.effect).toEqual({ type: 'works', text: 'Committing…' });
    release();
    await first;

    expect(sent).toHaveLength(1);
  });

  test.each([
    new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed'),
    new ProtocolError(ERROR_CODES.INTERNAL_ERROR, 'job.done timed out', { kind: 'timed-out' }),
  ])('a lost answer is checked, lists nothing and keeps the summary: $message', async (error) => {
    const answers = [
      () => {
        throw error;
      },
    ];
    const { state, early, read, words, jobDone } = setup(answers, false);
    jobDone.start(ref);
    state.drafts[key] = 'Half';

    const declared = jobDone.declare(ref, { busy: 'Committing…' });
    await vi.waitFor(() => expect(early[jobSubject(ref)]?.checking).toBe(true), { timeout: 5000 });
    expect(await words()).toContain('aria-label="Checking…: Cache"');
    expect(state.open).toEqual(ref);
    read();
    expect(await declared).toBe('lost');

    expect(early).toEqual({});
    expect(state.missing[key]).toBeUndefined();
    expect(state.drafts[key]).toBe('Half');
    expect(state.open).toBeNull();
  });

  test('sends the stamp of what was shown', async () => {
    const { sent, jobDone } = setup([ok]);
    await jobDone.declare(ref, { busy: 'Committing…', commit: true, stamp: 'seen' });
    expect(sent).toEqual([{ ...ref, commit: true, stamp: 'seen' }]);
  });

  test.each([
    ['a success', ok, 'done'],
    [
      'a refusal',
      () => {
        throw refusal({ missing: [{ text: 'redis is still at work.' }] });
      },
      'refused',
    ],
  ])('says it is on its way until the state is read after %s', async (_, answer, outcome) => {
    let release = () => {};
    const held = () => new Promise<void>((resolve) => (release = resolve)).then(answer);
    const { early, read, words, jobDone } = setup([held], false);
    jobDone.start(ref);

    const declared = jobDone.declare(ref, { busy: 'Committing…' });
    expect(await words()).toContain('aria-label="Committing…: Cache"');
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await words()).toContain('aria-label="Committing…: Cache"');
    read();
    expect(await declared).toBe(outcome);
    expect(early).toEqual({});
  });

  test('asked while not connected, sends nothing and says so at once', async () => {
    const { state, sent, early, jobDone } = setup([], true, false);
    jobDone.start(ref);
    state.drafts[key] = 'Half';

    expect(await jobDone.declare(ref, { busy: 'Committing…' })).toBe('refused');

    expect([sent, early, state.drafts[key]]).toEqual([[], {}, 'Half']);
    expect(state.missing[key]!.points).toEqual([{ text: 'Not connected to a Rucher server' }]);
  });

  test('an error with no list shows its message', async () => {
    const { state, jobDone } = setup([
      () => {
        throw new Error('Not connected');
      },
    ]);
    await jobDone.declare(ref, { busy: 'Committing…' });
    expect(state.missing[key]!.points).toEqual([{ text: 'Not connected' }]);
  });
});

const job = (done?: object): JobView =>
  ({
    id: 1,
    title: 'Cache',
    owner: 'session',
    state: 'open',
    agents: ['redis'],
    finished: [],
    can: { rename: true, stop: false, ...(done ? { done } : {}) },
  }) as JobView;

function render(view: JobView, { state = emptyJobDone(), early = {} as EarlyState } = {}) {
  const desk = { state: { jobDone: state, early }, jobDone: {} } as unknown as Desk;
  return renderToString(createSSRApp(JobDone, { desk, session: 's', job: view }));
}

const offer = { hint: 'h', busy: 'Marking as done…' };

describe('the Done control of a job', () => {
  test('is there only when the server offers it', async () => {
    expect(await render(job())).not.toContain('job-done');
    expect(await render(job(offer))).toContain('aria-label="Mark job as done: Cache"');
  });

  test('is quieter while steps remain', async () => {
    const at = (state: string) =>
      render({ ...job(offer), steps: [{ state }] } as unknown as JobView);
    expect(await at('running')).toContain('early declare');
    expect(await at('done')).not.toContain('early');
  });

  test('stays busy while the server says an end is under way', async () => {
    const html = await render(job({ ...offer, busy: 'Committing…', underWay: true }));
    expect(html).toContain('aria-label="Committing…: Cache"');
    expect(html).toContain('aria-disabled="true"');
  });

  test('says what is under way, disabled', async () => {
    const early: EarlyState = {
      [jobSubject(ref)]: { effect: { type: 'works', text: 'Committing…' } },
    };
    const html = await render(job(offer), { early });
    expect(html).toContain('aria-label="Committing…: Cache"');
    expect(html).toContain('aria-disabled="true"');
  });

  test('lists what is missing, opening only an open agent', async () => {
    const missing = [
      { text: 'redis is still at work.', agent: 'redis' },
      { text: 'gone was closed.', agent: 'gone' },
    ];
    const state = { ...emptyJobDone(), missing: { [key]: { points: missing } } };
    const html = await render(job(offer), { state });
    expect(html).toContain('redis is still at work.');
    expect(html).toContain('gone was closed.');
    expect(html).toContain('job-missing-redis');
    expect(html).not.toContain('job-missing-gone');
  });

  test('drops a list made before the job moved on', async () => {
    const points = [{ text: 'redis is still at work.' }];
    const state = { ...emptyJobDone(), missing: { [key]: { points, stamp: 'before' } } };
    const at = (stamp: string) => render(job({ ...offer, stamp }), { state });
    expect(await at('before')).toContain('still at work');
    expect(await at('after')).not.toContain('still at work');
  });
});

test('the desk keeps a list with the stamp the server refused under', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, undefined, { liveJob: true });
  const desk = createDesk({
    id: 'web',
    connect: () => Promise.resolve(client),
    startServer: () => Promise.resolve(),
    notify: () => {},
  });
  await desk.start();
  const [found] = desk.state.snapshot!.workspaces[0]!.sessions.flatMap((session) =>
    session.jobs
      .filter((one) => one.can?.done)
      .map((one) => ({ session: session.id, job: one.id })),
  );

  expect(await desk.jobDone.declare(found!, { busy: 'Marking as done…' })).toBe('refused');

  expect(desk.state.jobDone.missing[jobKey(found!)]!.stamp).toBe('mock');
  desk.stop();
});
