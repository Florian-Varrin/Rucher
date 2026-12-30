import { EditorView } from '@codemirror/view';
import type { MenuItem } from './menu.ts';

export interface Clipboard {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

export function clipboardOf(platform: { clipboardText?(): Promise<string | null> }): Clipboard {
  return {
    async read() {
      return (await platform.clipboardText?.()) ?? (await navigator.clipboard.readText());
    },
    write: (text) => navigator.clipboard.writeText(text),
  };
}

interface Field {
  hasSelection: boolean;
  readOnly: boolean;
  // What the clipboard is given.
  copy(): string;
  // Over what was selected when the menu opened. A field changed since loses nothing to a cut, and
  // takes a paste at its present selection.
  cut(): void;
  paste(text: string): void;
}

const TEXT_INPUTS = ['text', 'textarea', 'search', 'url', 'tel', 'password'];

function inputField(input: HTMLInputElement): Field {
  const { value } = input;
  const start = input.selectionStart ?? value.length;
  const end = input.selectionEnd ?? start;
  // A password is never copied.
  const selected = input.type === 'password' ? '' : value.slice(start, end);
  const locked = () => input.readOnly || input.disabled;

  function replace(text: string): void {
    // The editing command writes wherever the focus is.
    if (!input.isConnected || locked()) return;
    input.focus();
    if (input.ownerDocument.activeElement !== input) return;
    if (input.value === value) input.setSelectionRange(start, end);
    // The editing command keeps the field's undo history.
    const done = text
      ? input.ownerDocument.execCommand?.('insertText', false, text)
      : input.ownerDocument.execCommand?.('delete');
    if (done) return;
    input.setRangeText(text, input.selectionStart!, input.selectionEnd!, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  return {
    hasSelection: selected !== '',
    readOnly: locked(),
    copy: () => selected,
    cut() {
      if (input.value === value) replace('');
    },
    paste: replace,
  };
}

function editorField(view: EditorView): Field {
  const { state } = view;
  const ranges = state.selection.ranges.filter((range) => !range.empty);

  function replace(text: string, userEvent: string): void {
    if (!view.dom.isConnected || view.state.readOnly) return;
    if (view.state.doc === state.doc) view.dispatch({ selection: state.selection });
    view.dispatch(view.state.replaceSelection(text), { userEvent, scrollIntoView: true });
    view.focus();
  }

  return {
    hasSelection: ranges.length > 0,
    readOnly: state.readOnly,
    // The editor's clipboard filters keep what is not plain text, such as an image.
    copy: () =>
      state
        .facet(EditorView.clipboardOutputFilter)
        .reduce(
          (text, filter) => filter(text, state),
          ranges.map((range) => state.sliceDoc(range.from, range.to)).join(state.lineBreak),
        ),
    cut() {
      if (view.state.doc === state.doc) replace('', 'delete.cut');
    },
    paste(text) {
      const filtered = view.state
        .facet(EditorView.clipboardInputFilter)
        .reduce((raw, filter) => filter(raw, view.state), text);
      replace(filtered, 'input.paste');
    },
  };
}

function fieldAt(target: Element): Field | null {
  const input = target.closest<HTMLInputElement>('input, textarea');
  if (input) return TEXT_INPUTS.includes(input.type) ? inputField(input) : null;
  const editor = target.closest<HTMLElement>('.cm-editor');
  const view = editor && EditorView.findFromDOM(editor);
  return view ? editorField(view) : null;
}

function selectedAt(event: MouseEvent): string {
  const selection = (event.target as Element).ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return '';
  const { clientX: x, clientY: y } = event;
  const hit = [...selection.getRangeAt(0).getClientRects()].some(
    (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
  );
  return hit ? selection.toString() : '';
}

// A field gives Cut, Copy and Paste, selected text gives Copy, anywhere else gives nothing.
export function textItems(
  event: MouseEvent,
  clipboard: Clipboard,
  fail: (error: unknown) => void,
): MenuItem[] {
  const field = fieldAt(event.target as Element);
  const page = field ? '' : selectedAt(event);
  if (!field && !page) return [];
  const act = (run: () => Promise<void>) => () => run().catch(fail);
  const copy: MenuItem = {
    id: 'copy',
    label: 'Copy',
    disabled: field ? !field.hasSelection : false,
    run: act(() => clipboard.write(field ? field.copy() : page)),
  };
  if (!field) return [copy];
  return [
    {
      id: 'cut',
      label: 'Cut',
      disabled: !field.hasSelection || field.readOnly,
      // Nothing is removed unless the clipboard took it.
      run: act(async () => {
        await clipboard.write(field.copy());
        field.cut();
      }),
    },
    copy,
    {
      id: 'paste',
      label: 'Paste',
      disabled: field.readOnly,
      run: act(async () => {
        const text = await clipboard.read();
        if (text) field.paste(text);
      }),
    },
  ];
}
