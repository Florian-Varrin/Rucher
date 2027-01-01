import { basename, isAbsolute, join, resolve } from 'node:path';
import { homedir } from '@rucher/system';

// A reading of Bash just deep enough to find real git calls and where they run: quotes, comments
// and heredoc bodies are text, not commands.

export interface Word {
  text: string;
  // Holds an expansion or a glob, so its value is not known before the shell runs it.
  dynamic: boolean;
  // Where it stands in the text it was read from.
  start: number;
  end: number;
}

export interface ShellCommand {
  words: Word[];
  // Where the command it belongs to starts in the whole text, its assignments left out.
  start: number;
  // It runs under `rucher run`.
  reserved: boolean;
  // undefined when it can't be known, like after cd - or cd $DIR.
  cwd: string | undefined;
  env: Map<string, string | undefined>;
}

export interface GitCall {
  verb: string;
  sub: string | undefined;
  // Every directory the call acts on; undefined for one that can't be known.
  dirs: (string | undefined)[];
}

// A file the command writes to: an output redirect or a tee argument. path is undefined when it
// can't be known, like $FILE or a relative path after cd $DIR.
export interface ShellWrite {
  path: string | undefined;
}

// A `rucher run --`, from its first letter to the command it runs.
interface RunWrapper {
  start: number;
  end: number;
}

interface Output {
  commands: ShellCommand[];
  writes: ShellWrite[];
  // Of the text itself, not of the scripts it quotes.
  wrappers: RunWrapper[];
  // Those whose command cannot be told.
  unread: number;
  // Every word, quotes removed.
  texts: string[];
  // Its return code may not be that of all it runs.
  masked: boolean;
  // All that runs, shells included.
  ran: Pick<ShellCommand, 'words' | 'cwd'>[];
}

// What a command is inside of.
interface Within {
  // Where the command that holds it starts, for one read from a quoted script or a find.
  start?: number | undefined;
  reserved?: boolean | undefined;
}

interface State {
  cwd: string | undefined;
  env: Map<string, string | undefined>;
}

const GIT_ENV = new Set(['GIT_DIR', 'GIT_WORK_TREE']);
const KEYWORDS = new Set(['!', '{', '}', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
// Words the shell answers to itself: a program that runs them does nothing of the kind.
const SHELL_OWN = new Set(
  `! [[ ]] . : - alias autoload bg bind bindkey break builtin caller case cd chdir command compgen
  complete compopt continue coproc declare dirs disable disown do done elif else emulate enable esac
  eval exec exit export fc fg fi float for foreach function functions getopts hash help history if
  in integer jobs let local logout mapfile nocorrect noglob popd pushd read readarray readonly
  rehash repeat return select set setopt shift shopt source suspend then time times trap type
  typeset ulimit umask unalias unfunction unhash unset unsetopt until wait whence while zmodload`.split(
    /\s+/,
  ),
);
const PLAIN_WRAPPERS = new Set(['command', 'builtin', 'exec', 'nohup', 'time']);
const SUDO_VALUES = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U']);
const XARGS_VALUES = new Set(['-I', '-L', '-n', '-P', '-d', '-E', '-s', '-a']);
const TIMEOUT_VALUES = new Set(['-k', '--kill-after', '-s', '--signal']);
const NICE_VALUES = new Set(['-n', '--adjustment']);
const STDBUF_VALUES = new Set(['-i', '-o', '-e', '--input', '--output', '--error']);
const MASKING_SEPARATORS = new Set([';', '|', '||', '&']);
// Negations, branches and what runs apart from the line.
const MASKING_WORDS = new Set(['!', '{', 'if', 'while', 'until', 'case', 'for', 'coproc', 'trap']);
// They may hide a failure, or end before what they run.
const MASKING_PROGRAMS = new Set(['fish', 'csh', 'tcsh', 'su', 'script']);
const COMMAND_FLAG = /^(-[A-Za-z]*c[A-Za-z]*|--command(=.*)?)$/;
// The value of one of these is where a program works, or what it works on.
const FOLDER_OPTION =
  /^(?:--(?:dir|prefix|cwd|directory|chdir|manifest-path)(?:=(.*))?|-[A-Za-z]*?C=?(.*))$/;
// sudo options that change the folder, or let the command outlive it.
const SUDO_ELSEWHERE = /^(-[A-Za-z]*[DRib]|--(chdir|chroot|login|background))/;
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const GIT_VALUES = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--super-prefix',
  '--exec-path',
  '--list-cmds',
  '--attr-source',
]);
// sh -c strings and eval are read one level deep, no further.
const MAX_DEPTH = 1;

function absolute(path: string, cwd: string): string {
  if (path === '~' || path.startsWith('~/')) return join(homedir(), path.slice(1));
  return isAbsolute(path) ? path : resolve(cwd, path);
}

function copy(state: State): State {
  return { cwd: state.cwd, env: new Map(state.env) };
}

class Reader {
  private pos = 0;
  private heredocs: { delimiter: string; strip: boolean }[] = [];

  constructor(
    private readonly src: string,
    private readonly depth: number,
    private readonly out: Output,
    private readonly within: Within = {},
  ) {}

  walk(state: State, closer: ')' | '`' | null): void {
    let words: Word[] = [];
    let text = '';
    let dynamic = false;
    let started = false;
    let from = 0;
    let to = 0;
    let skipTarget: 'read' | 'write' | false = false;
    let previous: string | null = null;

    const endWord = () => {
      if (started) {
        const word = { text, dynamic, start: from, end: to };
        if (skipTarget === 'write') this.written(word, state.cwd);
        if (skipTarget) skipTarget = false;
        else words.push(word);
      }
      text = '';
      dynamic = false;
      started = false;
    };
    const endCommand = (separator: string | null) => {
      endWord();
      if (separator !== null && MASKING_SEPARATORS.has(separator)) this.out.masked = true;
      const piped = previous === '|' || separator === '|';
      this.command(words, state, piped);
      words = [];
      skipTarget = false;
      previous = separator;
    };
    const nested = (until: ')' | '`') => {
      this.out.masked = true;
      this.walk(copy(state), until);
      dynamic = true;
      started = true;
    };

    while (this.pos < this.src.length) {
      const at = this.pos;
      const open = started;
      const c = this.src[this.pos] ?? '';
      const next = this.src[this.pos + 1] ?? '';
      if (closer !== null && c === closer) {
        this.pos++;
        endCommand(null);
        return;
      }
      if (c === ' ' || c === '\t') {
        endWord();
        this.pos++;
      } else if (c === '\n') {
        this.pos++;
        endCommand('\n');
        this.skipHeredocs();
      } else if (c === '#' && !started) {
        while (this.pos < this.src.length && this.src[this.pos] !== '\n') this.pos++;
      } else if (c === '\\') {
        if (next !== '\n') {
          text += next;
          started = true;
        }
        this.pos += 2;
      } else if (c === "'") {
        const end = this.src.indexOf("'", this.pos + 1);
        const stop = end === -1 ? this.src.length : end;
        text += this.src.slice(this.pos + 1, stop);
        started = true;
        this.pos = stop + 1;
      } else if (c === '"') {
        this.pos++;
        started = true;
        while (this.pos < this.src.length && this.src[this.pos] !== '"') {
          const d = this.src[this.pos] ?? '';
          if (d === '\\' && '"\\$`'.includes(this.src[this.pos + 1] ?? '')) {
            text += this.src[this.pos + 1];
            this.pos += 2;
          } else if (d === '$' && this.src[this.pos + 1] === '(') {
            this.pos += 2;
            nested(')');
          } else if (d === '`') {
            this.pos++;
            nested('`');
          } else {
            if (d === '$') dynamic = true;
            text += d;
            this.pos++;
          }
        }
        this.pos++;
      } else if (c === '$' && next === '(' && this.src[this.pos + 2] === '(') {
        const end = this.src.indexOf('))', this.pos);
        this.pos = end === -1 ? this.src.length : end + 2;
        dynamic = true;
        started = true;
      } else if (c === '$' && next === '(') {
        this.pos += 2;
        nested(')');
      } else if (c === '$' && next === "'") {
        this.pos += 2;
        while (this.pos < this.src.length && this.src[this.pos] !== "'") {
          if (this.src[this.pos] === '\\') {
            // Escapes are not decoded.
            this.out.masked = true;
            this.pos++;
          }
          text += this.src[this.pos] ?? '';
          this.pos++;
        }
        this.pos++;
        started = true;
      } else if (c === '$') {
        text += c;
        dynamic = true;
        started = true;
        this.pos++;
      } else if (c === '`') {
        this.pos++;
        nested('`');
      } else if (c === ';') {
        this.pos += next === ';' ? 2 : 1;
        endCommand(';');
      } else if (c === '&' && next === '&') {
        this.pos += 2;
        endCommand('&&');
      } else if (c === '&' && next === '>') {
        endWord();
        this.pos += this.src[this.pos + 2] === '>' ? 3 : 2;
        skipTarget = 'write';
      } else if (c === '&') {
        this.pos++;
        endCommand('&');
      } else if (c === '|' && next === '|') {
        this.pos += 2;
        endCommand('||');
      } else if (c === '|') {
        this.pos += next === '&' ? 2 : 1;
        endCommand('|');
      } else if (c === '(' && !started && words.length === 0) {
        this.pos++;
        this.walk(copy(state), ')');
      } else if ((c === '<' || c === '>') && next === '(') {
        this.out.masked = true;
        endWord();
        this.pos += 2;
        this.walk(copy(state), ')');
      } else if (c === '<' || c === '>') {
        if (started && /^\d+$/.test(text)) {
          text = '';
          started = false;
        }
        endWord();
        skipTarget = this.redirect();
      } else {
        if (c === '*' || c === '?' || c === '[') dynamic = true;
        text += c;
        started = true;
        this.pos++;
      }
      if (started) {
        if (!open) from = at;
        to = this.pos;
      }
    }
    endCommand(null);
  }

  // The target word that follows, if any; a heredoc's delimiter is read here.
  private redirect(): 'read' | 'write' | false {
    // A shell would read its script there.
    if (this.src.startsWith('<<', this.pos)) this.out.masked = true;
    if (this.src.startsWith('<<<', this.pos)) {
      this.pos += 3;
      return 'read';
    }
    if (this.src.startsWith('<<', this.pos)) {
      this.pos += 2;
      const strip = this.src[this.pos] === '-';
      if (strip) this.pos++;
      while (this.src[this.pos] === ' ' || this.src[this.pos] === '\t') this.pos++;
      const match = /^(?:'([^']*)'|"([^"]*)"|([^\s;&|<>()]+))/.exec(this.src.slice(this.pos));
      if (match) {
        this.heredocs.push({ delimiter: match[1] ?? match[2] ?? match[3] ?? '', strip });
        this.pos += match[0].length;
      }
      return false;
    }
    const output = this.src[this.pos] === '>' || this.src[this.pos + 1] === '>';
    this.pos++;
    if ('>&|'.includes(this.src[this.pos] ?? '')) this.pos++;
    return output ? 'write' : 'read';
  }

  // 2>&1 and >&- name a descriptor, not a file.
  private written(word: Pick<Word, 'text' | 'dynamic'>, cwd: string | undefined): void {
    if (/^(\d+|-)$/.test(word.text)) return;
    const known = !word.dynamic && (isAbsolute(word.text) || word.text.startsWith('~') || cwd);
    this.out.writes.push({
      path: known ? absolute(word.text, cwd ?? '/') : undefined,
    });
  }

  private skipHeredocs(): void {
    for (const { delimiter, strip } of this.heredocs) {
      while (this.pos < this.src.length) {
        const end = this.src.indexOf('\n', this.pos);
        const stop = end === -1 ? this.src.length : end;
        let line = this.src.slice(this.pos, stop);
        if (strip) line = line.replace(/^\t+/, '');
        this.pos = stop + 1;
        if (line === delimiter) break;
      }
    }
    this.heredocs = [];
  }

  private command(all: Word[], state: State, piped: boolean, within = this.within): void {
    let words = all;
    this.out.texts.push(...all.map((word) => word.text));
    if (MASKING_WORDS.has(words[0]?.text ?? '')) this.out.masked = true;
    while (words[0] && KEYWORDS.has(words[0].text)) words = words.slice(1);
    const env = new Map(state.env);
    const assigned = new Map<string, string | undefined>();
    const assign = (word: Word) => {
      const at = word.text.indexOf('=');
      const name = word.text.slice(0, at);
      if (GIT_ENV.has(name)) assigned.set(name, word.dynamic ? undefined : word.text.slice(at + 1));
    };
    while (words[0] && /^[A-Za-z_]\w*=/.test(words[0].text)) {
      assign(words[0]);
      words = words.slice(1);
    }
    if (words.length === 0) {
      if (!piped) for (const [name, value] of assigned) state.env.set(name, value);
      return;
    }
    const start = within.start ?? words[0]!.start;
    const unwrapped = this.unwrap(words, assign);
    words = unwrapped.words;
    const reserved = within.reserved === true || unwrapped.reserved;
    const inner = { start, reserved };
    // One read from a quoted script is counted nowhere else.
    if (this.depth > 0) this.out.unread += unwrapped.unread;
    if (this.depth === 0 && within.start === undefined) {
      this.out.unread += runsIn(all) - unwrapped.wrappers.length;
      this.out.wrappers.push(...unwrapped.wrappers);
    }
    for (const [name, value] of assigned) env.set(name, value);
    const name = words[0]?.text ?? '';
    const args = words.slice(1);
    if (MASKING_WORDS.has(name) || MASKING_PROGRAMS.has(basename(name))) this.out.masked = true;
    // Only one plain `-c` script is read for sure.
    if (SHELLS.has(basename(name)) && args.some((word) => COMMAND_FLAG.test(word.text))) {
      const plain = args.length === 2 && ['-c', '-lc'].includes(args[0]!.text) && !args[1]!.dynamic;
      if (this.depth > 0 || !plain) this.out.masked = true;
    }

    // Run by a program, they change nothing for what follows.
    if (!unwrapped.byProgram && (name === 'cd' || name === 'pushd' || name === 'popd')) {
      if (!piped) state.cwd = this.cd(name, args, state.cwd);
      return;
    }
    if (!unwrapped.byProgram && name === 'export') {
      for (const word of args) if (word.text.includes('=')) assign(word);
      if (!piped) for (const [key, value] of assigned) state.env.set(key, value);
      return;
    }
    this.out.ran.push({ words, cwd: state.cwd });
    if (this.depth < MAX_DEPTH && SHELLS.has(basename(name))) {
      const flag = args.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word.text));
      const script = flag === -1 ? undefined : args[flag + 1];
      if (script) this.nested(script.text, { cwd: state.cwd, env }, inner);
      return;
    }
    if (this.depth < MAX_DEPTH && name === 'eval') {
      this.nested(args.map((word) => word.text).join(' '), { cwd: state.cwd, env }, inner);
      return;
    }
    // Too deep to be read.
    if (name === 'eval') this.out.masked = true;
    if (basename(name) === 'find' && args.some((word) => FIND_EXEC.has(word.text))) {
      this.out.masked = true;
    }
    if (basename(name) === 'find') this.found(args, { cwd: state.cwd, env }, inner);
    if (basename(name) === 'tee') {
      for (const word of args) if (!word.text.startsWith('-')) this.written(word, state.cwd);
    }
    if (words.length > 0) {
      this.out.commands.push({ words, start, reserved, cwd: state.cwd, env });
    }
  }

  // The commands find runs; -execdir runs them in a folder that can't be known.
  private found(args: Word[], state: State, within: Within): void {
    for (let i = 0; i < args.length; i++) {
      const flag = args[i]?.text ?? '';
      if (!FIND_EXEC.has(flag)) continue;
      let end = i + 1;
      while (end < args.length && args[end]?.text !== ';' && args[end]?.text !== '+') end++;
      const cwd = flag.endsWith('dir') ? undefined : state.cwd;
      this.command(args.slice(i + 1, end), { cwd, env: new Map(state.env) }, true, within);
      i = end;
    }
  }

  private unwrap(
    start: Word[],
    assign: (word: Word) => void,
  ): {
    words: Word[];
    reserved: boolean;
    byProgram: boolean;
    wrappers: RunWrapper[];
    unread: number;
  } {
    let words = start;
    const wrappers: RunWrapper[] = [];
    let reserved = false;
    let byProgram = false;
    let unread = 0;
    for (;;) {
      const name = basename(words[0]?.text ?? '');
      let i = 1;
      if (isRun(words, 0)) {
        reserved = true;
        const separator = words.findIndex((word) => word.text === '--');
        i = separator === -1 ? words.length : separator + 1;
        const real = words[i];
        // With an option, it is not known what it would do.
        const from = i;
        while (isAssignment(words[i])) assign(words[i++]!);
        // One that expands may hold several words, the program among them.
        const known = !words.slice(from, i).some((word) => word.dynamic);
        if (separator === 2 && real && known && isPlainProgram(words[i])) {
          wrappers.push({ start: words[0]!.start, end: real.start });
        } else unread += 1;
      } else if (name === 'env') {
        while (words[i] && (words[i]?.text.startsWith('-') || words[i]?.text.includes('='))) {
          const word = words[i] as Word;
          // Others may run it elsewhere, or split a string into a command.
          if (word.text.startsWith('-') && !['-i', '-u'].includes(word.text)) {
            this.out.masked = true;
          }
          if (word.text.includes('=') && !word.text.startsWith('-')) assign(word);
          i += word.text === '-u' || word.text === '-C' ? 2 : 1;
        }
      } else if (PLAIN_WRAPPERS.has(name)) {
        while (words[i]?.text.startsWith('-')) i++;
      } else if (name === 'sudo') {
        while (words[i]?.text.startsWith('-')) {
          if (SUDO_ELSEWHERE.test(words[i]!.text)) this.out.masked = true;
          i += SUDO_VALUES.has(words[i]?.text ?? '') ? 2 : 1;
        }
      } else if (name === 'xargs') {
        while (words[i]?.text.startsWith('-')) i += XARGS_VALUES.has(words[i]?.text ?? '') ? 2 : 1;
      } else if (name === 'setsid') {
        this.out.masked = true;
        while (words[i]?.text.startsWith('-')) i++;
      } else if (name === 'nice' || name === 'stdbuf' || name === 'timeout') {
        const values =
          name === 'nice' ? NICE_VALUES : name === 'stdbuf' ? STDBUF_VALUES : TIMEOUT_VALUES;
        while (words[i]?.text.startsWith('-')) i += values.has(words[i]?.text ?? '') ? 2 : 1;
        // The duration.
        if (name === 'timeout') i++;
      } else {
        return { words, reserved, byProgram, wrappers, unread };
      }
      if (!SHELL_OWN.has(name)) byProgram = true;
      words = words.slice(i);
    }
  }

  private cd(name: string, args: Word[], cwd: string | undefined): string | undefined {
    if (name !== 'cd') return undefined;
    const target = args.find((word) => !/^-[LPe@]+$/.test(word.text));
    if (!target) return homedir();
    if (target.dynamic || target.text === '-') return undefined;
    if (isAbsolute(target.text) || target.text.startsWith('~')) return absolute(target.text, '/');
    return cwd === undefined ? undefined : absolute(target.text, cwd);
  }

  private nested(script: string, state: State, within: Within): void {
    new Reader(script, this.depth + 1, this.out, within).walk(state, null);
  }
}

const isAssignment = (word: Word | undefined) => /^[A-Za-z_]\w*=/.test(word?.text ?? '');

/** Whether a program answers to this word, in the shell and out of it alike. */
export function isPlainProgram(word: Word | undefined): boolean {
  if (!word || word.dynamic) return false;
  return word.text !== '' && !SHELL_OWN.has(word.text) && !/^-|[(){}=]/.test(word.text);
}

const isRun = (words: readonly Word[], at: number) =>
  basename(words[at]?.text ?? '') === 'rucher' && words[at + 1]?.text === 'run';

const runsIn = (words: readonly Word[]) => words.filter((_, at) => isRun(words, at)).length;

function read(command: string, cwd: string | undefined, depth: number): Output {
  const out: Output = {
    commands: [],
    writes: [],
    wrappers: [],
    unread: 0,
    texts: [],
    masked: false,
    ran: [],
  };
  new Reader(command, depth, out).walk({ cwd, env: new Map() }, null);
  return out;
}

function commandsOf(command: string, cwd: string | undefined, depth: number): ShellCommand[] {
  return read(command, cwd, depth).commands;
}

export function shellWrites(command: string, cwd: string | undefined): ShellWrite[] {
  return read(command, cwd, 0).writes;
}

export function shellCommands(command: string, cwd: string | undefined): ShellCommand[] {
  return commandsOf(command, cwd, 0);
}

// The folders named by the options of one command; undefined when one cannot be known.
function optionFolders(words: readonly Word[], cwd: string): string[] | undefined {
  const folders: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const found = FOLDER_OPTION.exec(words[i]!.text);
    if (!found) continue;
    const attached = found[1] ?? found[2];
    const word = attached ? words[i]! : words[i + 1];
    if (!word) continue;
    if (word.dynamic) return undefined;
    folders.push(absolute(attached || word.text, cwd));
  }
  return folders;
}

/**
 * The folders what this line runs is in, when its return code is that of all of it: undefined with
 * a pipe, `;`, `||`, `&`, several lines, or a folder that cannot be known.
 */
export function exitFolders(command: string, cwd: string): string[] | undefined {
  if (command.trim().includes('\n')) return undefined;
  const { ran, masked } = read(command, cwd, 0);
  if (masked) return undefined;
  const folders = new Set([cwd]);
  for (const one of ran) {
    if (one.cwd === undefined) return undefined;
    const named = optionFolders(one.words, one.cwd);
    if (!named) return undefined;
    for (const folder of [one.cwd, ...named]) folders.add(folder);
  }
  return [...folders];
}

export const RUN_UNREAD =
  'What `rucher run` would run here cannot be read, so it is refused: write it as `rucher run -- <command>`, with no option, where <command> starts with a plain program: no shell keyword, group, builtin or variable, no other `rucher run` inside, and redirections after it. Put `cd` and `export` before it.';

export type Unwrapped =
  // The text to run in its place; `reserved` when it had a `rucher run`.
  | { command: string; reserved: boolean }
  // One of its `rucher run` hides what it would run.
  | { unread: true };

/**
 * The command without its `rucher run --`, for rules that read the text as written. What it quotes
 * is left as it is: those rules see it whole.
 */
export function withoutRun(command: string): Unwrapped {
  const { wrappers, unread } = read(command, undefined, 0);
  if (unread > 0) return { unread: true };
  // A redirection in there would go with it.
  if (wrappers.some(({ start, end }) => /[<>]/.test(command.slice(start, end)))) {
    return { unread: true };
  }
  const inOrder = wrappers.toSorted((a, b) => b.start - a.start);
  const text = inOrder.reduce(
    (left, { start, end }) => left.slice(0, start) + left.slice(end),
    command,
  );
  // The rules that read this text must find none to go by, quoted ones included.
  if (wrappers.length > 0 && namesRun(text)) return { unread: true };
  return { command: text, reserved: wrappers.length > 0 };
}

const unquoted = (command: string) => command.replace(/['"\\]/g, '');

/** Whether the text names `rucher run` anywhere, even quoted. */
export function namesRun(command: string): boolean {
  return /\brucher\s+run\b/.test(unquoted(command));
}

/** Whether it sets what `rucher run` goes by, ahead of one. */
export function misleadsRun(command: string): boolean {
  return /RUCHER_COMMAND_(?:CHANNEL|MARK)\b[\s\S]*\brucher\s+run\b/.test(unquoted(command));
}

/** Every text a script quotes, those inside others included. */
export function quotedTexts(script: string, depth = 4): string[] {
  const { texts } = read(script, undefined, MAX_DEPTH);
  if (depth === 0) return texts;
  return texts.flatMap((text) =>
    /\s/.test(text) && text !== script ? [text, ...quotedTexts(text, depth - 1)] : [text],
  );
}

function gitCall(cmd: ShellCommand): GitCall[] {
  const words = cmd.words;
  let base = cmd.cwd;
  const paths: (Word | undefined)[] = [];
  const aliases = new Map<string, string>();
  let i = 1;
  while (i < words.length && words[i]?.text.startsWith('-')) {
    const word = words[i] as Word;
    const at = word.text.startsWith('--') ? word.text.indexOf('=') : -1;
    const option = at === -1 ? word.text : word.text.slice(0, at);
    let value: Word | undefined;
    if (at !== -1) {
      value = { ...word, text: word.text.slice(at + 1) };
      i++;
    } else if (GIT_VALUES.has(option)) {
      value = words[i + 1];
      i += 2;
    } else {
      i++;
    }
    if (option === '-C') {
      base = !value || value.dynamic || base === undefined ? undefined : absolute(value.text, base);
    } else if (option === '--git-dir' || option === '--work-tree') {
      paths.push(value);
    } else if (option === '-c' && value?.text.startsWith('alias.')) {
      const eq = value.text.indexOf('=');
      if (eq !== -1) aliases.set(value.text.slice(6, eq), value.text.slice(eq + 1));
    }
  }
  const verbWord = words[i];
  if (!verbWord) return [];
  let rest = words.slice(i + 1);
  let verb = verbWord.text;
  const alias = aliases.get(verb);
  if (alias !== undefined) {
    if (alias.startsWith('!')) return gitCallsIn(commandsOf(alias.slice(1), base, MAX_DEPTH));
    const [first = '', ...more] = alias.trim().split(/\s+/);
    verb = first;
    rest = [...more.map((text) => ({ ...verbWord, text, dynamic: false })), ...rest];
  }
  const resolved = (path: string | undefined) =>
    path === undefined || base === undefined ? undefined : absolute(path, base);
  const dirs: (string | undefined)[] = [base];
  for (const path of paths) dirs.push(!path || path.dynamic ? undefined : resolved(path.text));
  for (const name of GIT_ENV) if (cmd.env.has(name)) dirs.push(resolved(cmd.env.get(name)));
  const first = rest[0]?.text;
  const sub = first === undefined || first.startsWith('-') ? undefined : first;
  return [{ verb, sub, dirs }];
}

function gitCallsIn(commands: ShellCommand[]): GitCall[] {
  return commands
    .filter((cmd) => basename(cmd.words[0]?.text ?? '') === 'git')
    .flatMap((cmd) => gitCall(cmd));
}

export function gitCalls(command: string, cwd: string | undefined): GitCall[] {
  return gitCallsIn(shellCommands(command, cwd));
}
