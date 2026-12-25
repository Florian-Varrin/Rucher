import { reactive } from 'vue';
import type { Drafts } from './drafts.ts';
import type { PendingImage } from './images.ts';
import { moved, withoutImages } from './marks.ts';

export interface Field {
  text: string;
  images: PendingImage[];
  // The number of its first mark, 1 when absent.
  first?: number;
}

// One unsent message per conversation: `field` is the one shown, the others wait.
export function createUnsent() {
  const field = reactive<Field>({ text: '', images: [] });
  const kept = new Map<string, Field>();
  let shown: string | null = null;
  const of = (key: string): Field | undefined => (key === shown ? field : kept.get(key));
  return {
    field,
    of,
    // The conversations that hold something.
    written(): [string, Field][] {
      const all: [string, Field][] = [...kept];
      if (shown !== null) all.push([shown, field]);
      return all.filter(([, held]) => held.text.trim() !== '' || held.images.length > 0);
    },
    show(key: string): void {
      if (key === shown) return;
      if (shown !== null) kept.set(shown, { ...field });
      delete field.first;
      Object.assign(field, { text: '', images: [] }, kept.get(key));
      kept.delete(key);
      shown = key;
    },
    // What left `key`'s field; a text written over it meanwhile stays.
    drop(key: string, text: string, images: readonly string[] = [], first = 1): void {
      const held = of(key);
      if (!held) return;
      // It may have been renumbered since it left.
      const now = held.first ?? 1;
      const left = held.text === moved(text, images.length, first, now) ? '' : held.text;
      const rest = withoutImages(left, held.images, images, now);
      held.text = rest.text;
      held.images = rest.images;
    },
  };
}

export type Unsent = ReturnType<typeof createUnsent>;

// Moves every unsent message to the drafts on disk; false when one could not be.
export async function keepAsDrafts(unsent: Unsent, drafts: Drafts): Promise<boolean> {
  let all = true;
  for (const [key, held] of unsent.written()) {
    const { text, first } = held;
    const images = [...held.images];
    const content = { text, images, ...(first === undefined ? {} : { first }) };
    const saved = (await drafts.putBack(key, content)) === 'saved';
    // A negative id is a draft held in memory only.
    if (saved && (drafts.stacks[key]?.at(-1)?.id ?? -1) > 0) {
      const ids = images.map((image) => image.id);
      unsent.drop(key, text, ids, first);
    } else all = false;
  }
  return all;
}
