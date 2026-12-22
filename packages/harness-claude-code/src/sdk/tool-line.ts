import type { PermissionQuestion, ToolCategory } from '@rucher/protocol';

export interface ToolLine {
  line: string;
  category: ToolCategory;
  target?: string;
}

const LINE_MAX_CHARACTERS = 120;

function text(input: unknown, field: string): string | undefined {
  const value = (input as Record<string, unknown> | null)?.[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function short(value: string): string {
  // Not \s: a no-break or wide space is part of a shell word, and a client escapes it.
  const flat = value.replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '');
  return flat.length > LINE_MAX_CHARACTERS ? `${flat.slice(0, LINE_MAX_CHARACTERS - 1)}…` : flat;
}

interface Verb {
  verb: string;
  category: ToolCategory;
  field: (input: unknown) => string | undefined;
}

const path = (input: unknown) => text(input, 'file_path');

const VERBS: Record<string, Verb> = {
  Read: { verb: 'reads', category: 'read', field: path },
  Edit: { verb: 'edits', category: 'edit', field: path },
  MultiEdit: { verb: 'edits', category: 'edit', field: path },
  Write: { verb: 'writes', category: 'edit', field: path },
  NotebookEdit: { verb: 'edits', category: 'edit', field: (input) => text(input, 'notebook_path') },
  Bash: { verb: 'runs', category: 'run', field: (input) => text(input, 'command') },
  Grep: { verb: 'searches', category: 'search', field: (input) => text(input, 'pattern') },
  Glob: { verb: 'lists', category: 'search', field: (input) => text(input, 'pattern') },
  WebFetch: { verb: 'fetches', category: 'read', field: (input) => text(input, 'url') },
  WebSearch: { verb: 'searches the web for', category: 'search', field: (i) => text(i, 'query') },
};

// Only the common tools are translated; any other one is named.
export function describeTool(name: string, input: unknown): ToolLine {
  const known = VERBS[name];
  if (!known) return { line: `uses ${name}`, category: 'other' };
  const target = known.field(input);
  return {
    line: target === undefined ? known.verb : `${known.verb} \`${short(target)}\``,
    category: known.category,
    ...(target === undefined ? {} : { target }),
  };
}

// AskUserQuestion's input as plain data; null when it carries no question.
export function questionOf(input: unknown): PermissionQuestion | null {
  const questions = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(questions)) return null;
  const parsed = questions.flatMap((item: unknown): PermissionQuestion['questions'] => {
    const question = (item ?? {}) as Record<string, unknown>;
    if (typeof question.question !== 'string') return [];
    const options = Array.isArray(question.options) ? question.options : [];
    return [
      {
        text: question.question,
        header: typeof question.header === 'string' ? question.header : '',
        options: options.flatMap((option: unknown) => {
          const { label, description } = (option ?? {}) as Record<string, unknown>;
          return typeof label === 'string'
            ? [{ label, ...(typeof description === 'string' ? { description } : {}) }]
            : [];
        }),
        multiSelect: question.multiSelect === true,
      },
    ];
  });
  return parsed.length > 0 ? { questions: parsed } : null;
}

// The answers by question index, as AskUserQuestion reads them: by question text, a multi-select
// joining its labels with commas.
export function answersByText(
  input: unknown,
  answers: Record<string, string | string[]>,
): Record<string, string> {
  const questions = questionOf(input)?.questions ?? [];
  const byText: Record<string, string> = {};
  for (const [index, answer] of Object.entries(answers)) {
    const question = questions[Number(index)];
    if (question) byText[question.text] = Array.isArray(answer) ? answer.join(', ') : answer;
  }
  return byText;
}
