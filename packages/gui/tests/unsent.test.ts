import { expect, test } from 'vite-plus/test';
import type { PendingImage } from '../src/chat/images.ts';
import { createUnsent } from '../src/chat/unsent.ts';

const image: PendingImage = { id: 'i1', mediaType: 'image/png', data: 'AA==', bytes: 1 };

test('each conversation keeps its own unsent text and images', () => {
  const unsent = createUnsent();
  unsent.show('a');
  unsent.field.text = 'for a';
  unsent.field.images = [image];
  unsent.show('b');
  expect(unsent.field).toEqual({ text: '', images: [] });
  unsent.field.text = 'for b';
  unsent.show('a');
  expect(unsent.field).toEqual({ text: 'for a', images: [image] });
});

test('a send that ends after a switch clears what it left, never the shown one', () => {
  const unsent = createUnsent();
  unsent.show('a');
  unsent.field.text = 'sent';
  unsent.field.images = [image];
  unsent.show('b');
  unsent.field.text = 'sent';
  unsent.drop('a', 'sent', ['i1']);
  expect(unsent.field.text).toBe('sent');
  expect(unsent.of('a')).toEqual({ text: '', images: [] });

  unsent.field.text = 'written meanwhile';
  unsent.drop('b', 'sent');
  expect(unsent.field.text).toBe('written meanwhile');
});
