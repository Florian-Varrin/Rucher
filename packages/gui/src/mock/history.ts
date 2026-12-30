import type { MethodParams, MethodResult, ToolCategory } from '@rucher/protocol';

type Page = MethodResult<'chat.history'>;
type Entry = Page['messages'][number];

const FIRST_AT = Date.parse('2026-12-01T08:00:00.000Z');
const STEP_MS = 45_000;
const COMPACT_EVERY = 12;

const WORK: { name: string; input: Record<string, string>; failed?: string }[] = [
  { name: 'Read', input: { file_path: 'src/cache.ts' } },
  { name: 'Grep', input: { pattern: 'createClient' } },
  { name: 'Bash', input: { command: 'pnpm test' }, failed: '2 tests failed' },
  { name: 'Edit', input: { file_path: 'src/cache.ts' } },
  { name: 'Bash', input: { command: 'pnpm test' } },
];

// A long conversation, oldest first: each round is a question, two stretches of thinking and calls
// around a short note, and a reply; a compaction closes every few rounds.
// The calls of the script, worded as the server does.
export function mockCall(name: string, input: Record<string, unknown>) {
  const file = typeof input.file_path === 'string' ? input.file_path : '';
  const base = file.split('/').at(-1);
  type Worded = [ToolCategory, verb: string, text: string, now: string, many: string];
  const acts: Record<string, Worded> = {
    Read: ['read', 'reads', `read ${base}`, `reading ${base}`, 'read {n} files'],
    Edit: ['edit', 'edits', `edited ${base}`, `editing ${base}`, 'edited {n} files'],
    Grep: ['search', 'searches', 'searched the code', 'searching the code', 'searched the code'],
    Bash: ['run', 'runs', 'ran a command', 'running a command', 'ran {n} commands'],
  };
  const unknown: Worded = [
    'other',
    `uses ${name}`,
    `used ${name}`,
    `using ${name}`,
    `used ${name}`,
  ];
  const [category, verb, text, now, many] = acts[name] ?? unknown;
  const args = file || input.pattern || input.command;
  return {
    name,
    line: typeof args === 'string' ? `${verb} \`${args}\`` : verb,
    category,
    ...(typeof args === 'string' ? { target: args } : {}),
    act: { text, now, many, ...(file ? { key: file } : {}) },
    ...(typeof args === 'string' ? { args } : {}),
  };
}

export function longConversation(rounds: number, name: string, tail: Entry[] = []): Entry[] {
  const entries: Entry[] = [];
  const add = (entry: Omit<Entry, 'id' | 'at' | 'context'>): void => {
    const id = `${name}-${String(entries.length + 1).padStart(4, '0')}`;
    entries.push({
      id,
      at: new Date(FIRST_AT + entries.length * STEP_MS).toISOString(),
      context: [],
      ...entry,
    });
  };
  for (let round = 1; round <= rounds; round++) {
    add({ role: 'user', text: `Question ${round}: how does the cache behave?` });
    add({
      role: 'assistant',
      text: '',
      reasoning: `Round ${round}: read the cache first.`,
      reasoningMs: 3000,
    });
    WORK.slice(0, 2).forEach((call, index) => {
      add({
        role: 'assistant',
        text: '',
        tools: [
          {
            id: `${name}-${round}-${index}`,
            ...mockCall(call.name, call.input),
            raw: call.input,
            status: 'done',
          },
        ],
      });
    });
    add({
      role: 'assistant',
      text: `Round ${round}: the lookup goes through src/cache.ts, now running the tests.`,
      reasoning: 'The search found the client.',
      reasoningMs: 2000,
    });
    WORK.slice(2).forEach((call, index) => {
      add({
        role: 'assistant',
        text: '',
        tools: [
          {
            id: `${name}-${round}-${index + 2}`,
            ...mockCall(call.name, call.input),
            raw: call.input,
            status: call.failed ? 'failed' : 'done',
            ...(call.failed ? { error: call.failed } : {}),
          },
        ],
      });
    });
    add({ role: 'assistant', text: `Round ${round}: done, the tests pass again.` });
    if (round % COMPACT_EVERY === 0) {
      add({ role: 'user', text: 'Compacted (auto): 367k → 41k tokens', kind: 'event' });
    }
  }
  return [...entries, ...tail];
}

type ActionLine = NonNullable<Page['actions']>[number];

// One action line of each kind before the last `keep` entries, the first standing for the calls
// made just before.
export function withActions(
  conversation: readonly Entry[],
  keep: number,
): {
  entries: Entry[];
  actions: ActionLine[];
} {
  const entries = conversation.slice(0, conversation.length - keep);
  const last = entries.findLast((entry) => entry.tools?.length);
  const since = Date.parse(entries.findLast((entry) => entry.at !== null)?.at ?? '') || FIRST_AT;
  const agents = (...names: string[]) => names.map((name) => ({ name, known: true }));
  const lines: Omit<ActionLine, 'id' | 'at'>[] = [
    {
      text: 'Session started',
      by: 'session' as const,
      agents: agents('redis-plan', 'api-schema'),
      calls: (last?.tools ?? []).map((tool) => tool.id),
    },
    {
      text: 'Orchestrator stopped',
      by: 'orchestrator' as const,
      agents: agents('redis-plan'),
      lead: 'conductor',
      calls: [],
    },
    {
      text: 'Rucher paused',
      by: 'rucher' as const,
      agents: agents('api-schema'),
      reason: 'board 83 °C',
      calls: [],
    },
    { text: 'You resumed', by: 'user' as const, agents: agents('api-schema'), calls: [] },
    { text: 'You promoted', by: 'user' as const, agents: agents('redis-plan'), calls: [] },
    {
      text: 'Session could not start',
      by: 'session' as const,
      agents: [{ name: 'cache-warmup', known: false }],
      reason: 'No kind warmup',
      failed: true,
      calls: [],
    },
  ];
  const actions = lines.map((line, index) => ({
    ...line,
    id: `act-${index}`,
    at: new Date(since + (index + 1) * 1000).toISOString(),
  }));
  return {
    actions,
    entries: [
      ...entries,
      ...actions.map(({ id, at, text }): Entry => ({
        id,
        at,
        text,
        role: 'assistant',
        kind: 'job',
        context: [],
      })),
      ...conversation.slice(entries.length),
    ],
  };
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 1000;

// What the server answers: the newest chunk, the one before an entry, or everything after one.
export function pageHistory(
  entries: readonly Entry[],
  params: Pick<MethodParams<'chat.history'>, 'limit' | 'before' | 'after'>,
): Page {
  const limit = Math.min(params.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
  const total = entries.length;
  const cursor = params.before ?? params.after;
  const found = entries.findIndex((entry) => entry.id === cursor);
  if (cursor !== undefined && found < 0) {
    const start = Math.max(0, total - limit);
    return { messages: entries.slice(start), start, total, restarted: true };
  }
  if (params.after !== undefined) {
    const messages = entries.slice(found + 1, found + 1 + MAX_LIMIT);
    return { messages, start: found + 1, total };
  }
  const end = params.before === undefined ? total : found;
  const start = Math.max(0, end - limit);
  return { messages: entries.slice(start, end), start, total };
}
