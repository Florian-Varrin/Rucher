import { reactive, watch } from 'vue';

export type Side = 'left' | 'right';

export interface Bounds {
  initial: number;
  min: number;
  max: number;
}

export type Panels = Record<Side, Bounds>;

export const PANELS: Panels = {
  left: { initial: 260, min: 180, max: 480 },
  right: { initial: 340, min: 260, max: 560 },
};

export const CONFIG_PANELS: Panels = {
  left: { initial: 224, min: 160, max: 400 },
  right: { initial: 304, min: 220, max: 640 },
};

export const STEP = 16;

type DragStyle = Pick<CSSStyleDeclaration, 'userSelect' | 'webkitUserSelect' | 'cursor'>;

export function lockSelection(style: DragStyle): () => void {
  const saved = {
    userSelect: style.userSelect,
    webkitUserSelect: style.webkitUserSelect,
    cursor: style.cursor,
  };
  style.userSelect = 'none';
  style.webkitUserSelect = 'none';
  style.cursor = 'col-resize';
  return () => {
    style.userSelect = saved.userSelect;
    style.webkitUserSelect = saved.webkitUserSelect;
    style.cursor = saved.cursor;
  };
}

const KEY = 'rucher.gui.layout';
export const CONFIG_KEY = 'rucher.gui.config-layout';

export type Widths = Record<Side, number>;

export function clamp(side: Side, width: number, panels: Panels = PANELS): number {
  const { min, max } = panels[side];
  return Math.round(Math.min(max, Math.max(min, width)));
}

export function readWidths(
  storage: Pick<Storage, 'getItem'> | undefined,
  key = KEY,
  panels: Panels = PANELS,
): Widths {
  const widths: Widths = { left: panels.left.initial, right: panels.right.initial };
  try {
    const saved = JSON.parse(storage?.getItem(key) ?? 'null') as Partial<Widths> | null;
    for (const side of ['left', 'right'] as const) {
      const value = saved?.[side];
      if (typeof value === 'number' && Number.isFinite(value)) {
        widths[side] = clamp(side, value, panels);
      }
    }
  } catch {
    // A broken value falls back to the defaults.
  }
  return widths;
}

// The side panels' widths, kept from one opening to the next.
export function createLayout(
  storage: Storage | undefined = globalThis.localStorage,
  key = KEY,
  panels: Panels = PANELS,
) {
  const widths = reactive(readWidths(storage, key, panels));
  watch(widths, (value) => storage?.setItem(key, JSON.stringify(value)));
  return {
    widths,
    panels,
    resize(side: Side, width: number) {
      widths[side] = clamp(side, width, panels);
    },
    reset(side: Side) {
      widths[side] = panels[side].initial;
    },
  };
}

export type Layout = ReturnType<typeof createLayout>;
