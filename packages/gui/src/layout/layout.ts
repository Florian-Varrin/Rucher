import { reactive, watch } from 'vue';

export type Side = 'left' | 'right';

export interface Bounds {
  initial: number;
  min: number;
  max: number;
}

export const PANELS: Record<Side, Bounds> = {
  left: { initial: 260, min: 180, max: 480 },
  right: { initial: 340, min: 260, max: 560 },
};

export const STEP = 16;
const KEY = 'rucher.gui.layout';

export type Widths = Record<Side, number>;

export function clamp(side: Side, width: number): number {
  const { min, max } = PANELS[side];
  return Math.round(Math.min(max, Math.max(min, width)));
}

export function readWidths(storage: Pick<Storage, 'getItem'> | undefined): Widths {
  const widths: Widths = { left: PANELS.left.initial, right: PANELS.right.initial };
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? 'null') as Partial<Widths> | null;
    for (const side of ['left', 'right'] as const) {
      const value = saved?.[side];
      if (typeof value === 'number' && Number.isFinite(value)) widths[side] = clamp(side, value);
    }
  } catch {
    // A broken value falls back to the defaults.
  }
  return widths;
}

// The side panels' widths, kept from one opening to the next.
export function createLayout(storage: Storage | undefined = globalThis.localStorage) {
  const widths = reactive(readWidths(storage));
  watch(widths, (value) => storage?.setItem(KEY, JSON.stringify(value)));
  return {
    widths,
    resize(side: Side, width: number) {
      widths[side] = clamp(side, width);
    },
    reset(side: Side) {
      widths[side] = PANELS[side].initial;
    },
  };
}

export type Layout = ReturnType<typeof createLayout>;
