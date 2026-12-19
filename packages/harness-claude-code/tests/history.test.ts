import { expect, test } from 'vite-plus/test';
import { type HistoryRecord, historyEntry } from '../src/sdk/history.ts';

function user(content: unknown, extra: Partial<HistoryRecord> = {}): HistoryRecord {
  return { type: 'user', uuid: 'u1', message: { content }, ...extra };
}

const entry = (record: HistoryRecord) => historyEntry(record);

test('human text stays as written, with or without an origin', () => {
  expect(entry(user('add a test', { origin: { kind: 'human' } }))).toEqual({
    id: 'u1',
    role: 'user',
    text: 'add a test',
  });
  expect(entry(user([{ type: 'text', text: 'add a test' }]))).toMatchObject({
    text: 'add a test',
  });
});

test('system reminders, meta records and tool results are dropped', () => {
  expect(entry(user('<system-reminder>\nuse the tools\n</system-reminder>'))).toBeNull();
  expect(entry(user('anything', { is_meta: true }))).toBeNull();
  expect(entry(user('<local-command-stdout>Login successful</local-command-stdout>'))).toBeNull();
  expect(entry(user([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]))).toBeNull();
  expect(entry({ type: 'system', uuid: 's1' })).toBeNull();
});

test('a task notification becomes a one-line event', () => {
  const text =
    '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent "plugins-panel" finished</summary>\n<result>long report</result>\n</task-notification>';
  expect(entry(user(text, { origin: { kind: 'task-notification' } }))).toEqual({
    id: 'u1',
    role: 'user',
    text: 'Agent "plugins-panel" finished',
    kind: 'event',
  });
  expect(entry(user(text))).toMatchObject({ kind: 'event' });
  expect(entry(user(text, { is_meta: true }))).toMatchObject({ kind: 'event' });
});

test('an agent hand-back is an event named after its sender', () => {
  const text =
    'Another Claude session sent a message:\n<agent-message from="a5851bc88e191f901">\n[Subagent hand-back] report\n</agent-message>';
  expect(
    entry(
      user(text, {
        is_meta: true,
        origin: { kind: 'peer', from: 'a5851bc88e191f901', name: 'plugins-panel' },
      }),
    ),
  ).toMatchObject({ text: 'plugins-panel reported back', kind: 'event' });
  expect(entry(user(text, { is_meta: true }))).toMatchObject({
    text: 'a5851bc88e191f901 reported back',
    kind: 'event',
  });
});

test('a slash command is an event with its arguments', () => {
  const text =
    '<command-message>rucher:next</command-message>\n<command-name>/rucher:next</command-name>\n<command-args>translation-tab-error</command-args>';
  expect(entry(user(text, { origin: { kind: 'human' } }))).toMatchObject({
    text: '/rucher:next translation-tab-error',
    kind: 'event',
  });
  expect(
    entry(user('<command-name>/login</command-name>\n<command-args></command-args>')),
  ).toMatchObject({ text: '/login', kind: 'event' });
});

test('a human message keeps its text and loses the injected block around it', () => {
  const text =
    'ok go\n<system-reminder>\nplugin hint\n</system-reminder>\n<task-notification><summary>done</summary></task-notification>';
  expect(entry(user(text, { origin: { kind: 'human' } }))).toEqual({
    id: 'u1',
    role: 'user',
    text: 'ok go',
  });
});

test('an unknown injected origin still reads as an event, and a compact summary too', () => {
  expect(entry(user('something', { origin: { kind: 'channel' } }))).toMatchObject({
    text: 'Message from channel',
    kind: 'event',
  });
  expect(
    entry(user('This session is being continued', { is_meta: true, isCompactSummary: true })),
  ).toMatchObject({ text: 'Conversation compacted', kind: 'event' });
});

test('assistant text is kept and an empty turn is dropped', () => {
  expect(
    entry({
      type: 'assistant',
      uuid: 'a1',
      message: { content: [{ type: 'text', text: 'Done.' }] },
    }),
  ).toEqual({ id: 'a1', role: 'assistant', text: 'Done.' });
  expect(
    entry({ type: 'assistant', uuid: 'a2', message: { content: [{ type: 'tool_use' }] } }),
  ).toBeNull();
});

test('an interruption marker is an event, but the phrase inside human text is not', () => {
  for (const text of [
    '[Request interrupted by user]',
    '[Request interrupted by user for tool use]',
  ]) {
    expect(entry(user([{ type: 'text', text }]))).toMatchObject({
      text: 'Interrupted',
      kind: 'event',
    });
  }
  expect(entry(user('why "[Request interrupted by user]" shows up?'))).toEqual({
    id: 'u1',
    role: 'user',
    text: 'why "[Request interrupted by user]" shows up?',
  });
});
