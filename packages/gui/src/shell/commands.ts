import type { Param, Value } from './actions.ts';

// A chord names a key by its QWERTY code and matches the typed character (see matchKey). `mod` is Ctrl or Cmd; `shift: 'any'` accepts both.
export interface Chord {
  code: string;
  mod?: boolean;
  alt?: boolean;
  shift?: boolean | 'any';
  // Two presses in a row.
  twice?: boolean;
}

// An entry with a namespace is an action, named `namespace:name` in the palette and after `/`; the
// others are places and keys.
export interface Command<Host> {
  id: string;
  label?: string;
  namespace?: string;
  name?: string;
  explain?: string;
  params?: readonly Param<Host>[];
  // Harness commands that do the same: typing one runs this instead.
  replaces?: readonly string[];
  // Former names: they run nothing and say the new one.
  was?: readonly string[];
  // Why it is not possible now.
  why?: string;
  keys?: Chord[];
  // A second pick confirms it.
  confirm?: string;
  // Not offered by the palette: it makes no sense from there.
  unlisted?: boolean;
  // Stays live while a dialog or the palette is open.
  modal?: boolean;
  // Left to any field that holds the focus, modifier or not.
  outsideFields?: boolean;
  when?: (host: Host) => boolean;
  // Why it could not, or nothing. `args` is the text after the name.
  run: (host: Host, args: string, event?: KeyboardEvent) => Ran;
  // What it asks for now, when that depends on the harness in view.
  paramsFor?: (host: Host) => Command<Host>['params'];
}

export type Ran = void | string | null | Promise<string | null | void>;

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
  Comma: ',',
};

export function formatChord(chord: Chord): string {
  const key = chord.code.startsWith('Key')
    ? chord.code.slice(3)
    : (SYMBOLS[chord.code] ?? chord.code);
  const pressed = [
    chord.mod ? 'Ctrl' : null,
    chord.alt ? 'Alt' : null,
    chord.shift === true ? 'Shift' : null,
    key,
  ]
    .filter(Boolean)
    .join('+');
  return chord.twice ? `${pressed} ${pressed}` : pressed;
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
    element.getAttribute?.('role') === 'combobox'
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

// Shift alone still types text.
const plain = (chord: Chord): boolean => !chord.mod && !chord.alt;

const TWICE_MS = 500;
// The first press of a two-press chord, until another key.
let first: { chord: Chord; at: number } | null = null;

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
  const before = first;
  first = null;
  if (event.defaultPrevented || event.isComposing) return null;
  for (const command of commands) {
    const chord = command.keys?.find((candidate) => matchKey(candidate, event));
    if (!chord) continue;
    if (context.typing && plain(chord)) continue;
    if (command.outsideFields && isTyping(event.target)) continue;
    if (context.modal && !command.modal) continue;
    if (command.when && !command.when(host)) continue;
    event.preventDefault();
    if (chord.twice) {
      // A held key is one press.
      if (event.repeat) return command;
      const at = Date.now();
      if (before?.chord !== chord || at - before.at > TWICE_MS) {
        first = { chord, at };
        return command;
      }
    }
    void command.run(host, '', event);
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

// Where the Specs panel is shown from: on its path field, or on the first button of a kind.
export type SpecsAt = { to: 'attach'; path: string } | { to: 'detach' | 'move' };

// What the commands need from the app: state they test and effects they run.
export interface CommandHost {
  readonly canLaunch: boolean;
  readonly canShowSpecs: boolean;
  showSpecs(at?: SpecsAt): void;
  readonly canMessage: boolean;
  // The message field holds the focus.
  readonly composing: boolean;
  readonly canOpenPending: boolean;
  // An open item or an unsaved plan edit has more to read.
  readonly canOpenDetail: boolean;
  readonly modalOpen: boolean;
  readonly canSelectLine: boolean;
  readonly hasThread: boolean;
  jumpInThread(to: 'start' | 'end'): void;
  readonly canModify: boolean;
  readonly canStream: boolean;
  readonly running: boolean;
  readonly canCompact: boolean;
  readonly compactTakesFocus: boolean;
  readonly canResume: boolean;
  readonly canArchive: boolean;
  readonly canDone: boolean;
  readonly canHide: boolean;
  readonly canPin: boolean;
  readonly canUnpin: boolean;
  readonly canCreateSession: boolean;
  // The sessions panel is on screen, or can be shown.
  readonly canSearch: boolean;
  readonly canRenameSession: boolean;
  readonly canReference: boolean;
  // Without a path, opens the list; why the path was not attached, or null.
  references(path: string): Promise<string | null>;
  documents(): Promise<Value[]>;
  removeReference(id: string): Promise<string | null>;
  readonly canPickImages: boolean;
  pickImages(): void;
  readonly canTakeOver: boolean;
  takeOver(): void;
  togglePalette(): void;
  readonly canShowRoom: boolean;
  readonly roomOpen: boolean;
  toggleRoom(): void;
  toggleSettings(): void;
  cycleWorkspace(delta: 1 | -1): void;
  // `[type] [instruction]`.
  launch(args: string): Ran;
  launchTypes(): Value[];
  focusComposer(): void;
  sendMessage(): void;
  focusTree(): void;
  focusSearch(): void;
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
  waitingAgents(): Value[];
  nextOptions(agent: string): Promise<Value[]>;
  // Both take `all`.
  pausableAgents(): Value[];
  pauseAgent(agent: string): Ran;
  pausedAgents(): Value[];
  resumeAgent(agent: string): Ran;
  compactableAgents(): Value[];
  agentTakesFocus(name: string): boolean;
  // `<agent> [focus]`.
  compactAgent(args: string): Ran;
  requestedLaunches(): Value[];
  dismissLaunch(id: string): Ran;
  renamableJobs(): Value[];
  // `<job> <name>`.
  renameJob(args: string): Ran;
  pausableJobs(): Value[];
  pauseJob(job: string): Ran;
  pausedJobs(): Value[];
  resumeJob(job: string): Ran;
  doableJobs(): Value[];
  declareJobDone(job: string): Ran;
  toggleStream(): void;
  toggleVim(): void;
  toggleTimes(): void;
  stop(): void;
  compact(focus?: string): void;
  resume(): void;
  archive(): void;
  done(): void;
  hide(): void;
  pin(): void;
  unpin(): void;
  // Without a name, opens the field to write it.
  createSession(name: string): Ran;
  createTempSession(name: string): Ran;
  renameSession(name: string): Ran;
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
    id: 'settings',
    label: 'Settings',
    keys: [{ code: 'Comma', mod: true }],
    modal: true,
    run: (host) => host.toggleSettings(),
  },
  {
    id: 'workspaces',
    label: 'Next workspace',
    keys: [{ code: 'Tab', mod: true, shift: 'any' }],
    unlisted: true,
    run: (host, _args, event) => host.cycleWorkspace(event?.shiftKey ? -1 : 1),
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
    run: (host, _args, event) => {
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
    id: 'search',
    label: 'Search sessions',
    keys: [{ code: 'KeyF', mod: true }],
    // vim pages down on Ctrl+F.
    outsideFields: true,
    when: (host) => host.canSearch,
    run: (host) => host.focusSearch(),
  },
  {
    id: 'desk',
    label: 'Focus the jobs panel',
    run: (host) => host.focusDesk(),
  },
  {
    id: 'thread-start',
    label: 'Go to the start of the conversation',
    keys: [{ code: 'KeyG', twice: true }],
    modal: true,
    when: (host) => host.hasThread,
    run: (host) => host.jumpInThread('start'),
  },
  {
    id: 'thread-end',
    label: 'Go to the end of the conversation',
    keys: [{ code: 'KeyG', shift: true }],
    modal: true,
    when: (host) => host.hasThread,
    run: (host) => host.jumpInThread('end'),
  },
  {
    id: 'detail',
    label: 'Read what the open item is about',
    keys: [{ code: 'KeyO', mod: true }],
    when: (host) => host.canOpenDetail,
    run: (host) => host.openDetail(),
  },
  {
    id: 'session-previous',
    label: 'Previous session',
    keys: [alt('ArrowUp', true)],
    unlisted: true,
    run: (host) => host.moveSession(-1),
  },
  {
    id: 'session-next',
    label: 'Next session',
    keys: [alt('ArrowDown', true)],
    unlisted: true,
    run: (host) => host.moveSession(1),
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
    id: 'gui-vim',
    namespace: 'gui',
    name: 'vim',
    explain: 'turn vim keys on or off',
    keys: [alt('KeyV')],
    replaces: ['vim'],
    run: (host) => host.toggleVim(),
  },
  {
    id: 'gui-stream',
    namespace: 'gui',
    name: 'stream',
    explain: 'switch between messages and the full stream',
    was: ['stream'],
    when: (host) => host.canStream,
    run: (host) => host.toggleStream(),
  },
  {
    id: 'gui-sessions',
    namespace: 'gui',
    name: 'sessions',
    explain: 'show or hide the sessions panel',
    keys: [alt('KeyS')],
    run: (host) => host.toggleSessions(),
  },
  {
    id: 'gui-jobs',
    namespace: 'gui',
    name: 'jobs',
    explain: 'show or hide the jobs panel',
    keys: [alt('KeyD')],
    run: (host) => host.toggleJobs(),
  },
  {
    id: 'gui-times',
    namespace: 'gui',
    name: 'times',
    explain: 'show or hide the time of every item',
    keys: [alt('KeyH')],
    modal: true,
    run: (host) => host.toggleTimes(),
  },
  {
    id: 'gui-room',
    namespace: 'gui',
    name: 'room',
    explain: 'Room on this machine',
    keys: [alt('KeyM')],
    // The key closes what it opened.
    modal: true,
    when: (host) => host.canShowRoom && (host.roomOpen || !host.modalOpen),
    run: (host) => host.toggleRoom(),
  },
  {
    id: 'session-new',
    namespace: 'session',
    name: 'new',
    explain: 'create a session',
    params: [{ name: 'name' }],
    when: (host) => host.canCreateSession,
    run: (host, args) => host.createSession(args),
  },
  {
    id: 'session-tmp',
    namespace: 'session',
    name: 'tmp',
    explain: 'create a temporary session',
    params: [{ name: 'name' }],
    when: (host) => host.canCreateSession,
    run: (host, args) => host.createTempSession(args),
  },
  {
    id: 'session-rename',
    namespace: 'session',
    name: 'rename',
    explain: 'give the session another name',
    params: [{ name: 'name', required: true }],
    replaces: ['rename'],
    when: (host) => host.canRenameSession,
    run: (host, args) => host.renameSession(args),
  },
  {
    id: 'session-stop',
    namespace: 'session',
    name: 'stop',
    explain: 'interrupt the current turn',
    keys: [alt('KeyX')],
    was: ['stop'],
    when: (host) => host.running,
    run: (host) => host.stop(),
  },
  {
    id: 'session-compact',
    namespace: 'session',
    name: 'compact',
    explain: 'summarize the conversation',
    params: [{ name: 'focus' }],
    paramsFor: (host) => (host.compactTakesFocus ? [{ name: 'focus' }] : undefined),
    replaces: ['compact'],
    when: (host) => host.canCompact,
    run: (host, args) => host.compact(args || undefined),
  },
  {
    id: 'session-resume',
    namespace: 'session',
    name: 'resume',
    explain: 'run the session in the server again',
    when: (host) => host.canResume,
    run: (host) => host.resume(),
  },
  {
    id: 'session-attach',
    namespace: 'session',
    name: 'attach',
    explain: 'move the detached session to the server',
    confirm: 'Confirm: attach to the server',
    when: (host) => host.canTakeOver,
    run: (host) => host.takeOver(),
  },
  {
    id: 'session-close',
    namespace: 'session',
    name: 'close',
    explain: 'close the session and stop its agents',
    confirm: 'Confirm: close and stop its agents',
    when: (host) => host.canCloseSession,
    run: (host) => host.closeSession(),
  },
  {
    id: 'session-done',
    namespace: 'session',
    name: 'done',
    explain: 'move the session to the past ones',
    when: (host) => host.canDone,
    run: (host) => host.done(),
  },
  {
    id: 'session-hide',
    namespace: 'session',
    name: 'hide',
    explain: 'take the past session out of the list',
    when: (host) => host.canHide,
    run: (host) => host.hide(),
  },
  {
    id: 'session-pin',
    namespace: 'session',
    name: 'pin',
    explain: 'keep the session with the current ones',
    when: (host) => host.canPin,
    run: (host) => host.pin(),
  },
  {
    id: 'session-unpin',
    namespace: 'session',
    name: 'unpin',
    explain: 'let the session age again',
    when: (host) => host.canUnpin,
    run: (host) => host.unpin(),
  },
  {
    id: 'session-archive',
    namespace: 'session',
    name: 'archive',
    explain: 'clean the session and its worktrees for good',
    confirm: 'Confirm: archive and clean its worktrees',
    when: (host) => host.canArchive,
    run: (host) => host.archive(),
  },
  {
    id: 'agent-launch',
    namespace: 'agent',
    name: 'launch',
    explain: 'launch an agent',
    params: [
      { name: 'type', values: (host) => host.launchTypes(), searched: true },
      { name: 'instruction' },
    ],
    keys: [alt('KeyL')],
    replaces: ['rucher:start'],
    when: (host) => host.canLaunch,
    run: (host, args) => host.launch(args),
  },
  {
    id: 'agent-next',
    namespace: 'agent',
    name: 'next',
    explain: 'open what waits on you, or act on it',
    params: [
      { name: 'agent', values: (host) => host.waitingAgents() },
      {
        name: 'action',
        values: (host, [agent]) => host.nextOptions(agent!),
      },
    ],
    keys: [alt('KeyN')],
    replaces: ['rucher:next'],
    was: ['next'],
    when: (host) => host.canOpenPending,
    run: (host, args) => (args ? host.next(args) : host.openPending()),
  },
  {
    id: 'agent-modify',
    namespace: 'agent',
    name: 'modify',
    explain: 'send a waiting agent back to work',
    params: [
      { name: 'agent', required: true, values: (host) => host.waitingAgents() },
      { name: 'changes', required: true },
    ],
    was: ['modify'],
    why: 'No agent waits on you.',
    when: (host) => host.canModify,
    run: (host, args) => host.modify(args),
  },
  {
    id: 'agent-pause',
    namespace: 'agent',
    name: 'pause',
    explain: 'pause it, it stays open and releases its points',
    params: [{ name: 'agent', required: true, values: (host) => host.pausableAgents() }],
    why: 'No agent can be paused.',
    when: (host) => host.pausableAgents().length > 0,
    run: (host, args) => host.pauseAgent(args),
  },
  {
    id: 'agent-resume',
    namespace: 'agent',
    name: 'resume',
    explain: 'start a paused agent again, through the room queue',
    params: [{ name: 'agent', required: true, values: (host) => host.pausedAgents() }],
    why: 'No agent is paused.',
    when: (host) => host.pausedAgents().length > 0,
    run: (host, args) => host.resumeAgent(args),
  },
  {
    id: 'agent-compact',
    namespace: 'agent',
    name: 'compact',
    explain: "summarize an agent's conversation",
    params: [
      { name: 'agent', required: true, values: (host) => host.compactableAgents() },
      { name: 'focus' },
    ],
    paramsFor: (host) => {
      const agent = {
        name: 'agent',
        required: true,
        values: (host: CommandHost) => host.compactableAgents(),
      };
      const takes = host.compactableAgents().some((each) => host.agentTakesFocus(each.value));
      return takes ? [agent, { name: 'focus' }] : [agent];
    },
    why: 'No agent can be compacted now.',
    when: (host) => host.compactableAgents().length > 0,
    run: (host, args) => host.compactAgent(args),
  },
  {
    id: 'agent-dismiss',
    namespace: 'agent',
    name: 'dismiss',
    explain: 'drop a launch request',
    params: [{ name: 'request', required: true, values: (host) => host.requestedLaunches() }],
    confirm: 'Confirm: dismiss the launch request',
    why: 'No launch request to dismiss.',
    when: (host) => host.requestedLaunches().length > 0,
    run: (host, args) => host.dismissLaunch(args),
  },
  {
    id: 'job-rename',
    namespace: 'job',
    name: 'rename',
    explain: 'give a job another title',
    params: [
      { name: 'job', required: true, values: (host) => host.renamableJobs() },
      { name: 'name', required: true },
    ],
    why: 'No job can be renamed.',
    when: (host) => host.renamableJobs().length > 0,
    run: (host, args) => host.renameJob(args),
  },
  {
    id: 'job-pause',
    namespace: 'job',
    name: 'pause',
    explain: 'pause its agents, they stay open',
    params: [{ name: 'job', required: true, values: (host) => host.pausableJobs() }],
    why: 'No job has an agent to pause.',
    when: (host) => host.pausableJobs().length > 0,
    run: (host, args) => host.pauseJob(args),
  },
  {
    id: 'job-resume',
    namespace: 'job',
    name: 'resume',
    explain: 'start its paused agents again',
    params: [{ name: 'job', required: true, values: (host) => host.pausedJobs() }],
    why: 'No job has a paused agent.',
    when: (host) => host.pausedJobs().length > 0,
    run: (host, args) => host.resumeJob(args),
  },
  {
    id: 'job-done',
    namespace: 'job',
    name: 'done',
    explain: 'declare it done',
    params: [{ name: 'job', required: true, values: (host) => host.doableJobs() }],
    why: 'No job can be declared done.',
    when: (host) => host.doableJobs().length > 0,
    run: (host, args) => host.declareJobDone(args),
  },
  {
    id: 'specs',
    namespace: 'gui',
    name: 'specs',
    explain: 'show the specs of the workspace',
    when: (host) => host.canShowSpecs,
    run: (host) => host.showSpecs(),
  },
  {
    id: 'spec-attach',
    namespace: 'gui',
    name: 'spec-attach',
    explain: 'attach a spec folder',
    params: [{ name: 'path' }],
    when: (host) => host.canShowSpecs,
    run: (host, args) => host.showSpecs({ to: 'attach', path: args.trim() }),
  },
  {
    id: 'spec-detach',
    namespace: 'gui',
    name: 'spec-detach',
    explain: 'detach a spec folder',
    when: (host) => host.canShowSpecs,
    run: (host) => host.showSpecs({ to: 'detach' }),
  },
  {
    id: 'spec-move',
    namespace: 'gui',
    name: 'spec-move',
    explain: 'move a spec folder to the session or workspace',
    when: (host) => host.canShowSpecs,
    run: (host) => host.showSpecs({ to: 'move' }),
  },
  {
    id: 'ref-add',
    namespace: 'ref',
    name: 'add',
    explain: 'attach a document to the session',
    params: [{ name: 'path' }],
    when: (host) => host.canReference,
    run: (host, args) => host.references(args),
  },
  {
    id: 'ref-list',
    namespace: 'ref',
    name: 'list',
    explain: 'show the attached documents',
    when: (host) => host.canReference,
    run: (host) => host.references(''),
  },
  {
    id: 'ref-remove',
    namespace: 'ref',
    name: 'remove',
    explain: 'detach a document',
    params: [{ name: 'document', required: true, values: (host) => host.documents() }],
    why: 'No document is attached.',
    when: (host) => host.canReference,
    run: (host, args) => host.removeReference(args),
  },
  {
    id: 'ref-image',
    namespace: 'ref',
    name: 'image',
    explain: 'attach images from disk',
    was: ['image'],
    when: (host) => host.canPickImages,
    run: (host) => host.pickImages(),
  },
];
