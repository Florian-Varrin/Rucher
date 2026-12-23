import { isolateHistory } from '@codemirror/commands';
import {
  Compartment,
  EditorState,
  type Extension,
  Facet,
  StateEffect,
  StateField,
  type Text,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  showTooltip,
  type Tooltip,
  WidgetType,
} from '@codemirror/view';
import { imageMark, imageRange } from '@rucher/protocol';
import { imageProblem, imageUrl, type PendingImage } from './images.ts';
import { placeMarks, type Written } from './marks.ts';

// In the editor a mark is one private-use character, so it moves, goes and comes back whole, with
// its image. The text outside reads `[Image #N]`, numbered by its place from the facet below.
const FIRST = 0xf600;
const LAST = 0xf6ff;
const TOKEN = /[\uf600-\uf6ff]/g;

// The number of the first mark: images go on from those of the conversation.
const base = Facet.define<number, number>({ combine: (values) => values[0] ?? 1 });

export function createImageMarks() {
  const numbering = new Compartment();
  const images = new Map<string, PendingImage>();
  let next = FIRST;
  let copied: { out: string; raw: string } | null = null;

  function tokenOf(image: PendingImage): string {
    for (const [token, held] of images) if (held.id === image.id) return token;
    const token = String.fromCharCode(next);
    next = next === LAST ? FIRST : next + 1;
    images.set(token, image);
    return token;
  }

  function found(text: string): { at: number; image: PendingImage }[] {
    return [...text.matchAll(TOKEN)].flatMap((match) => {
      const image = images.get(match[0]);
      return image ? [{ at: match.index, image }] : [];
    });
  }

  // The text as the human reads it, numbering the tokens from `first`.
  function readable(text: string, first: number): string {
    let number = first;
    return text.replace(TOKEN, (token) => (images.has(token) ? imageMark(number++) : token));
  }

  function read(doc: Text, first = 1): Written<PendingImage> {
    const text = doc.toString();
    return { text: readable(text, first), images: found(text).map((each) => each.image) };
  }

  function write({ text, images: given, first = 1 }: Written<PendingImage>): string {
    let out = placeMarks(text, given.length, first);
    let at = 0;
    imageRange(given.length, first).forEach((number, index) => {
      const image = given[index]!;
      const mark = imageMark(number);
      const from = out.indexOf(mark, at);
      out = out.slice(0, from) + tokenOf(image) + out.slice(from + mark.length);
      at = from + 1;
    });
    return out;
  }

  class Mark extends WidgetType {
    constructor(
      readonly token: string,
      readonly number: number,
    ) {
      super();
    }
    override eq(other: Mark): boolean {
      return other.token === this.token && other.number === this.number;
    }
    toDOM(view: EditorView): HTMLElement {
      const element = document.createElement('span');
      element.className = 'cm-image-mark';
      element.dataset.testid = 'image-mark';
      element.textContent = imageMark(this.number);
      element.addEventListener('mouseenter', () => {
        view.dispatch({ effects: hover.of(view.posAtDOM(element)) });
      });
      element.addEventListener('mouseleave', () => view.dispatch({ effects: hover.of(null) }));
      return element;
    }
    override ignoreEvent(): boolean {
      return false;
    }
  }

  function decorate(state: EditorState): DecorationSet {
    return Decoration.set(
      found(state.doc.toString()).map(({ at }, index) =>
        Decoration.replace({
          widget: new Mark(state.sliceDoc(at, at + 1), state.facet(base) + index),
        }).range(at, at + 1),
      ),
    );
  }

  const hover = StateEffect.define<number | null>();
  const focus = StateEffect.define<boolean>();

  function preview(state: EditorState, pos: number): Tooltip | null {
    const image = images.get(state.sliceDoc(pos, pos + 1));
    if (!image) return null;
    return {
      pos,
      above: true,
      create: () => {
        const dom = document.createElement('div');
        dom.className = 'cm-image-preview';
        dom.dataset.testid = 'image-preview';
        const picture = dom.appendChild(document.createElement('img'));
        picture.src = imageUrl(image);
        picture.alt = 'attached image';
        return { dom };
      },
    };
  }

  // The mark under the mouse, else the one the cursor touches.
  const previewed = StateField.define<{
    hovered: number | null;
    focused: boolean;
    tooltip: Tooltip | null;
  }>({
    create: () => ({ hovered: null, focused: false, tooltip: null }),
    update(value, tr) {
      let { hovered, focused } = value;
      if (tr.docChanged) hovered = null;
      for (const effect of tr.effects) {
        if (effect.is(hover)) hovered = effect.value;
        if (effect.is(focus)) focused = effect.value;
      }
      const head = tr.state.selection.main.head;
      const near = focused
        ? [head, head - 1].find((pos) => pos >= 0 && images.has(tr.state.sliceDoc(pos, pos + 1)))
        : undefined;
      const pos = hovered ?? near;
      if (pos === undefined) return { hovered, focused, tooltip: null };
      const kept = !tr.docChanged && value.tooltip?.pos === pos;
      return { hovered, focused, tooltip: kept ? value.tooltip : preview(tr.state, pos) };
    },
    provide: (field) => showTooltip.from(field, (value) => value.tooltip),
  });

  // One image, one mark: a copy of a mark still there is dropped, as is one past the limits.
  const guard = EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    const inserted: [number, number][] = [];
    tr.changes.iterChangedRanges((_from, _to, from, to) => inserted.push([from, to]));
    const tokens = [...tr.newDoc.toString().matchAll(TOKEN)].map((match) => ({
      token: match[0],
      at: match.index,
      added: inserted.some(([from, to]) => match.index >= from && match.index < to),
    }));
    const kept = new Map<string, PendingImage>();
    for (const { token, added } of tokens) {
      const image = images.get(token);
      if (!added && image) kept.set(token, image);
    }
    const rejected = tokens.filter(({ token, added }) => {
      if (!added) return false;
      const image = images.get(token);
      if (!image || kept.has(token)) return true;
      if (imageProblem([...kept.values()], { type: image.mediaType, size: image.bytes }))
        return true;
      kept.set(token, image);
      return false;
    });
    if (rejected.length === 0) return tr;
    return [
      tr,
      { changes: rejected.map(({ at }) => ({ from: at, to: at + 1 })), sequential: true },
    ];
  });

  // Outside the editor a copy reads `[Image #N]`; pasted back, it is the image again.
  const clipboard: Extension = [
    EditorView.clipboardOutputFilter.of((raw, state) => {
      const before = found(state.sliceDoc(0, state.selection.main.from)).length;
      copied = { out: readable(raw, state.facet(base) + before), raw };
      return copied.out;
    }),
    EditorView.clipboardInputFilter.of((text) => (copied?.out === text ? copied.raw : text)),
  ];

  const extension: Extension = [
    EditorView.decorations.compute(['doc', base], decorate),
    EditorView.editorAttributes.compute(['doc', 'selection'], (state) => {
      const { head } = state.selection.main;
      return { class: images.has(state.sliceDoc(head, head + 1)) ? 'cm-on-mark' : '' };
    }),
    previewed,
    EditorView.focusChangeEffect.of((_state, focusing) => focus.of(focusing)),
    guard,
    clipboard,
  ];

  return {
    extension: [numbering.of(base.of(1)), extension],
    // The number of the first mark from here on.
    number(view: EditorView, first: number): void {
      if (view.state.facet(base) === first) return;
      view.dispatch({ effects: numbering.reconfigure(base.of(first)) });
    },
    first: (state: EditorState): number => state.facet(base),
    read,
    write,
    readable,
    insert(view: EditorView, image: PendingImage): void {
      view.dispatch(view.state.replaceSelection(tokenOf(image)), {
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
        userEvent: 'input.paste',
      });
    },
  };
}
