export const SPEC_PART_BYTES = 20 * 1024;

function cut(bytes: Buffer, from: number, max: number): number {
  const window = bytes.subarray(from, from + max);
  for (const mark of ['\n', '>', ' ']) {
    const at = window.lastIndexOf(mark);
    if (at >= max / 2) return from + at + 1;
  }
  let to = from + max;
  while ((bytes[to]! & 0xc0) === 0x80) to -= 1;
  return to;
}

/**
 * A text in parts of `max` bytes at most, cut after a line, a tag or a space where one is in the
 * second half; joined, they give it back.
 */
export function textParts(text: string, max: number): string[] {
  const bytes = Buffer.from(text);
  if (bytes.length <= max) return [text];
  const parts: string[] = [];
  let from = 0;
  while (bytes.length - from > max) {
    const to = cut(bytes, from, max);
    parts.push(bytes.toString('utf8', from, to));
    from = to;
  }
  parts.push(bytes.toString('utf8', from));
  return parts;
}
