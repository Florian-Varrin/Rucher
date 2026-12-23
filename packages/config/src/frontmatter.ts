import { parse, stringify } from 'yaml';

export interface Frontmatter {
  meta: Record<string, unknown>;
  body: string;
}

const BLOCK = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** Throws with a message ready to be prefixed with the file path. */
export function parseFrontmatter(text: string): Frontmatter {
  const match = BLOCK.exec(text);
  if (!match) throw new Error('no frontmatter: the file must start with a --- block');
  let meta: unknown;
  try {
    meta = parse(match[1] ?? '');
  } catch (error) {
    throw new Error(
      `invalid frontmatter: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (meta === null || meta === undefined) meta = {};
  if (typeof meta !== 'object' || Array.isArray(meta)) {
    throw new Error('invalid frontmatter: expected keys, not a single value or a list');
  }
  return { meta: meta as Record<string, unknown>, body: text.slice(match[0].length) };
}

export function formatFrontmatter(meta: Record<string, unknown>, body: string): string {
  const text = body.trim();
  return `---\n${stringify(meta).trimEnd()}\n---\n${text ? `\n${text}\n` : ''}`;
}
