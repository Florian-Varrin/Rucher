import { reactive } from 'vue';
import type { PendingImage } from './images.ts';

export interface Field {
  text: string;
  images: PendingImage[];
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
      if (shown !== null) kept.set(shown, { text: field.text, images: field.images });
      Object.assign(field, kept.get(key) ?? { text: '', images: [] });
      kept.delete(key);
      shown = key;
    },
    // What left `key`'s field; a text written over it meanwhile stays.
    drop(key: string, text: string, images: readonly string[] = []): void {
      const held = of(key);
      if (!held) return;
      if (held.text === text) held.text = '';
      held.images = held.images.filter((image) => !images.includes(image.id));
    },
  };
}

export type Unsent = ReturnType<typeof createUnsent>;
