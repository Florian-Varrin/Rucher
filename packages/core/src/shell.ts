import { basename, isAbsolute, join, resolve } from 'node:path';
import { homedir } from '@rucher/system';

// A reading of Bash just deep enough to find real git calls and where they run: quotes, comments
// and heredoc bodies are text, not commands.

export interface Word {
  text: string;
  // Holds an expansion or a glob, so its value is not known before the shell runs it.
  dynamic: boolean;
}

export interface ShellCommand {
  words: Word[];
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

interface Output {
  commands: ShellCommand[];
  writes: ShellWrite[];
}

interface State {
  cwd: string | undefined;
  env: Map<string, string | undefined>;
}

const GIT_ENV = new Set(['GIT_DIR', 'GIT_WORK_TREE']);
const KEYWORDS = new Set(['!', '{', '}', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const PLAIN_WRAPPERS = new Set(['command', 'builtin', 'exec', 'nohup', 'time']);
const SUDO_VALUES = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U']);
const XARGS_VALUES = new Set(['-I', '-L', '-n', '-P', '-d', '-E', '-s', '-a']);
const TIMEOUT_VALUES = new Set(['-k', '--kill-after', '-s', '--signal']);
const NICE_VALUES = new Set(['-n', '--adjustment']);
const STDBUF_VALUES = new Set(['-i', '-o', '-e', '--input', '--output', '--error']);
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
  ) {}

  walk(state: State, closer: ')' | '`' | null): void {
    let words: Word[] = [];
    let text = '';
    let dynamic = false;
    let started = false;
    let skipTarget: 'read' | 'write' | false = false;
    let previous: string | null = null;

    const endWord = () => {
      if (started) {
        if (skipTarget === 'write') this.written({ text, dynamic }, state.cwd);
        if (skipTarget) skipTarget = false;
        else words.push({ text, dynamic });
      }
      text = '';
      dynamic = false;
      started = false;
    };
    const endCommand = (separator: string | null) => {
      endWord();
      const piped = previous === '|' || separator === '|';
      this.command(words, state, piped);
      words = [];
      skipTarget = false;
      previous = separator;
    };
    const nested = (until: ')' | '`') => {
      this.walk(copy(state), until);
      dynamic = true;
      started = true;
    };

    while (this.pos < this.src.length) {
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
          if (this.src[this.pos] === '\\') this.pos++;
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
    }
    endCommand(null);
  }

  // The target word that follows, if any; a heredoc's delimiter is read here.
  private redirect(): 'read' | 'write' | false {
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
  private written(word: Word, cwd: string | undefined): void {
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

  private command(all: Word[], state: State, piped: boolean): void {
    let words = all;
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
    words = this.unwrap(words, assign);
    for (const [name, value] of assigned) env.set(name, value);
    const name = words[0]?.text ?? '';
    const args = words.slice(1);

    if (name === 'cd' || name === 'pushd' || name === 'popd') {
      if (!piped) state.cwd = this.cd(name, args, state.cwd);
      return;
    }
    if (name === 'export') {
      for (const word of args) if (word.text.includes('=')) assign(word);
      if (!piped) for (const [key, value] of assigned) state.env.set(key, value);
      return;
    }
    if (this.depth < MAX_DEPTH && SHELLS.has(basename(name))) {
      const flag = args.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word.text));
      const script = flag === -1 ? undefined : args[flag + 1];
      if (script) this.nested(script.text, { cwd: state.cwd, env });
      return;
    }
    if (this.depth < MAX_DEPTH && name === 'eval') {
      this.nested(args.map((word) => word.text).join(' '), { cwd: state.cwd, env });
      return;
    }
    if (basename(name) === 'find') this.found(args, { cwd: state.cwd, env });
    if (basename(name) === 'tee') {
      for (const word of args) if (!word.text.startsWith('-')) this.written(word, state.cwd);
    }
    if (words.length > 0) this.out.commands.push({ words, cwd: state.cwd, env });
  }

  // The commands find runs; -execdir runs them in a folder that can't be known.
  private found(args: Word[], state: State): void {
    for (let i = 0; i < args.length; i++) {
      const flag = args[i]?.text ?? '';
      if (!FIND_EXEC.has(flag)) continue;
      let end = i + 1;
      while (end < args.length && args[end]?.text !== ';' && args[end]?.text !== '+') end++;
      const cwd = flag.endsWith('dir') ? undefined : state.cwd;
      this.command(args.slice(i + 1, end), { cwd, env: new Map(state.env) }, true);
      i = end;
    }
  }

  private unwrap(start: Word[], assign: (word: Word) => void): Word[] {
    let words = start;
    for (;;) {
      const name = basename(words[0]?.text ?? '');
      let i = 1;
      if (name === 'env') {
        while (words[i] && (words[i]?.text.startsWith('-') || words[i]?.text.includes('='))) {
          const word = words[i] as Word;
          if (word.text.includes('=') && !word.text.startsWith('-')) assign(word);
          i += word.text === '-u' || word.text === '-C' ? 2 : 1;
        }
      } else if (PLAIN_WRAPPERS.has(name)) {
        while (words[i]?.text.startsWith('-')) i++;
      } else if (name === 'sudo') {
        while (words[i]?.text.startsWith('-')) i += SUDO_VALUES.has(words[i]?.text ?? '') ? 2 : 1;
      } else if (name === 'xargs') {
        while (words[i]?.text.startsWith('-')) i += XARGS_VALUES.has(words[i]?.text ?? '') ? 2 : 1;
      } else if (name === 'setsid') {
        while (words[i]?.text.startsWith('-')) i++;
      } else if (name === 'nice' || name === 'stdbuf' || name === 'timeout') {
        const values =
          name === 'nice' ? NICE_VALUES : name === 'stdbuf' ? STDBUF_VALUES : TIMEOUT_VALUES;
        while (words[i]?.text.startsWith('-')) i += values.has(words[i]?.text ?? '') ? 2 : 1;
        // The duration.
        if (name === 'timeout') i++;
      } else {
        return words;
      }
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

  private nested(script: string, state: State): void {
    new Reader(script, this.depth + 1, this.out).walk(state, null);
  }
}

function read(command: string, cwd: string | undefined, depth: number): Output {
  const out: Output = { commands: [], writes: [] };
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
      value = { text: word.text.slice(at + 1), dynamic: word.dynamic };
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
    rest = [...more.map((text) => ({ text, dynamic: false })), ...rest];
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
