import type { InjectionKey } from 'vue';
import type { PendingPermission, ReplyLine, ToolAct, ToolCategory } from '@rucher/protocol';

export type ToolStatus = 'started' | 'done' | 'failed';

// A call as the server words it: the client knows no tool, only its line and its kind.
export interface ToolCall {
  id: string;
  name: string;
  line: string;
  category: ToolCategory;
  target?: string;
  act?: ToolAct;
  args?: string;
  raw: unknown;
  status: ToolStatus;
  output?: unknown;
  // Came by the live stream: it runs until its turn ends.
  live?: boolean;
  // Its turn ended with no result.
  cut?: boolean;
  // When this client saw it start.
  since?: number;
}

// Whether a row below the thread's lines says which calls run.
export const SAID_BELOW: InjectionKey<() => boolean> = Symbol('said-below');

const MAX_LINE = 80;

function shorten(text: string): string {
  const line = text.split('\n')[0]!.trim();
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

// The server wraps what a call acts on in backticks: "reads `src/a.ts`".
export function lineParts(line: string): { text: string; code: boolean }[] {
  return line
    .split(/`([^`]*)`/)
    .map((text, index) => ({ text, code: index % 2 === 1 }))
    .filter((part) => part.text !== '');
}

// Control, format, separator and ignorable characters, lone surrogates, the blank braille cell and any
// space but the plain one; the line break, the tab and an emoji's joiner and variation selector aside.
const HIDDEN =
  /(?![\n\t ]|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\uFE0F)[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

// What draws nothing, passes for a space or reorders what is drawn shows as its escape: a command reads as it runs.
export function visible(text: string): string {
  return text.replace(HIDDEN, (char) => {
    const hex = char.codePointAt(0)!.toString(16);
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`;
  });
}

// The line as plain text, for a status row.
export function plainLine(line: string): string {
  return visible(line.replaceAll('`', ''));
}

// The call whole, as the harness gave it.
export function rawText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
  return text === '{}' ? null : text;
}

function textBlock(block: unknown): string | null {
  const text = (block as Record<string, unknown> | null)?.text;
  return typeof text === 'string' && text !== '' ? text : null;
}

// A failed call's whole output.
export function failureDetail(output: unknown): string | null {
  const text =
    typeof output === 'string'
      ? output
      : Array.isArray(output)
        ? output
            .map((block) => (typeof block === 'string' ? block : textBlock(block)))
            .filter((part): part is string => part !== null)
            .join('\n')
        : null;
  return text?.trim() || null;
}

// Its first line: "2 tests failed".
export function failureText(output: unknown): string | null {
  const line = failureDetail(output)?.split('\n')[0];
  return line ? shorten(line) : null;
}

export type ToolState = 'done' | 'failed' | 'waiting' | 'running' | 'cut';

// The permission or the question a call is held on.
export type Ask = Pick<PendingPermission, 'line' | 'question'>;

export function toolState(tool: ToolCall, waiting: boolean, cut: boolean): ToolState {
  if (tool.status !== 'started') return tool.status;
  if (waiting) return 'waiting';
  return cut || tool.cut ? 'cut' : 'running';
}

type Call = { tool: ToolCall; state: ToolState; ask?: Ask | undefined };

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

// What the calls done did: those of one `many` joined, those of one `key` counting once.
function didSegments(tools: ToolCall[]): string[] {
  const groups = new Map<string, { act: ToolAct; keys: Set<string> }>();
  for (const tool of tools) {
    const act = tool.act ?? { text: plainLine(tool.line) };
    const group = act.many ?? act.text;
    const known = groups.get(group) ?? { act, keys: new Set<string>() };
    known.keys.add(act.key ?? tool.id);
    groups.set(group, known);
  }
  return [...groups.values()].map(({ act, keys }) =>
    visible(keys.size > 1 && act.many ? act.many.replace('{n}', String(keys.size)) : act.text),
  );
}

const STATUSES = ['waiting', 'failed', 'running', 'cut'] as const;

const counted = (count: number): string => (count === 1 ? '1 call' : `${count} calls`);

export function askText({ line, question }: Ask): string {
  const asked = question?.questions[0]?.text;
  return asked
    ? `waiting for your answer: ${visible(asked)}`
    : `waiting for your permission: ${plainLine(line)}`;
}

function statusText(state: (typeof STATUSES)[number], calls: Call[]): string {
  const tools = calls.map((call) => call.tool);
  const [tool] = tools;
  const one = tools.length === 1;
  const now = visible(tool!.act?.now ?? plainLine(tool!.line));
  const many = `${tools.length} calls`;
  switch (state) {
    case 'waiting': {
      const asked = calls.flatMap((call) => (call.ask ? [askText(call.ask)] : []));
      if (asked.length === tools.length) {
        const mark = calls.every((call) => call.ask?.question) ? '❓' : '🔐';
        return `${mark} ${asked.join(' · ')}`;
      }
      return one
        ? `🔐 waiting for your permission: ${now}`
        : `🔐 ${many} waiting for your permission`;
    }
    case 'failed': {
      if (!one) return `✗ ${many} failed`;
      const failure = failureText(tool!.output);
      return `✗ failed: ${now}${failure ? ` · ${failure}` : ''}`;
    }
    case 'running':
      return one ? `${now}…` : `${many} running…`;
    case 'cut':
      return one ? `not finished: ${now}` : `${many} not finished`;
  }
}

// A stretch of calls in a sentence: what was done, its first part apart, then every call not done.
export function toolSummary(
  calls: Call[],
  saidBelow = false,
): {
  first: string;
  rest: string;
  statuses: { state: ToolState; text: string }[];
} {
  const of = (state: ToolState) => calls.filter((call) => call.state === state);
  const [first = '', ...others] = didSegments(of('done').map((call) => call.tool));
  const statuses = STATUSES.flatMap((state) => {
    if (state === 'running' && saidBelow) return [];
    const held = of(state);
    return held.length > 0 ? [{ state, text: statusText(state, held) }] : [];
  });
  if (!first && statuses[0]) {
    statuses[0].text = statuses[0].text.replace(/[a-z]/, (letter) => letter.toUpperCase());
  }
  // A group with nothing to say yet can still be opened.
  if (!first && statuses.length === 0) return { first: counted(calls.length), rest: '', statuses };
  return { first: capital(first), rest: others.map((each) => `, ${each}`).join(''), statuses };
}

const RUCHER_TOOL = /^mcp__(?:rucher|plugin_rucher_[^_]+)__/;
const MCP_SERVER = /^mcp__(.+?)__.+$/;

// A Rucher tool by its own name, any other MCP tool by its server: its argument names the tool.
export function toolLabel(name: string): string {
  const own = name.replace(RUCHER_TOOL, '');
  const server = MCP_SERVER.exec(own)?.[1];
  return server?.replace(/^(?:claude_ai_|plugin_[^_]+_)/, '').replaceAll('_', ' ') ?? own;
}

const PATH_PARTS = 3;

// A file's path keeps its end.
export function shortArgs({ args, category }: ToolCall): string | null {
  if (!args) return null;
  const file = (category === 'read' || category === 'edit') && /^[/…]/.test(args);
  const parts = args.split('/');
  return visible(
    file && parts.length > PATH_PARTS + 1 ? `…/${parts.slice(-PATH_PARTS).join('/')}` : args,
  );
}

// "Allow → session" reads as a scope: the session as a recipient is said in words.
export function replyParts({ text, to }: Pick<ReplyLine, 'text' | 'to'>): {
  answer: string;
  rest: string;
} {
  const at = text.indexOf(' → ');
  if (at < 0) return { answer: text, rest: '' };
  const answer = text.slice(0, at);
  const after = text.slice(at + 3);
  if (to.type !== 'session') return { answer, rest: ` → ${after}` };
  const acting = after.startsWith('session is ');
  return { answer, rest: acting ? ` · the ${after}` : ` · sent to the ${after}` };
}
