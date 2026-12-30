// Run by the worker process: no runtime import of a workspace package.
import type { Effort, ModelInfo } from '@rucher/protocol';

interface Param {
  id: string;
  value: string;
}

interface Variant {
  params: Param[];
  isDefault?: boolean;
  isMaxMode?: boolean;
}

// An entry of the account's catalogue, as `Cursor.models.list()` gives it.
export interface CatalogueItem {
  id: string;
  displayName?: string;
  aliases?: string[];
  variants?: Variant[];
}

export interface Selection {
  model: { id: string; params?: Param[] };
  effort?: string;
  window?: number;
}

// Each model names its effort its own way.
const EFFORT_PARAMS = ['effort', 'reasoning_effort', 'reasoning'];
// `none` and `minimal` have no Rucher word, so they are not offered.
const GROK_EFFORTS: Record<string, Effort> = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  'extra-high': 'xhigh',
  xhigh: 'xhigh',
  max: 'max',
};
const ORDER: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const param = (variant: Variant | undefined, ids: string[]) =>
  variant?.params.find((one) => ids.includes(one.id))?.value;

const effortOf = (variant: Variant | undefined) => param(variant, EFFORT_PARAMS);

function windowOf(variant: Variant): number | undefined {
  const match = /^(\d+(?:\.\d+)?)([km])$/i.exec(param(variant, ['context']) ?? '');
  if (!match) return undefined;
  return Number(match[1]) * (match[2]!.toLowerCase() === 'm' ? 1_000_000 : 1000);
}

const notFast = (variant: Variant) => param(variant, ['fast']) !== 'true';

// Among the variants of one effort: never max mode by choice, the smallest context, and the rest as
// close to Grok's default as can be.
function cheapest(variants: Variant[], usual: Variant | undefined): Variant {
  const unlike = (variant: Variant) =>
    variant.params.filter(
      ({ id, value }) =>
        !['fast', 'context', ...EFFORT_PARAMS].includes(id) && param(usual, [id]) !== value,
    ).length;
  return [...variants].sort(
    (a, b) =>
      Number(a.isMaxMode ?? false) - Number(b.isMaxMode ?? false) ||
      (windowOf(a) ?? 0) - (windowOf(b) ?? 0) ||
      unlike(a) - unlike(b),
  )[0]!;
}

// The variant sent: the chosen effort, never Fast. Throws what stops the launch.
export function selectModel(
  catalogue: CatalogueItem[],
  model: string | undefined,
  effort: string | undefined,
): Selection {
  const name = model ?? 'default';
  const item = catalogue.find((one) => one.id === name || one.aliases?.includes(name));
  if (!item) {
    const offered = catalogue.map((one) => one.id).join(', ');
    throw new Error(`Grok has no model "${name}" for this account; it offers: ${offered}`);
  }
  const variants = item.variants ?? [];
  const refused = `${item.id} does not offer the effort "${effort}"`;
  if (variants.length === 0) {
    if (effort) throw new Error(refused);
    return { model: { id: item.id } };
  }
  const slow = variants.filter(notFast);
  if (slow.length === 0) {
    throw new Error(`${item.id} only runs as Fast, which is never chosen for you`);
  }
  const usual = variants.find((variant) => variant.isDefault);
  const wanted = effort ?? effortOf(usual);
  const matching = slow.filter((variant) => {
    const value = effortOf(variant);
    return effort ? GROK_EFFORTS[value ?? ''] === effort : value === wanted;
  });
  if (effort && matching.length === 0) throw new Error(refused);
  const variant = cheapest(matching.length > 0 ? matching : slow, usual);
  const chosen = GROK_EFFORTS[effortOf(variant) ?? ''];
  const window = windowOf(variant);
  return {
    model: { id: item.id, params: variant.params },
    ...(chosen ? { effort: chosen } : {}),
    ...(window ? { window } : {}),
  };
}

export function modelInfos(catalogue: CatalogueItem[]): ModelInfo[] {
  return catalogue.flatMap((item) => {
    const variants = item.variants ?? [];
    const slow = variants.filter(notFast);
    if (variants.length > 0 && slow.length === 0) return [];
    const offered = new Set(slow.map((variant) => GROK_EFFORTS[effortOf(variant) ?? '']));
    const { window } = selectModel([item], item.id, undefined);
    return [
      {
        id: item.id,
        ...(item.displayName ? { label: item.displayName } : {}),
        ...(window ? { contextWindow: window } : {}),
        ...(item.id === 'default' ? { default: true } : {}),
        efforts: ORDER.filter((effort) => offered.has(effort)),
      },
    ];
  });
}
