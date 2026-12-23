import { lineParts, visible } from '../chat/tools.ts';

export interface HeldCall {
  text: string;
  // What the text does not already say; null: nothing.
  raw: string | null;
}

const flat = (value: string): string => value.replace(/\s+/g, ' ').trim();

// Whether the line's quoted part is this value: whole, or only in part (cut with an ellipsis, or its
// spaces and line breaks flattened, which can hide what a command does).
function quoted(part: string, value: string): 'whole' | 'partly' | null {
  if (part.trim() === value.trim() && visible(value) === value) return 'whole';
  if (flat(part) === flat(value)) return 'partly';
  return part.endsWith('…') && flat(value).startsWith(flat(part.slice(0, -1))) ? 'partly' : null;
}

// A string with line breaks keeps its JSON form, so it cannot read as one more field.
const field = (value: unknown): string =>
  typeof value === 'string' && !value.includes('\n') ? value : JSON.stringify(value);

// A held call's line quotes one value of its input: the input is shown without it, so it reads once.
export function heldCall(text: string, raw: string): HeldCall {
  const held = withoutQuoted(text, raw);
  return { text: visible(held.text), raw: held.raw === null ? null : visible(held.raw) };
}

function withoutQuoted(text: string, raw: string): HeldCall {
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return { text, raw };
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { text, raw };
  const parts = lineParts(text);
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string') continue;
    const part = parts.find((each) => each.code && quoted(each.text, value));
    if (!part) continue;
    const rest = Object.entries(input)
      .filter(([other]) => other !== key)
      .map(([other, held]) => `${other}: ${field(held)}`);
    const cut = quoted(part.text, value) === 'partly';
    const shown = [...(cut ? [value] : []), ...rest].join('\n');
    return {
      text: cut
        ? parts
            .filter((each) => each !== part)
            .map((each) => (each.code ? `\`${each.text}\`` : each.text))
            .join('')
            .trim()
        : text,
      raw: shown || null,
    };
  }
  return { text, raw };
}
