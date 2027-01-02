import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from 'vite-plus/test';

// The client shows, the server decides. Each rule scans `src/` and compares its matches per file to
// a debt list: a file may hold at most its listed count, and a list entry above the real count
// fails, so a list only shrinks. The mock server is a protocol double and is not scanned.

const SRC = join(import.meta.dirname, '../src');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/([;,{)])\s+\/\/.*$/gm, '$1');
}

const SOURCES = files(SRC)
  .map((path) => ({
    file: relative(SRC, path),
    text: stripComments(readFileSync(path, 'utf8')),
  }))
  .filter(({ file }) => /\.(vue|ts)$/.test(file) && !file.startsWith('mock/'));

interface Rule {
  name: string;
  files: RegExp;
  patterns: RegExp[];
  debt: Record<string, number>;
}

function counts(rule: Rule): Record<string, number> {
  const found: Record<string, number> = {};
  for (const { file, text } of SOURCES) {
    if (!rule.files.test(file)) continue;
    const count = rule.patterns.reduce(
      (total, pattern) => total + (text.match(pattern)?.length ?? 0),
      0,
    );
    if (count > 0) found[file] = count;
  }
  return found;
}

const RULES: Rule[] = [
  {
    name: 'R1: no protocol call in a .vue',
    files: /\.vue$/,
    patterns: [/\.request\(/g],
    debt: {},
  },
  {
    name: 'R2: no session or agent capability rule in the client',
    files: /\.(vue|ts)$/,
    patterns: [
      /attachedTo/g,
      /\.attached\s*[!=]=/g,
      /activity === 'idle'/g,
      /age !== 'archived'/g,
      /\bgesturesOf\(/g,
      /\browGesture\(/g,
    ],
    debt: {},
  },
  {
    name: 'R3: no prompt text built in the client',
    files: /\.(vue|ts)$/,
    patterns: [
      /(?<!\.)\b(applyMessage|commitMessage|summarizeMessage|RESUME_MESSAGE|inMainMessage)\b|\.askMain\b/g,
      /Fix finding/g,
    ],
    debt: {},
  },
  {
    name: 'R4: no harness tool format in the client',
    files: /\.(vue|ts)$/,
    patterns: [
      /AskUserQuestion|ASK_USER_QUESTION/g,
      /file_path|notebook_path/g,
      /(['"])(Read|Bash|Edit|Write|MultiEdit|NotebookEdit|Grep|Glob|WebFetch|WebSearch)\1/g,
    ],
    debt: {},
  },
  {
    name: 'R5: no copied core, render or config constant',
    files: /\.(vue|ts)$/,
    patterns: [
      /(['"])later\1/g,
      /(['"])worktree\1/g,
      /name === 'plan'/g,
      /\b(HARNESS_SHORT|KIND_ALIASES|AUTONOMY)\b/g,
    ],
    debt: {},
  },
  {
    name: 'R6: no triage rule in the client',
    files: /\.(vue|ts)$/,
    patterns: [
      /\b(toDecide|recommendedRoute|routeChoices|isAgentRoute|isPromoteRoute)\(|\bisOpen\(finding/g,
      /\b(SEVERITY_RANK|ROUTE_CHOICES)\b/g,
      /(['"])(send back|in main)\1|startsWith\(['"]promote/g,
    ],
    debt: {},
  },
  {
    // `apply on main` stays: it is the value a kind's file holds.
    name: 'R7: the client names the session, never "the main"',
    files: /\.(vue|ts)$/,
    patterns: [
      /\b(the|session's) main\b/gi,
      /\?\? 'main'|\bwho="main"|[←→] main\b/g,
      /\b(In|ctx) main\b|\bmain (·|working|asks|preparing)/g,
    ],
    debt: {},
  },
  {
    name: 'R8: every select is ui/Select.vue',
    files: /\.(vue|ts)$/,
    patterns: [/<select\b/g],
    debt: {},
  },
];

for (const rule of RULES) {
  test(rule.name, () => {
    const found = counts(rule);
    const over = Object.entries(found).filter(([file, count]) => count > (rule.debt[file] ?? 0));
    const paid = Object.entries(rule.debt).filter(([file, count]) => (found[file] ?? 0) < count);
    expect({ over, paid, found }).toEqual({ over: [], paid: [], found: rule.debt });
  });
}
