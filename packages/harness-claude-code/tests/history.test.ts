import { expect, test } from 'vite-plus/test';
import {
  type HistoryRecord,
  historyEntry,
  transcriptRecord,
  withTranscriptEvents,
} from '../src/sdk/history.ts';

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
  expect(entry(user('anything', { isMeta: true }))).toBeNull();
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

const peerText =
  'Another Claude session sent a message:\n<agent-message from="a1">\nreport\n</agent-message>';

function peerRow(uuid: string, parentUuid: string): HistoryRecord {
  return transcriptRecord({
    type: 'user',
    uuid,
    parentUuid,
    isMeta: true,
    origin: { kind: 'peer', name: 'plugins-panel' },
    message: { content: peerText },
  })!;
}

const sdk: HistoryRecord[] = [
  { type: 'user', uuid: 'u1', message: { content: 'go' } },
  { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'ok' }] } },
];

test('a peer hand-back the SDK dropped is put back after the record its chain reaches', () => {
  const merged = withTranscriptEvents(sdk, [
    peerRow('p0', 'gone'),
    transcriptRecord({ type: 'user', uuid: 'u1', parentUuid: null, message: { content: 'go' } })!,
    transcriptRecord({ type: 'attachment', uuid: 'x1', parentUuid: 'u1' })!,
    peerRow('p1', 'x1'),
    transcriptRecord({
      type: 'assistant',
      uuid: 'a1',
      parentUuid: 'p1',
      message: sdk[1]!.message,
    })!,
  ]);
  expect(merged.map((record) => record.uuid)).toEqual(['u1', 'p1', 'a1']);
  expect(historyEntry(merged[1]!)).toMatchObject({
    text: 'plugins-panel reported back',
    kind: 'event',
  });
});

test('a dropped event whose chain reaches no kept record stays out', () => {
  const merged = withTranscriptEvents(sdk, [
    transcriptRecord({ type: 'system', uuid: 'c0', parentUuid: null })!,
    peerRow('p0', 'c0'),
    peerRow('p1', 'p0'),
  ]);
  expect(merged).toBe(sdk);
});

test('an image block of the human becomes an [image] line', () => {
  const image = {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: 'AA==' },
  };
  expect(entry(user([{ type: 'text', text: 'see this' }, image, image]))).toMatchObject({
    text: 'see this\n[image]\n[image]',
  });
  expect(entry(user([image]))).toMatchObject({ text: '[image]' });
});

test('a launch request is a one-line event, and only at the start of the human text', () => {
  const request = 'Launch request 3.\n\nFind where carts expire\nsecond line\n\nKind: research.';
  expect(entry(user(request))).toMatchObject({
    text: 'Launch request 3: Find where carts expire',
    kind: 'event',
  });
  expect(entry(user('see "Launch request 3." above'))).toEqual({
    id: 'u1',
    role: 'user',
    text: 'see "Launch request 3." above',
  });
});

test('a launch request after a rucher-context block, or with an image, is still an event', () => {
  const body = 'Launch request 5.\n\nPlan the cache\n\nKind: plan.';
  const context = '<rucher-context>\nexpiry launched\n</rucher-context>\n\n';
  expect(entry(user(context + body))).toMatchObject({
    text: 'Launch request 5: Plan the cache',
    kind: 'event',
  });
  expect(
    entry(
      user([
        { type: 'text', text: body },
        { type: 'image', source: {} },
      ]),
    ),
  ).toMatchObject({ text: 'Launch request 5: Plan the cache', kind: 'event' });
});
