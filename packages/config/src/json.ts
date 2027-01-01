export interface JsonProblem {
  message: string;
  line: number | null;
}

function lineAt(text: string, index: number): number {
  return text.slice(0, Math.max(0, index)).split('\n').length;
}

function scanJsonLine(text: string): number {
  let line = 1;
  let i = 0;
  const skip = () => {
    while (i < text.length) {
      const char = text[i]!;
      if (char === '\n') {
        line++;
        i++;
      } else if (char === ' ' || char === '\t' || char === '\r') i++;
      else break;
    }
  };
  const string = () => {
    i++;
    while (i < text.length) {
      const char = text[i]!;
      if (char === '\n') line++;
      if (char === '\\') {
        i += 2;
        continue;
      }
      i++;
      if (char === '"') return true;
    }
    return false;
  };
  const value = (): boolean => {
    skip();
    if (i >= text.length) return false;
    const char = text[i]!;
    if (char === '"') return string();
    if (char === '{') return object();
    if (char === '[') return array();
    if (char === '-' || (char >= '0' && char <= '9')) {
      i++;
      while (i < text.length && /[0-9.eE+-]/.test(text[i]!)) i++;
      return true;
    }
    if (text.startsWith('true', i) || text.startsWith('null', i)) {
      i += 4;
      return true;
    }
    if (text.startsWith('false', i)) {
      i += 5;
      return true;
    }
    return false;
  };
  const object = (): boolean => {
    i++;
    skip();
    if (text[i] === '}') {
      i++;
      return true;
    }
    while (i < text.length) {
      skip();
      if (text[i] !== '"' || !string()) return false;
      skip();
      if (text[i] !== ':') return false;
      i++;
      if (!value()) return false;
      skip();
      if (text[i] === '}') {
        i++;
        return true;
      }
      if (text[i] !== ',') return false;
      i++;
    }
    return false;
  };
  const array = (): boolean => {
    i++;
    skip();
    if (text[i] === ']') {
      i++;
      return true;
    }
    while (i < text.length) {
      if (!value()) return false;
      skip();
      if (text[i] === ']') {
        i++;
        return true;
      }
      if (text[i] !== ',') return false;
      i++;
    }
    return false;
  };
  if (!value()) return line;
  skip();
  return i < text.length ? line : line;
}

export function jsonErrorLine(text: string, error: unknown): number | null {
  const message = error instanceof Error ? error.message : String(error);
  const named = /\(line (\d+) column \d+\)/.exec(message);
  if (named) return Number(named[1]);
  const position = /position (\d+)/.exec(message);
  if (position) return lineAt(text, Number(position[1]));
  if (!text.trim() || /Unexpected end of JSON input/.test(message)) {
    return text.length ? text.split('\n').length : 1;
  }
  return scanJsonLine(text);
}

// Node quotes the source around the mistake; a secret pasted there must not ride on the message.
function jsonKind(detail: string): string {
  const excerpt = /, (?:\.\.\.|")/.exec(detail);
  if (!excerpt) return detail;
  const kind = detail.slice(0, excerpt.index);
  return detail.endsWith(' is not valid JSON') ? `${kind} is not valid JSON` : kind;
}

export function jsonProblem(path: string, text: string, error: unknown): JsonProblem {
  const detail = jsonKind(error instanceof Error ? error.message : String(error));
  const line = jsonErrorLine(text, error);
  return {
    message: line
      ? `${path}: invalid JSON at line ${line}: ${detail}`
      : `${path}: invalid JSON: ${detail}`,
    line,
  };
}

export function parseJsonText(path: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const problem = jsonProblem(path, text, error);
    throw Object.assign(new Error(problem.message), problem);
  }
}
