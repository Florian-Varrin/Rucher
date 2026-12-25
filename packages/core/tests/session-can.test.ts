import { expect, test } from 'vite-plus/test';
import { sessionCan, sessionHolder } from '../src/index.ts';

const base = {
  mode: 'server',
  attachedTo: null,
  status: 'idle',
  activity: 'idle',
  age: 'recent',
} as const;
const server = { kind: 'server' } as const;
const holder = { kind: 'interactive', pid: 1, pidStart: 'x', at: 'now' } as const;

test('a server session no process holds can resume, and a message reopens it', () => {
  expect(sessionCan(base, { compact: true })).toEqual({
    resume: true,
    takeOver: false,
    close: false,
    archive: true,
    done: true,
    hide: false,
    message: true,
    compact: false,
    rename: true,
  });
});

test('the holder says where a session runs', () => {
  expect(sessionHolder({ attachedTo: server })).toBe('server');
  expect(sessionHolder({ attachedTo: holder })).toBe('terminal');
  expect(sessionHolder({ attachedTo: null })).toBe('none');
});

test('a session the server holds takes messages and closes; compact follows the harness', () => {
  const held = { ...base, attachedTo: server, status: 'running', activity: 'running' } as const;
  expect(sessionCan(held, { compact: true })).toMatchObject({
    resume: false,
    close: true,
    archive: false,
    message: true,
    compact: true,
    rename: true,
  });
  expect(sessionCan(held, { compact: false }).compact).toBe(false);
});

test('a detached terminal session can be taken over, a held one cannot', () => {
  const terminal = { ...base, mode: 'interactive' } as const;
  expect(sessionCan(terminal, { compact: true })).toMatchObject({
    takeOver: true,
    resume: false,
    message: false,
    rename: true,
  });
  const attached = sessionCan({ ...terminal, attachedTo: holder }, { compact: true });
  expect(attached).toMatchObject({ takeOver: false, rename: false });
});

test('an archived session can do nothing', () => {
  const archived = { ...base, age: 'archived' } as const;
  expect(Object.values(sessionCan(archived, { compact: true }))).not.toContain(true);
  expect(
    Object.values(sessionCan({ ...archived, mode: 'interactive' }, { compact: true })),
  ).not.toContain(true);
});

test('a detached session archives even with an agent waiting in it, a held one only when idle', () => {
  const detachedWaiting = { ...base, activity: 'waiting' } as const;
  expect(sessionCan(detachedWaiting, { compact: false }).archive).toBe(true);
  const heldWaiting = {
    ...base,
    attachedTo: server,
    status: 'running',
    activity: 'waiting',
  } as const;
  expect(sessionCan(heldWaiting, { compact: false }).archive).toBe(false);
  expect(sessionCan({ ...heldWaiting, activity: 'idle' }, { compact: false }).archive).toBe(true);
});
