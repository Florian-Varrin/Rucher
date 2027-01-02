import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';
import {
  ChatMessageSchema,
  JobLineSchema,
  JobStartParamsSchema,
  JobStartResultSchema,
  readSteps,
  EVENTS,
  isEventName,
  isMethodName,
  METHODS,
  PARITY,
  parseLine,
  RequestSchema,
} from '../src/index.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('final entries carry schemas, drafts name who fills them', () => {
  for (const [name, entry] of [...Object.entries(METHODS), ...Object.entries(EVENTS)]) {
    if (entry.status === 'final') {
      expect('params' in entry || 'payload' in entry, name).toBe(true);
    } else {
      expect(entry.filledBy.length, name).toBeGreaterThan(0);
    }
  }
  expect(
    Object.keys(METHODS).filter((name) => METHODS[name as keyof typeof METHODS].status === 'final'),
  ).toEqual([
    'initialize',
    'server.status',
    'server.stop',
    'machine.use',
    'state.snapshot',
    'state.subscribe',
    'workspace.list',
    'session.list',
    'session.choices',
    'session.create',
    'session.resume',
    'session.close',
    'session.detach',
    'session.archive',
    'session.rename',
    'session.done',
    'session.hide',
    'session.pin',
    'session.unpin',
    'job.rename',
    'job.show',
    'job.stop',
    'job.done',
    'job.step',
    'job.resume',
    'permission.cancel',
    'command.start',
    'launch.suggest',
    'launch.request',
    'launch.prepare',
    'launch.dismiss',
    'agent.create',
    'agent.list',
    'agent.context',
    'agent.report',
    'agent.promote',
    'agent.inject',
    'agent.modify',
    'agent.close',
    'agent.pause',
    'agent.resume',
    'agent.later',
    'agent.next',
    'queue.reorder',
    'chat.send',
    'chat.edit',
    'chat.force',
    'chat.moment',
    'chat.withdraw',
    'chat.interrupt',
    'chat.compact',
    'chat.history',
    'chat.commands',
    'questions.list',
    'questions.answer',
    'findings.list',
    'findings.decide',
    'discussion.open',
    'discussion.list',
    'discussion.settle',
    'permission.resolve',
    'pending.list',
    'pending.reply',
    'kinds.list',
    'kinds.show',
    'kinds.check',
    'kinds.save',
    'kinds.customize',
    'kinds.delete',
    'kinds.rename',
    'kinds.original',
    'kinds.undo',
    'presets.list',
    'presets.show',
    'presets.check',
    'presets.save',
    'presets.customize',
    'presets.delete',
    'presets.rename',
    'presets.original',
    'presets.undo',
    'config.show',
    'settings.list',
    'settings.set',
    'settings.reset',
    'settings.undo',
    'instructions.list',
    'instructions.show',
    'instructions.save',
    'instructions.rename',
    'instructions.delete',
    'harness.loginStatus',
    'harness.login',
    'harness.loginCancel',
    'keys.set',
    'keys.reveal',
    'ref.add',
    'ref.list',
    'ref.remove',
    'spec.list',
    'spec.read',
    'spec.attach',
    'spec.detach',
    'spec.undetach',
    'spec.move',
    'spec.summary',
    'spec.reattach',
    'spec.forget',
    'spec.restore',
    'find',
    'plan.show',
    'plan.save',
    'plan.stepChoices',
    'plan.setStep',
    'apply.enqueue',
    'apply.status',
    'apply.unapply',
    'apply.commit',
    'apply.resolve',
  ]);
});

test('every final method has a parity entry, and one without a tool says why', () => {
  const finals = Object.keys(METHODS).filter(
    (name) => METHODS[name as keyof typeof METHODS].status === 'final',
  );
  expect(Object.keys(PARITY).sort()).toEqual(finals.sort());
  for (const [name, entry] of Object.entries(PARITY)) {
    if (entry.tool === null) expect(entry.reason, name).toBeTruthy();
  }
});

test('every fixture exchange is valid against its method schemas', () => {
  const files = readdirSync(join(root, 'fixtures')).filter((file) => file.endsWith('.json'));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const fixture = JSON.parse(readFileSync(join(root, 'fixtures', file), 'utf8'));
    expect(isMethodName(fixture.method), file).toBe(true);
    const entry = METHODS[fixture.method as keyof typeof METHODS];
    if (entry.status !== 'final') continue;
    const request = RequestSchema.parse(fixture.request);
    expect(request.method).toBe(fixture.method);
    expect(entry.params.safeParse(request.params).success, file).toBe(true);
    expect(entry.result.safeParse(fixture.response.result).success, file).toBe(true);
  }
});

test('the job_start fixtures match their contract, with steps in the plan format', () => {
  const { params, opened, refused } = JSON.parse(
    readFileSync(join(root, 'fixtures', 'tools', 'job_start.json'), 'utf8'),
  );
  expect(JobStartParamsSchema.parse(params)).toEqual(params);
  expect(readSteps(params.steps).problems).toEqual([]);
  expect(JobStartResultSchema.parse(opened)).toEqual(opened);
  expect(JobStartResultSchema.parse(refused)).toEqual(refused);
});

test('the NDJSON fixture parses line by line, final results match their schema', () => {
  const lines = readFileSync(join(root, 'fixtures', 'handshake.ndjson'), 'utf8')
    .trim()
    .split('\n');
  const methods = new Map<string | number, string>();
  for (const line of lines) {
    const message = parseLine(line);
    if (message.kind === 'request') methods.set(message.message.id, message.message.method);
    if (message.kind !== 'response' || !('result' in message.message)) continue;
    const method = methods.get(message.message.id) as keyof typeof METHODS;
    const entry = METHODS[method];
    if (entry.status === 'final')
      expect(entry.result.safeParse(message.message.result).success).toBe(true);
  }
  expect(methods.size).toBe(3);
});

test('every final method has a fixture, and the event fixtures match their payloads', () => {
  const finals = Object.keys(METHODS).filter(
    (name) => METHODS[name as keyof typeof METHODS].status === 'final',
  );
  const fixtures = readdirSync(join(root, 'fixtures')).filter((file) => file.endsWith('.json'));
  for (const name of finals) expect(fixtures, name).toContain(`${name}.json`);
  const lines = readFileSync(join(root, 'fixtures', 'events.ndjson'), 'utf8')
    .trim()
    .split('\n');
  const seen = new Set<string>();
  for (const line of lines) {
    const message = parseLine(line);
    expect(message.kind).toBe('notification');
    if (message.kind !== 'notification') continue;
    const name = message.message.method;
    seen.add(name);
    expect(isEventName(name), name).toBe(true);
    const entry = EVENTS[name as keyof typeof EVENTS];
    expect(entry.status, name).toBe('final');
    if (entry.status === 'final') {
      expect(entry.payload.safeParse(message.message.params).success, name).toBe(true);
    }
  }
  const finalEvents = Object.keys(EVENTS).filter(
    (name) => EVENTS[name as keyof typeof EVENTS].status === 'final',
  );
  expect([...seen].sort()).toEqual(finalEvents.sort());
});

function imports(file: string): string[] {
  return [...readFileSync(file, 'utf8').matchAll(/from '([^']+)'/g)].map((match) => match[1] ?? '');
}

test('the root entry never reaches node built-ins', () => {
  const seen = new Set<string>();
  const queue = [join(root, 'src', 'index.ts')];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of imports(file)) {
      expect(specifier.startsWith('node:'), `${file} imports ${specifier}`).toBe(false);
      if (specifier.startsWith('.')) queue.push(resolve(dirname(file), specifier));
    }
  }
  expect(seen.has(join(root, 'src', 'node.ts'))).toBe(false);
});

test('no source still names the server by its old name', () => {
  const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' }).filter(
    (file) => file.endsWith('.ts'),
  );
  for (const file of files) {
    expect(readFileSync(join(root, 'src', file), 'utf8').toLowerCase(), file).not.toContain(
      'cadre',
    );
  }
});

test('a history entry may stand for a job line, told whole beside the page', () => {
  const at = '2026-12-06T10:00:01.000Z';
  const entry = { id: 'job-3', role: 'assistant', text: 'redis-plan is planning', at, context: [] };
  expect(ChatMessageSchema.safeParse({ ...entry, kind: 'job' }).success).toBe(true);
  const line = {
    id: 'job-3',
    job: 3,
    title: 'Redis',
    text: entry.text,
    at,
    events: [{ id: 'e1', agent: 'redis-plan', text: 'is planning', at, pending: true }],
  };
  expect(JobLineSchema.parse(line)).toEqual(line);
});

test('a history entry may be a reply line, which says what the session read', () => {
  const entry = { id: 'reply-1', role: 'assistant', text: '', at: null, context: [] };
  const reply = {
    id: 'reply-1',
    item: 'question:3:1',
    job: 3,
    at: '2026-12-06T10:00:06.000Z',
    to: { type: 'agent', name: 'redis-plan' },
    text: 'ioredis → redis-plan',
    sent: 'Use ioredis',
    state: 'sent',
  };
  expect(ChatMessageSchema.parse({ ...entry, kind: 'reply', reply }).reply).toEqual(reply);
  for (const received of [null, { at: reply.at, text: 'redis-plan finished' }]) {
    const line = { ...entry, kind: 'reply', reply, received };
    expect(ChatMessageSchema.parse(line)).toEqual(line);
  }
});
