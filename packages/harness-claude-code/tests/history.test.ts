import { expect, test } from 'vite-plus/test';
import {
  type HistoryMessage,
  type HistoryRecord,
  historyEntries,
  historyEntry,
  olderSegments,
  pageOf,
  transcriptRecord,
  withTranscriptEvents,
} from '../src/sdk/history.ts';

function user(content: unknown, extra: Partial<HistoryRecord> = {}): HistoryRecord {
  return { type: 'user', uuid: 'u1', message: { content }, ...extra };
}

const entry = (record: HistoryRecord) => historyEntry(record);
import { wireUuid } from '../src/sdk/wire-uuid.ts';

test('human text stays as written, with or without an origin', () => {
  expect(entry(user('add a test', { origin: { kind: 'human' } }))).toEqual({
    id: 'u1',
    role: 'user',
    text: 'add a test',
    context: [],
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
    context: [],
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

test('a compaction stays an event, with or without a focus', () => {
  const compact = (args: string) =>
    entry(
      user(
        `<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>${args}</command-args>`,
      ),
    );
  expect(compact('')).toMatchObject({ kind: 'event', text: '/compact' });
  expect(compact('the tests')).toMatchObject({ kind: 'event', text: '/compact the tests' });
});

test('a slash command reads as it was typed', () => {
  const command = (args: string, name = '/rucher:next') =>
    `<command-message>x</command-message>\n<command-name>${name}</command-name>\n<command-args>${args}</command-args>`;
  const read = (args: string, name?: string) =>
    entry(user(command(args, name), { origin: { kind: 'human' } }));
  for (const args of [
    'translation-tab-error',
    ' two  spaces\n\n  and a line\n\tmore [Image #3]',
    '\nbelow the name',
    'x'.repeat(400),
    'a </command-args> quoted',
  ]) {
    expect(read(args)).toMatchObject({ text: `/rucher:next ${args}`, context: [] });
    expect(read(args)).not.toHaveProperty('kind');
  }
  expect(read('', '/login')).toMatchObject({ text: '/login' });
  // What the harness ran on its own stays a line of its own.
  expect(entry(user(command('now'), { is_meta: true }))).toMatchObject({ kind: 'event' });
});

test('a human message keeps its text and loses the injected block around it', () => {
  const text =
    'ok go\n<system-reminder>\nplugin hint\n</system-reminder>\n<task-notification><summary>done</summary></task-notification>';
  expect(entry(user(text, { origin: { kind: 'human' } }))).toEqual({
    id: 'u1',
    role: 'user',
    text: 'ok go',
    context: [],
  });
});

test('an unknown injected origin still reads as an event, and a compact summary too', () => {
  expect(entry(user('something', { origin: { kind: 'channel' } }))).toMatchObject({
    text: 'Message from channel',
    kind: 'event',
  });
  expect(
    entry(user('This session is being continued', { is_meta: true, isCompactSummary: true })),
  ).toMatchObject({ text: 'Chat context summarized', kind: 'event' });
});

test('assistant text is kept and an empty turn is dropped', () => {
  expect(
    entry({
      type: 'assistant',
      uuid: 'a1',
      message: { content: [{ type: 'text', text: 'Done.' }] },
    }),
  ).toEqual({ id: 'a1', role: 'assistant', text: 'Done.', context: [] });
  expect(
    entry({ type: 'assistant', uuid: 'a2', message: { content: [{ type: 'tool_use' }] } }),
  ).toBeNull();
});

test('the filler Claude Code writes on a resume is dropped, not its errors nor the same words of a model', () => {
  const said = (text: string, model: string) =>
    entry({
      type: 'assistant',
      uuid: 'a1',
      message: { model, content: [{ type: 'text', text }] },
    });
  expect(said('No response requested.', '<synthetic>')).toBeNull();
  expect(said('API Error: 529', '<synthetic>')).toMatchObject({ text: 'API Error: 529' });
  expect(said('No response requested.', 'claude-haiku-5-5')).not.toBeNull();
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
    context: [],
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
    context: [],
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

function row(value: Record<string, unknown>): HistoryRecord {
  return transcriptRecord(value)!;
}

test('an assistant record keeps its thinking and tool calls, with the status from the results', () => {
  const records = [
    row({ type: 'user', uuid: 'u1', message: { content: 'go' } }),
    row({
      type: 'assistant',
      uuid: 'a1',
      message: { content: [{ type: 'thinking', thinking: 'Find the file first.' }] },
    }),
    row({
      type: 'assistant',
      uuid: 'a2',
      message: {
        content: [
          { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts', offset: 3 } },
          { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'x'.repeat(5000) } },
          { type: 'tool_use', id: 't3', name: 'Grep', input: { pattern: 'p' } },
        ],
      },
    }),
    row({
      type: 'user',
      uuid: 'u2',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
          {
            type: 'tool_result',
            tool_use_id: 't2',
            is_error: true,
            content: [{ type: 'text', text: 'e'.repeat(900) }],
          },
        ],
      },
    }),
  ];
  const entries = historyEntries(records);
  expect(entries).toHaveLength(3);
  expect(entries[1]).toEqual({
    id: 'a1',
    role: 'assistant',
    text: '',
    context: [],
    reasoning: 'Find the file first.',
  });
  const tools = entries[2]!.tools!;
  expect(tools[0]).toEqual({
    id: 't1',
    name: 'Read',
    line: 'reads `a.ts`',
    category: 'read',
    target: 'a.ts',
    act: {
      text: 'read a.ts',
      now: 'reading a.ts',
      many: 'read {n} files',
      key: 'a.ts',
    },
    args: 'a.ts',
    raw: { file_path: 'a.ts', offset: 3 },
    status: 'done',
    output: 'ok',
  });
  expect(tools[1]).toMatchObject({ status: 'failed', error: 'e'.repeat(900) });
  expect((tools[1]!.raw as { command: string }).command).toHaveLength(5000);
  expect(tools[1]!.act?.now).toBe('running a command');
  // Cut before its result: still started.
  expect(tools[2]).toMatchObject({ status: 'started', act: { now: 'searching the code' } });
});

test('thinking without text and without a recorded duration has no duration, an empty one is dropped', () => {
  expect(
    entry({
      type: 'assistant',
      uuid: 'a1',
      message: { content: [{ type: 'thinking', thinking: 'hm' }] },
    }),
  ).toEqual({ id: 'a1', role: 'assistant', text: '', context: [], reasoning: 'hm' });
  expect(
    entry({
      type: 'assistant',
      uuid: 'a2',
      message: { content: [{ type: 'thinking', thinking: '' }] },
    }),
  ).toBeNull();
});

function chain(): HistoryRecord[] {
  const text = (uuid: string, parentUuid: string | null, type: 'user' | 'assistant') =>
    row({ type, uuid, parentUuid, message: { content: uuid } });
  return [
    text('u1', null, 'user'),
    text('a1', 'u1', 'assistant'),
    row({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'b1',
      parentUuid: null,
      logicalParentUuid: 'a1',
    }),
    row({
      type: 'user',
      uuid: 's1',
      parentUuid: 'b1',
      isCompactSummary: true,
      message: { content: 'sum' },
    }),
    text('u2', 's1', 'user'),
    text('a2', 'u2', 'assistant'),
    row({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'b2',
      parentUuid: null,
      logicalParentUuid: 'a2',
    }),
    row({
      type: 'user',
      uuid: 's2',
      parentUuid: 'b2',
      isCompactSummary: true,
      message: { content: 'sum' },
    }),
    text('u3', 's2', 'user'),
  ];
}

test('the older part walks back across every compaction boundary, oldest first', () => {
  const older = olderSegments(chain());
  expect(older.map((record) => record.uuid)).toEqual(['u1', 'a1', 'b1', 's1', 'u2', 'a2']);
  expect(historyEntries(older).map((message) => message.text)).toEqual([
    'u1',
    'a1',
    'Chat context summarized',
    'u2',
    'a2',
  ]);
  expect(olderSegments(chain().slice(0, 2))).toEqual([]);
});

test('pages come from the end, before a cursor or after it, with the start and the total', () => {
  const entries: HistoryMessage[] = Array.from({ length: 10 }, (_, index) => ({
    id: `m${index}`,
    role: 'user',
    text: `${index}`,
    context: [],
  }));
  const ids = (page: { messages: HistoryMessage[] }) => page.messages.map((message) => message.id);
  const newest = pageOf(entries, { limit: 4 });
  expect(ids(newest)).toEqual(['m6', 'm7', 'm8', 'm9']);
  expect(newest).toMatchObject({ start: 6, total: 10 });
  const before = pageOf(entries, { limit: 4, before: 'm6' });
  expect(ids(before)).toEqual(['m2', 'm3', 'm4', 'm5']);
  expect(before.start).toBe(2);
  expect(ids(pageOf(entries, { limit: 4, before: 'm2' }))).toEqual(['m0', 'm1']);
  expect(ids(pageOf(entries, { limit: 1, afterMax: 3, after: 'm4' }))).toEqual(['m5', 'm6', 'm7']);
  expect(ids(pageOf(entries, { limit: 2, afterMax: 3, after: 'gone' }))).toEqual(['m8', 'm9']);
  const after = pageOf(entries, { limit: 4, after: 'm7' });
  expect(ids(after)).toEqual(['m8', 'm9']);
  expect(after.start).toBe(8);
  const lost = pageOf(entries, { limit: 4, before: 'gone' });
  expect(lost).toMatchObject({ restarted: true, start: 6, total: 10 });
});

test('the rucher-context block of a human message becomes its context lines', () => {
  const block = '<rucher-context>\nexpiry launched\ncache done\n</rucher-context>\n\nhi';
  expect(entry(user(block))).toEqual({
    id: 'u1',
    role: 'user',
    text: 'hi',
    context: ['expiry launched', 'cache done'],
  });
});

test('a tool the table does not know is named, and the others read in words', () => {
  const call = (name: string, input: unknown) =>
    historyEntry({
      type: 'assistant',
      uuid: 'a1',
      message: { content: [{ type: 'tool_use', id: 't1', name, input }] },
    })!.tools![0]!;
  expect(call('Bash', { command: 'pnpm test' })).toMatchObject({
    line: 'runs `pnpm test`',
    category: 'run',
  });
  expect(call('Grep', { pattern: 'cart' })).toMatchObject({ category: 'search' });
  expect(call('Write', { file_path: 'a.ts' })).toMatchObject({ category: 'edit' });
  expect(call('mcp__rucher__agent_list', { a: 1 })).toEqual({
    id: 't1',
    name: 'mcp__rucher__agent_list',
    line: 'uses mcp__rucher__agent_list',
    category: 'other',
    act: { text: 'listed the agents', now: 'listing the agents', many: 'listed the agents' },
    raw: { a: 1 },
    status: 'started',
  });
});

test('an entry keeps the time the transcript recorded', () => {
  const raw = {
    type: 'user',
    uuid: 'u2',
    timestamp: '2026-12-06T10:00:00.000Z',
    message: { content: 'hi' },
  };
  expect(entry(transcriptRecord(raw)!)).toMatchObject({ id: 'u2', at: '2026-12-06T10:00:00.000Z' });
  expect(entry(user('hi'))).not.toHaveProperty('at');
});

test('a message read during a turn is an entry at its place, under the uuid it was sent with', () => {
  const midTurn = (uuid: string, parentUuid: string, source: string, prompt: string, extra = {}) =>
    transcriptRecord({
      type: 'attachment',
      uuid,
      parentUuid,
      timestamp: '2026-12-22T10:00:00.000Z',
      attachment: {
        type: 'queued_command',
        commandMode: 'prompt',
        source_uuid: source,
        prompt,
        ...extra,
      },
    })!;
  const assistant = (uuid: string, parentUuid: string, text: string) =>
    transcriptRecord({
      type: 'assistant',
      uuid,
      parentUuid,
      message: { content: [{ type: 'text', text }] },
    })!;
  const go = transcriptRecord({
    type: 'user',
    uuid: 'u1',
    parentUuid: null,
    message: { content: 'go' },
  })!;
  const transcript = [
    go,
    midTurn('x1', 'u1', 'q1', 'also the docs'),
    midTurn('x2', 'x1', 'q2', 'note', { commandMode: 'task-notification' }),
    assistant('a1', 'x2', 'Both.'),
  ];
  const entries = (records: Parameters<typeof historyEntries>[0]) =>
    historyEntries(withTranscriptEvents(records, transcript)).map(({ id, text }) => [id, text]);
  const expected = [
    ['u1', 'go'],
    ['q1', 'also the docs'],
    ['a1', 'Both.'],
  ];
  expect(entries([go, transcript[3]!])).toEqual(expected);
  // As the SDK gives it: already there, under the uuid it was sent with.
  const given = { ...transcript[1]!, uuid: 'q1' };
  delete given.sourceUuid;
  expect(entries([go, given, transcript[3]!])).toEqual(expected);
});

test('a compaction reads under its boundary, with its trigger and counts when they are known', () => {
  const compactMetadata = [
    { trigger: 'manual', preTokens: 180_000, postTokens: 25_000 },
    { trigger: 'auto', preTokens: 367_400 },
    undefined,
  ];
  const records = compactMetadata.flatMap((metadata, index) => [
    row({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: `b${index}`,
      parentUuid: null,
      compactMetadata: metadata,
    }),
    row({
      type: 'user',
      uuid: `s${index}`,
      parentUuid: `b${index}`,
      isCompactSummary: true,
      timestamp: '2026-12-01T08:00:00.000Z',
      message: { content: 'sum' },
    }),
  ]);
  expect(historyEntries(records).map(({ id, text, kind, at }) => [id, text, kind, at])).toEqual(
    [
      ['b0', 'Compacted (manual): 180k → 25k tokens'],
      ['b1', 'Compacted (auto): 367k tokens'],
      ['s2', 'Chat context summarized'],
    ].map((entry) => [...entry, 'event', '2026-12-01T08:00:00.000Z']),
  );
});

test('the message that woke a session is an event that keeps what was read', () => {
  const wake =
    '<rucher-wake from="api">\napi passed the supervisor\'s reply on:\nDrop the cron.\n</rucher-wake>';
  const context = '<rucher-context>\nagent api launched\n</rucher-context>';
  expect(entry(user(`${context}\n\n${wake}`))).toMatchObject({
    text: 'Session woken up · api passed your message on',
    kind: 'event',
    context: ['agent api launched'],
    received: { text: wake },
  });
});

test('a message sent again under another uuid reads under its own', () => {
  const read = (uuid: string) =>
    historyEntry(
      transcriptRecord({ type: 'user', uuid, parentUuid: null, message: { content: 'go' } })!,
    )?.id;
  const id = '00000000-0000-4000-b000-000000000009';
  for (let attempt = 0; attempt <= 24; attempt++) {
    expect(read(wireUuid(id, attempt))).toBe(id);
  }
  expect(new Set(Array.from({ length: 25 }, (_, at) => wireUuid(id, at))).size).toBe(25);
  expect(read(wireUuid(id, 25))).not.toBe(id);
  const other = '00000000-0000-8000-8000-000000000009';
  expect(read(other)).toBe(other);
});
