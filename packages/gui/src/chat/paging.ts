// The scroll bar of a paged thread spans the whole conversation: what is not loaded is a spacer
// sized from the rows measured so far.
export const DEFAULT_ROW_PX = 40;
export const MIN_CHUNK = 100;
export const MAX_CHUNK = 1000;
const MARGIN_ENTRIES = 50;

// The height of one history entry, measured over what is shown.
export function rowPx(renderedPx: number, loaded: number): number {
  return loaded > 0 && renderedPx > 0 ? renderedPx / loaded : DEFAULT_ROW_PX;
}

export function spacerPx(start: number | null, row: number): number {
  return start ? start * row : 0;
}

// How many entries to ask for: those the reader skipped over by dragging, plus a margin.
export function chunkSize(depthPx: number, row: number): number {
  const wanted = Math.ceil(Math.max(0, depthPx) / row) + MARGIN_ENTRIES;
  return Math.min(MAX_CHUNK, Math.max(MIN_CHUNK, wanted));
}

export interface Box {
  getBoundingClientRect(): { top: number; bottom: number };
  isConnected?: boolean;
}

export interface Scroller extends Box {
  scrollTop: number;
  scrollHeight: number;
}

export interface Anchor {
  element: Box;
  top: number;
  height: number;
}

// The first row the reader sees: what must stay where it is when rows come in above it. A reader
// above every row, in the spacer, has none: the scroll position then holds as it is.
export function takeAnchor(scroller: Scroller, rows: readonly Box[]): Anchor | null {
  const view = scroller.getBoundingClientRect();
  const element = rows.find((row) => {
    const box = row.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom;
  });
  return element
    ? { element, top: element.getBoundingClientRect().top, height: scroller.scrollHeight }
    : null;
}

// WebKit has no `overflow-anchor`: the shift of the anchor row is added to the scroll position by
// hand. A row replaced meanwhile falls back to the growth of the whole content.
export function holdAnchor(scroller: Scroller, anchor: Anchor | null): void {
  if (!anchor) return;
  scroller.scrollTop +=
    anchor.element.isConnected === false
      ? scroller.scrollHeight - anchor.height
      : anchor.element.getBoundingClientRect().top - anchor.top;
}
