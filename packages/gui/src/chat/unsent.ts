import { reactive } from 'vue';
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
