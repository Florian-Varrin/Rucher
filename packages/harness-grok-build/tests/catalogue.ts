import type { CatalogueItem } from '../src/models.ts';

const grok = (context: string, effort: string, fast: string, more: object = {}) => ({
  params: [
    { id: 'context', value: context },
    { id: 'reasoning_effort', value: effort },
    { id: 'fast', value: fast },
  ],
  ...more,
});

// As the account gives it: Grok's default variant is Fast, with the long context.
export const catalogue: CatalogueItem[] = [
  { id: 'default', displayName: 'Auto', variants: [{ params: [], isDefault: true }] },
  {
    id: 'grok-4.7',
    displayName: 'Grok 4.7',
    variants: [
      grok('500k', 'high', 'true', { isDefault: true, isMaxMode: true }),
      grok('500k', 'high', 'false', { isMaxMode: true }),
      grok('256k', 'high', 'false'),
      grok('256k', 'low', 'false'),
      grok('256k', 'low', 'true'),
    ],
  },
  {
    id: 'composer-2.5',
    aliases: ['composer'],
    variants: [
      { params: [{ id: 'fast', value: 'true' }], isDefault: true },
      { params: [{ id: 'fast', value: 'false' }] },
    ],
  },
  { id: 'quick', variants: [{ params: [{ id: 'fast', value: 'true' }] }] },
  { id: 'deep', variants: [{ params: [{ id: 'effort', value: 'extra-high' }] }] },
];
