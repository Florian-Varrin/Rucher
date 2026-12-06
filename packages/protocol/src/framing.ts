import { ERROR_CODES, ProtocolError } from './errors.ts';

export const MAX_LINE_LENGTH = 16 * 1024 * 1024;

// JSON.stringify escapes newlines inside strings, so one message is always one line.
export function encodeLine(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}

export interface LineDecoder {
  push(chunk: Uint8Array | string): string[];
  end(): string[];
}

export function createLineDecoder(maxLineLength = MAX_LINE_LENGTH): LineDecoder {
  const decoder = new TextDecoder();
  let buffer = '';

  function tooLong(): never {
    buffer = '';
    throw new ProtocolError(
      ERROR_CODES.PARSE_ERROR,
      `Line longer than ${maxLineLength} characters`,
    );
  }

  function take(text: string): string[] {
    buffer += text;
    const lines: string[] = [];
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      if (line.length > maxLineLength) tooLong();
      if (line.trim() !== '') lines.push(line);
      newline = buffer.indexOf('\n');
    }
    if (buffer.length > maxLineLength) tooLong();
    return lines;
  }

  return {
    push(chunk) {
      return take(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));
    },
    end() {
      const lines = take(decoder.decode());
      const rest = buffer.trim();
      buffer = '';
      return rest === '' ? lines : [...lines, rest];
    },
  };
}
