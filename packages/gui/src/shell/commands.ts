import type { Slash } from './slash.ts';

// A chord names a key by its QWERTY code and matches the typed character (see matchKey). `mod` is Ctrl or Cmd; `shift: 'any'` accepts both.
export interface Chord {
  code: string;
  mod?: boolean;
  alt?: boolean;
  shift?: boolean | 'any';
}

export interface Command<Host> {
  id: string;
  label: string;
  keys?: Chord[];
  // The palette asks a second pick before running it.
  confirm?: string;
  // Not offered by the palette: it makes no sense from there.
  unlisted?: boolean;
  // Stays live while a dialog or the palette is open.
  modal?: boolean;
  // Offered by the composer's `/` too.
  slash?: Slash<Host>;
  when?: (host: Host) => boolean;
  run: (host: Host, event?: KeyboardEvent) => void;
}

export interface KeyContext {
  // Focus is in a field: a key without modifier is text there.
  typing: boolean;
  modal: boolean;
}

// Letters and the slash follow the character the layout gives, so AZERTY users get the letter they
// see; Alt may turn the character into something else (macOS Option), then the physical key counts.
function charOf(code: string): string | null {
  if (code.startsWith('Key')) return code.slice(3).toLowerCase();
  return code === 'Slash' ? '/' : null;
}

function keyMatches(chord: Chord, event: KeyboardEvent): boolean {
  const char = charOf(chord.code);
  if (char === null) return event.code === chord.code;
  const typed = event.key;
  if (typed && typed.length === 1 && typed.charCodeAt(0) < 128) return typed.toLowerCase() === char;
  return event.altKey && event.code === chord.code;
}

export function matchKey(chord: Chord, event: KeyboardEvent): boolean {
  if (!keyMatches(chord, event)) return false;
  if (Boolean(chord.mod) !== (event.ctrlKey || event.metaKey)) return false;
  if (Boolean(chord.alt) !== event.altKey) return false;
  if (chord.code === 'Slash' || chord.shift === 'any') return true;
  return Boolean(chord.shift) === event.shiftKey;
}

const SYMBOLS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Slash: '/',
};

export function formatChord(chord: Chord): string {
  const key = chord.code.startsWith('Key')
    ? chord.code.slice(3)
    : (SYMBOLS[chord.code] ?? chord.code);
  return [
    chord.mod ? 'Ctrl' : null,
    chord.alt ? 'Alt' : null,
    chord.shift === true ? 'Shift' : null,
    key,
  ]
    .filter(Boolean)
    .join('+');
}

export function keysOf(command: Pick<Command<unknown>, 'keys'>): string | undefined {
  return command.keys?.[0] ? formatChord(command.keys[0]) : undefined;
}

export function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element?.tagName) return false;
  return (
    element.isContentEditable ||
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.tagName === 'SELECT'
  );
}

const plain = (chord: Chord): boolean => !chord.mod && !chord.alt && chord.shift !== true;

// Runs the first command whose key matches and that is available. An event another handler already
// took is left alone, so one key never acts twice.
export function dispatch<Host>(
  commands: readonly Command<Host>[],
  event: KeyboardEvent,
  host: Host,
  context: KeyContext,
): Command<Host> | null {
  if (event.defaultPrevented || event.isComposing) return null;
  for (const command of commands) {
    const chord = command.keys?.find((candidate) => matchKey(candidate, event));
    if (!chord) continue;
    if (context.typing && plain(chord)) continue;
    if (context.modal && !command.modal) continue;
    if (command.when && !command.when(host)) continue;
    event.preventDefault();
    command.run(host, event);
    return command;
  }
  return null;
}

// The commands the palette lists: those available now, in registry order.
export function listed<Host>(commands: readonly Command<Host>[], host: Host): Command<Host>[] {
  return commands.filter((command) => !command.unlisted && (command.when?.(host) ?? true));
}

// The neighbour of `current` in a cycle; without a current one, the first (next) or last (previous).
export function step<T>(list: readonly T[], current: T | undefined, delta: 1 | -1): T | undefined {
  if (list.length === 0) return undefined;
  const at = current === undefined ? -1 : list.indexOf(current);
  if (at < 0) return delta === 1 ? list[0] : list.at(-1);
  return list[(at + delta + list.length) % list.length];
}

// What the commands need from the app: state they test and effects they run.
export interface CommandHost {
  readonly sessionsView: boolean;
  readonly canLaunch: boolean;
  readonly canMessage: boolean;
  // The message field holds the focus.
  readonly composing: boolean;
  readonly hasSession: boolean;
  readonly canOpenPending: boolean;
  // A waiting item is open and has more to read than it shows.
  readonly canOpenDetail: boolean;
  readonly canModify: boolean;
  readonly canStream: boolean;
  readonly running: boolean;
  readonly canCompact: boolean;
  readonly canDropAgent: boolean;
  readonly canResume: boolean;
  readonly canArchive: boolean;
  readonly canCreateSession: boolean;
  togglePalette(): void;
  cycleWorkspace(delta: 1 | -1): void;
  launch(): void;
  focusComposer(): void;
  sendMessage(): void;
  focusTree(): void;
  focusDesk(): void;
  toggleSessions(): void;
  toggleJobs(): void;
  readonly canCloseSession: boolean;
  closeSession(): void;
  selectMain(): void;
  moveAgent(delta: 1 | -1): void;
  moveSession(delta: 1 | -1): void;
  openPending(): void;
  openDetail(): void;
  // `[agent] [action]`; why it could not, or null.
  next(args: string): Promise<string | null>;
  // `<agent> <text>`; why it could not, or null.
  modify(args: string): Promise<string | null>;
  toggleStream(): void;
  toggleVim(): void;
  stop(): void;
  compact(focus?: string): void;
  dropAgent(): void;
  resume(): void;
  archive(): void;
  createSession(): void;
  show(view: 'sessions' | 'editors' | 'config'): void;
}

const alt = (code: string, shift: Chord['shift'] = false): Chord => ({ code, alt: true, shift });

export const COMMANDS: readonly Command<CommandHost>[] = [
  {
    id: 'palette',
    label: 'Command palette',
    keys: [{ code: 'KeyK', mod: true }],
    unlisted: true,
    modal: true,
    run: (host) => host.togglePalette(),
  },
  {
    id: 'workspaces',
    label: 'Next workspace',
    keys: [{ code: 'Tab', mod: true, shift: 'any' }],
    unlisted: true,
    when: (host) => host.sessionsView,
    run: (host, event) => host.cycleWorkspace(event?.shiftKey ? -1 : 1),
  },
  {
    id: 'launch',
    label: 'Launch an agent or workflow',
    keys: [alt('KeyL')],
    slash: {
      name: 'agent',
      args: '[kind] [name] [task]',
      explain: 'launch an agent',
      params: ['kind'],
      routed: true,
    },
    when: (host) => host.canLaunch,
    run: (host) => host.launch(),
  },
  {
    id: 'message',
    label: 'Focus the message field',
    keys: [alt('KeyI'), { code: 'KeyI' }, { code: 'Slash' }],
    when: (host) => host.canMessage,
    run: (host) => host.focusComposer(),
  },
  {
    id: 'send',
    label: 'Send into the running turn',
    keys: [
      { code: 'Enter', mod: true },
      { code: 'NumpadEnter', mod: true },
    ],
    unlisted: true,
    when: (host) => host.composing,
    // A held key would interrupt the turn: that takes a second press.
    run: (host, event) => {
      if (!event?.repeat) host.sendMessage();
    },
  },
  {
    id: 'tree',
    label: 'Focus the sessions',
    keys: [alt('KeyT')],
    when: (host) => host.sessionsView,
    run: (host) => host.focusTree(),
  },
  {
    id: 'desk',
    label: 'Focus the jobs panel',
    when: (host) => host.sessionsView,
    run: (host) => host.focusDesk(),
  },
  {
    id: 'toggle-sessions',
    label: 'Show or hide the sessions panel',
    keys: [alt('KeyS')],
    when: (host) => host.sessionsView,
    run: (host) => host.toggleSessions(),
  },
  {
    id: 'toggle-jobs',
    label: 'Show or hide the jobs panel',
    keys: [alt('KeyD')],
    when: (host) => host.sessionsView,
    run: (host) => host.toggleJobs(),
  },
  {
    id: 'main',
    label: "Go to the session's chat",
    keys: [alt('KeyM')],
    when: (host) => host.sessionsView && host.hasSession,
    run: (host) => host.selectMain(),
  },
  {
    id: 'agent-previous',
    label: 'Previous agent',
    keys: [alt('ArrowUp')],
    when: (host) => host.sessionsView && host.hasSession,
    run: (host) => host.moveAgent(-1),
  },
  {
    id: 'agent-next',
    label: 'Next agent',
    keys: [alt('ArrowDown')],
    when: (host) => host.sessionsView && host.hasSession,
    run: (host) => host.moveAgent(1),
  },
  {
    id: 'session-previous',
    label: 'Previous session',
    keys: [alt('ArrowUp', true)],
    when: (host) => host.sessionsView,
    run: (host) => host.moveSession(-1),
  },
  {
    id: 'session-next',
    label: 'Next session',
    keys: [alt('ArrowDown', true)],
    when: (host) => host.sessionsView,
    run: (host) => host.moveSession(1),
  },
  {
    id: 'pending',
    label: 'Open what waits on you, or the next one',
    keys: [alt('KeyN')],
    slash: {
      name: 'next',
      args: '[agent] [action]',
      explain: 'open what waits on you, or act on it',
      params: ['agent', 'action'],
      run: (host, args) => host.next(args),
    },
    when: (host) => host.canOpenPending,
    run: (host) => host.openPending(),
  },
  {
    id: 'detail',
    label: 'Read what the open item is about',
    keys: [{ code: 'KeyO', mod: true }],
    when: (host) => host.canOpenDetail,
    run: (host) => host.openDetail(),
  },
  {
    id: 'modify',
    label: 'Ask an agent for changes',
    // Its text is typed after it: the composer only.
    unlisted: true,
    slash: {
      name: 'modify',
      args: '<agent> <changes>',
      explain: 'send a waiting agent back to work',
      params: ['agent'],
      run: (host, args) => host.modify(args),
    },
    when: (host) => host.canModify,
    run: () => {},
  },
  {
    id: 'stream',
    label: 'Toggle the stream mode',
    slash: { name: 'stream', explain: 'switch between messages and the full stream' },
    when: (host) => host.canStream,
    run: (host) => host.toggleStream(),
  },
  {
    id: 'vim',
    label: 'Toggle vim',
    keys: [alt('KeyV')],
    slash: { name: 'vim', explain: 'turn vim keys on or off' },
    run: (host) => host.toggleVim(),
  },
  {
    id: 'stop',
    label: 'Stop',
    keys: [alt('KeyX')],
    slash: { name: 'stop', explain: 'stop what runs in this chat' },
    when: (host) => host.running,
    run: (host) => host.stop(),
  },
  {
    id: 'compact',
    label: 'Compact',
    slash: {
      name: 'compact',
      args: '[focus]',
      explain: 'summarize the conversation, keeping the focus',
      run: (host, args) => {
        host.compact(args || undefined);
        return null;
      },
    },
    when: (host) => host.canCompact,
    run: (host) => host.compact(),
  },
  {
    id: 'new-session',
    label: 'New session',
    when: (host) => host.canCreateSession,
    run: (host) => host.createSession(),
  },
  {
    id: 'resume',
    label: 'Resume',
    when: (host) => host.canResume,
    run: (host) => host.resume(),
  },
  {
    id: 'close-session',
    label: 'Close session',
    confirm: 'Confirm: close and stop its agents',
    when: (host) => host.canCloseSession,
    run: (host) => host.closeSession(),
  },
  {
    id: 'drop-agent',
    label: 'Drop agent',
    confirm: 'Confirm: drop this agent',
    when: (host) => host.canDropAgent,
    run: (host) => host.dropAgent(),
  },
  {
    id: 'archive',
    label: 'Archive',
    confirm: 'Confirm: archive and clean its worktrees',
    when: (host) => host.canArchive,
    run: (host) => host.archive(),
  },
  { id: 'sessions', label: 'Sessions', run: (host) => host.show('sessions') },
  { id: 'editors', label: 'Types & workflows', run: (host) => host.show('editors') },
  { id: 'config', label: 'Config', run: (host) => host.show('config') },
];
