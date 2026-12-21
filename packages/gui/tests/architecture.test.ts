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
    debt: {
      'questions/QuestionsCard.vue': 2,
      'report/ReportCard.vue': 6,
      'triage/TriageCard.vue': 5,
    },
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
    debt: {
      'App.vue': 4,
      'chat/Chat.vue': 2,
      'palette/search.ts': 3,
      'tree/Tree.vue': 4,
      'tree/tree.ts': 2,
    },
  },
  {
    name: 'R3: no prompt text built in the client',
    files: /\.(vue|ts)$/,
    patterns: [
      /\b(applyMessage|commitMessage|summarizeMessage|RESUME_MESSAGE|inMainMessage|askMain)\b/g,
      /Fix finding/g,
    ],
    debt: {
      'center/CenterView.vue': 1,
      'center/ReportDock.vue': 1,
      'center/gestures.ts': 1,
      'launch/LaunchProposal.vue': 2,
      'report/ReportCard.vue': 10,
      'report/next.ts': 4,
      'triage/TriageCard.vue': 4,
      'triage/triage.ts': 2,
    },
  },
  {
    name: 'R4: no harness tool format in the client',
    files: /\.(vue|ts)$/,
    patterns: [
      /AskUserQuestion|ASK_USER_QUESTION/g,
      /file_path|notebook_path/g,
      /(['"])(Read|Bash|Edit|Write|MultiEdit|NotebookEdit|Grep|Glob|WebFetch|WebSearch)\1/g,
    ],
    debt: {
      'chat/tools.ts': 13,
      'desk/PermissionCard.vue': 2,
      'questions/questions.ts': 2,
    },
  },
  {
    name: 'R5: no copied core, render or config constant',
    files: /\.(vue|ts)$/,
    patterns: [
      /(['"])later\1/g,
      /(['"])worktree\1/g,
      /name === 'plan'/g,
      /\b(HARNESS_SHORT|STATUS_EMOJI|KIND_ALIASES|AUTONOMY)\b/g,
    ],
    debt: {
      'desk/status.ts': 4,
      'launch/LaunchProposal.vue': 1,
      'launch/launch.ts': 3,
      'questions/questions.ts': 1,
      'report/ReportCard.vue': 1,
      'report/next.ts': 4,
    },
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
