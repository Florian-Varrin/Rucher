import { history, redo, undo } from '@codemirror/commands';
import { EditorState, type Transaction } from '@codemirror/state';
import { expect, test } from 'vite-plus/test';
import { createImageMarks } from '../src/chat/image-editor.ts';
import type { PendingImage } from '../src/chat/images.ts';
import {
  moved,
  placeMarks,
  remarked,
  stripMarks,
  stripUnheld,
  withoutImages,
} from '../src/chat/marks.ts';
import { createUnsent } from '../src/chat/unsent.ts';

const image = (id: string): PendingImage => ({ id, mediaType: 'image/png', data: id, bytes: 1 });
const [a, b, c] = [image('a'), image('b'), image('c')];

function editor(text: string, images: PendingImage[]) {
  const marks = createImageMarks();
  let state = EditorState.create({
    doc: marks.write({ text, images }),
    extensions: [history(), marks.extension],
  });
  const dispatch = (tr: Transaction) => (state = tr.state);
  return {
    marks,
    get state() {
      return state;
    },
    get read() {
      const { text: read, images: held } = marks.read(state.doc);
      return [read, held.map((each) => each.id).join('')];
    },
    edit(from: number, to: number, insert = '') {
      dispatch(state.update({ changes: { from, to, insert } }));
    },
    undo: () => undo({ state, dispatch }),
    redo: () => redo({ state, dispatch }),
  };
}

test('a mark is one character in the editor, numbered by its place', () => {
  const field = editor('see [Image #1] and [Image #2].', [a, b]);
  expect(field.state.doc.length).toBe('see  and .'.length + 2);
  expect(field.read).toEqual(['see [Image #1] and [Image #2].', 'ab']);
});

test('a deleted mark takes its image, the rest is renumbered, undo brings both back', () => {
  const field = editor('[Image #1] [Image #2] [Image #3]', [a, b, c]);
  field.edit(0, 1);
  expect(field.read).toEqual([' [Image #1] [Image #2]', 'bc']);
  field.undo();
  expect(field.read).toEqual(['[Image #1] [Image #2] [Image #3]', 'abc']);
  field.redo();
  expect(field.read).toEqual([' [Image #1] [Image #2]', 'bc']);
});

test('a mark cut and pasted elsewhere keeps its image and takes the number of its place', () => {
  const field = editor('[Image #1] x [Image #2]', [a, b]);
  const token = field.state.sliceDoc(0, 1);
  field.edit(0, 1);
  field.edit(field.state.doc.length, field.state.doc.length, token);
  expect(field.read).toEqual([' x [Image #1][Image #2]', 'ba']);
});

test('a mark still there is not copied, and typed mark-like text stays plain', () => {
  const field = editor('[Image #1]', [a]);
  field.edit(1, 1, `${field.state.sliceDoc(0, 1)} [Image #7]`);
  expect(field.read).toEqual(['[Image #1] [Image #7]', 'a']);
});

test('an image without a mark gets one, as in a draft kept before marks', () => {
  expect(editor('look', [a, b]).read).toEqual(['look [Image #1] [Image #2]', 'ab']);
  expect(editor('', [a]).read).toEqual(['[Image #1]', 'a']);
  expect(placeMarks('look\n', 1)).toBe('look\n[Image #1]');
});

test('marks follow their images outside the editor', () => {
  expect(withoutImages('[Image #1] x [Image #2]', [a, b], ['a'])).toEqual({
    text: ' x [Image #1]',
    images: [b],
  });
  expect(remarked('[Image #2] then [Image #1], not [Image #9]', [a, b])).toEqual({
    text: '[Image #1] then [Image #2], not [Image #9]',
    images: [b, a],
  });
  expect(remarked('nothing', [a])).toEqual({ text: 'nothing', images: [] });
  expect(stripMarks('plan [Image #1]', 1)).toBe('plan');
  expect(stripUnheld('[Image #2] x [Image #1] [Image #3]', 2)).toBe('x  [Image #3]');
  expect(stripUnheld('x [Image #2]', 2)).toBe('x');
});

test('what leaves the field takes its marks, what stays keeps its own', () => {
  const unsent = createUnsent();
  unsent.show('k');
  Object.assign(unsent.field, { text: '[Image #1] [Image #2] more', images: [a, b] });
  unsent.drop('k', '[Image #1]', ['a']);
  expect(unsent.field).toEqual({ text: ' [Image #1] more', images: [b] });
  unsent.drop('k', ' [Image #1] more');
  expect(unsent.field).toEqual({ text: '[Image #1]', images: [b] });
});

test('marks go on from the number of the conversation, a number typed by hand left alone', () => {
  const marks = createImageMarks();
  const doc = marks.write({ text: 'as in [Image #1]: [Image #3]', images: [a], first: 3 });
  const state = EditorState.create({ doc });
  expect(marks.read(state.doc, 3).text).toBe('as in [Image #1]: [Image #3]');
  expect(marks.read(state.doc, 5).text).toBe('as in [Image #1]: [Image #5]');
  expect(placeMarks('[Image #1]', 2, 4)).toBe('[Image #1] [Image #4] [Image #5]');
  expect(stripMarks('[Image #1] x [Image #4]', 1, 4)).toBe('[Image #1] x');
  expect(stripUnheld('[Image #1] [Image #4]', 1, 4)).toBe('[Image #1]');
  expect(withoutImages('[Image #4] [Image #5]', [a, b], ['a'], 4)).toEqual({
    text: ' [Image #4]',
    images: [b],
  });
  expect(remarked('[Image #5] [Image #4] [Image #1]', [a, b], 4)).toEqual({
    text: '[Image #4] [Image #5] [Image #1]',
    images: [b, a],
  });
  expect(moved('[Image #1] [Image #3]', 1, 3, 6)).toBe('[Image #1] [Image #6]');
});

test('a field renumbered while its message left keeps only what was written since', () => {
  const unsent = createUnsent();
  unsent.show('k');
  Object.assign(unsent.field, { text: '[Image #5] hi', images: [a], first: 5 });
  unsent.drop('k', '[Image #3] hi', ['a'], 3);
  expect(unsent.field).toMatchObject({ text: '', images: [] });
});
