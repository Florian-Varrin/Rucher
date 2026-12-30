import { reactive, watch } from 'vue';

export type Side = 'left' | 'right';

export interface Bounds {
  initial: number;
  min: number;
  max: number;
}

export const PANELS: Record<Side, Bounds> = {
  left: { initial: 244, min: 180, max: 480 },
  right: { initial: 324, min: 260, max: 560 },
};

export const SPECS: Bounds = { initial: 280, min: 120, max: 1200 };

export const STEP = 16;

type DragStyle = Pick<CSSStyleDeclaration, 'userSelect' | 'webkitUserSelect' | 'cursor'>;

export function lockSelection(style: DragStyle, cursor = 'col-resize'): () => void {
  const saved = {
    userSelect: style.userSelect,
    webkitUserSelect: style.webkitUserSelect,
    cursor: style.cursor,
  };
  style.userSelect = 'none';
  style.webkitUserSelect = 'none';
  style.cursor = cursor;
  return () => {
    style.userSelect = saved.userSelect;
    style.webkitUserSelect = saved.webkitUserSelect;
    style.cursor = saved.cursor;
  };
}

const KEY = 'rucher.gui.layout';

export type Widths = Record<Side, number>;

const within = ({ min, max }: Bounds, size: number): number =>
  Math.round(Math.min(max, Math.max(min, size)));

export function clamp(side: Side, width: number): number {
  return within(PANELS[side], width);
}

export function readWidths(storage: Pick<Storage, 'getItem'> | undefined): Widths {
  const widths: Widths = { left: PANELS.left.initial, right: PANELS.right.initial };
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? 'null') as Partial<Widths> | null;
    for (const side of ['left', 'right'] as const) {
      const value = saved?.[side];
      if (typeof value === 'number' && Number.isFinite(value)) {
        widths[side] = clamp(side, value);
      }
    }
  } catch {
    // A broken value falls back to the defaults.
  }
  return widths;
}

export type Hidden = Record<Side, boolean>;

export function readHidden(storage: Pick<Storage, 'getItem'> | undefined): Hidden {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? 'null') as {
      hidden?: Partial<Hidden>;
    } | null;
    return { left: saved?.hidden?.left === true, right: saved?.hidden?.right === true };
  } catch {
    return { left: false, right: false };
  }
}

export interface SpecsPanel {
  height: number;
  folded: boolean;
}

export function readSpecsPanel(storage: Pick<Storage, 'getItem'> | undefined): SpecsPanel {
  const panel = { height: SPECS.initial, folded: false };
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? 'null') as {
      specs?: Partial<SpecsPanel>;
    } | null;
    const height = saved?.specs?.height;
    if (typeof height === 'number' && Number.isFinite(height)) {
      panel.height = within(SPECS, height);
    }
    panel.folded = saved?.specs?.folded === true;
  } catch {
    // A broken value falls back to the defaults.
  }
  return panel;
}

// The panels' sizes and whether they show, kept from one opening to the next.
export function createLayout(storage: Storage | undefined = globalThis.localStorage) {
  const widths = reactive(readWidths(storage));
  const hidden = reactive(readHidden(storage));
  const specs = reactive(readSpecsPanel(storage));
  watch([widths, hidden, specs], () =>
    storage?.setItem(
      KEY,
      JSON.stringify({ ...widths, hidden: { ...hidden }, specs: { ...specs } }),
    ),
  );
  return {
    widths,
    hidden,
    specs,
    resizeSpecs(height: number) {
      specs.height = within(SPECS, height);
    },
    resetSpecs() {
      specs.height = SPECS.initial;
    },
    toggle(side: Side) {
      hidden[side] = !hidden[side];
    },
    resize(side: Side, width: number) {
      widths[side] = clamp(side, width);
    },
    reset(side: Side) {
      widths[side] = PANELS[side].initial;
    },
  };
}

const SHOW_BUTTONS: Record<Side, string> = { left: 'toggle-sessions', right: 'toggle-jobs' };

// Hiding a panel that holds the focus drops it to the page body: it moves out first.
export function leaveSide(
  side: Side,
  page: Pick<Document, 'activeElement' | 'querySelectorAll'>,
): void {
  const all = (testid: string) => [
    ...page.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`),
  ];
  const active = page.activeElement;
  const panel = [...all(`panel-${side}`), ...all(`splitter-${side}`)];
  if (!panel.some((element) => element.contains(active))) return;
  [...all('composer'), ...all(SHOW_BUTTONS[side])]
    .find((element) => element.getClientRects().length > 0)
    ?.focus();
}

export type Layout = ReturnType<typeof createLayout>;
