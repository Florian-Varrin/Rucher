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

export type Direction = 'up' | 'down' | 'left' | 'right';

const DIRECTIONS: Record<string, Direction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  k: 'up',
  j: 'down',
  h: 'left',
  l: 'right',
};

// Where a key moves in a list: the arrows, or hjkl by the character typed. Never for text fields.
export function direction(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing'>,
): Direction | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return null;
  if (event.key.length > 1) return DIRECTIONS[event.key] ?? null;
  return event.shiftKey ? null : (DIRECTIONS[event.key.toLowerCase()] ?? null);
}

export const stepOf = (way: Direction): -1 | 1 => (way === 'up' || way === 'left' ? -1 : 1);

const plain = (chord: Chord): boolean => !chord.mod && !chord.alt && chord.shift !== true;

// Ctrl+S, O and R would save, open and reload the page wherever no field takes them. It must run
// after the fields: CodeMirror skips a key already prevented.
export function keepPage(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
  if (['s', 'o', 'r'].includes(event.key.toLowerCase())) event.preventDefault();
}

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
  readonly canLaunch: boolean;
  readonly canMessage: boolean;
  // The message field holds the focus.
  readonly composing: boolean;
  readonly canOpenPending: boolean;
  // An open item or an unsaved plan edit has more to read.
  readonly canOpenDetail: boolean;
  readonly modalOpen: boolean;
  readonly canSelectLine: boolean;
  readonly canModify: boolean;
  readonly canStream: boolean;
  readonly running: boolean;
  readonly canCompact: boolean;
  readonly canResume: boolean;
  readonly canArchive: boolean;
  readonly canCreateSession: boolean;
  readonly canReference: boolean;
  // Without a path, opens the list; why the path was not attached, or null.
  references(path: string): Promise<string | null>;
  readonly canPickImages: boolean;
  pickImages(): void;
  readonly canTakeOver: boolean;
  takeOver(): void;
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
  moveSession(delta: 1 | -1): void;
  openPending(): void;
  openDetail(): void;
  selectLine(delta: 1 | -1): void;
  // `[agent] [action]`; why it could not, or null.
  next(args: string): Promise<string | null>;
  // `<agent> <text>`; why it could not, or null.
  modify(args: string): Promise<string | null>;
  toggleStream(): void;
  toggleVim(): void;
  stop(): void;
  compact(focus?: string): void;
  resume(): void;
  archive(): void;
  createSession(): void;
}

const alt = (code: string, shift: Chord['shift'] = false): Chord => ({ code, alt: true, shift });

export const COMMANDS: readonly Command<CommandHost>[] = [
  {
    id: 'palette',
    label: 'Command palette',
    keys: [{ code: 'KeyK', mod: true }],
    unlisted: true,
    modal: true,
    // Under the open modal the palette could take no key.
    when: (host) => !host.modalOpen,
    run: (host) => host.togglePalette(),
  },
  {
    id: 'workspaces',
    label: 'Next workspace',
    keys: [{ code: 'Tab', mod: true, shift: 'any' }],
    unlisted: true,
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
    run: (host) => host.focusTree(),
  },
  {
    id: 'desk',
    label: 'Focus the jobs panel',
    run: (host) => host.focusDesk(),
  },
  {
    id: 'toggle-sessions',
    label: 'Show or hide the sessions panel',
    keys: [alt('KeyS')],
    run: (host) => host.toggleSessions(),
  },
  {
    id: 'toggle-jobs',
    label: 'Show or hide the jobs panel',
    keys: [alt('KeyD')],
    run: (host) => host.toggleJobs(),
  },
  {
    id: 'session-previous',
    label: 'Previous session',
    keys: [alt('ArrowUp', true)],
    run: (host) => host.moveSession(-1),
  },
  {
    id: 'session-next',
    label: 'Next session',
    keys: [alt('ArrowDown', true)],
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
    id: 'line-previous',
    label: 'Select the previous folded line',
    keys: [alt('ArrowUp')],
    unlisted: true,
    modal: true,
    when: (host) => host.canSelectLine,
    run: (host) => host.selectLine(-1),
  },
  {
    id: 'line-next',
    label: 'Select the next folded line',
    keys: [alt('ArrowDown')],
    unlisted: true,
    modal: true,
    when: (host) => host.canSelectLine,
    run: (host) => host.selectLine(1),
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
    id: 'references',
    label: 'References',
    slash: {
      name: 'ref',
      args: '[path]',
      explain: 'attach a document, or list them',
      run: (host, args) => host.references(args),
    },
    when: (host) => host.canReference,
    run: (host) => void host.references(''),
  },
  {
    id: 'image',
    label: 'Attach images from disk',
    slash: { name: 'image', explain: 'attach images from disk' },
    when: (host) => host.canPickImages,
    run: (host) => host.pickImages(),
  },
  {
    id: 'take-over',
    label: 'Attach to the server',
    confirm: 'Confirm: attach to the server, for good',
    when: (host) => host.canTakeOver,
    run: (host) => host.takeOver(),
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
    id: 'archive',
    label: 'Archive',
    confirm: 'Confirm: archive and clean its worktrees',
    when: (host) => host.canArchive,
    run: (host) => host.archive(),
  },
];
