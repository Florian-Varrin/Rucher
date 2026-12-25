import * as z from 'zod/v4';

export const SPEC_INDEX_VERSION = 1;

export const SPEC_STATUSES = ['draft', 'ready', 'done', 'obsolete'] as const;
export const SpecStatusSchema = z.enum(SPEC_STATUSES);
export type SpecStatus = z.infer<typeof SpecStatusSchema>;

// A map holds one line per entry and section, so no text may break or pad one.
const oneLine = z
  .string()
  .min(1, 'must not be empty')
  .refine((text) => !/[\p{Cc}\u2028\u2029]/u.test(text), 'must be one line')
  .refine((text) => text === text.trim(), 'must not start or end with a space');

const specPath = oneLine.refine(
  (path) =>
    !path.includes('\\') &&
    !/^[a-zA-Z]:/.test(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
  'must be a file path relative to the spec folder, with / and without . or ..',
);

// `#` separates the id from the section title in a reference.
export const SpecIdSchema = oneLine.refine((id) => !id.includes('#'), 'must not contain #');

export const SpecSectionSchema = z.strictObject({
  title: oneLine,
  description: oneLine,
});
export type SpecSection = z.infer<typeof SpecSectionSchema>;

export const SpecEntryFileSchema = z.strictObject({
  path: specPath,
  description: oneLine,
  type: oneLine,
  id: SpecIdSchema.optional(),
  status: SpecStatusSchema.optional(),
  depends: z.array(SpecIdSchema).optional(),
  sections: z.array(SpecSectionSchema).optional(),
});

/** A spec index as its author writes it. */
export const SpecIndexFileSchema = z.strictObject({
  version: z.literal(SPEC_INDEX_VERSION),
  revision: oneLine.optional(),
  entries: z.array(SpecEntryFileSchema),
});
export type SpecIndexFile = z.infer<typeof SpecIndexFileSchema>;

/** A valid index, ids and empty lists filled in, entries in the order written. */
export const SpecIndexSchema = SpecIndexFileSchema.extend({
  entries: z.array(
    SpecEntryFileSchema.extend({
      id: SpecIdSchema,
      depends: z.array(SpecIdSchema),
      sections: z.array(SpecSectionSchema),
    }),
  ),
});
export type SpecIndex = z.infer<typeof SpecIndexSchema>;
export type SpecEntry = SpecIndex['entries'][number];
