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

// A folder may be written with its closing `/`.
const ignoredPath = z
  .string()
  .transform((path) => path.replace(/\/$/, ''))
  .pipe(specPath);

/** A spec index as its author writes it. */
export const SpecIndexFileSchema = z.strictObject({
  version: z.literal(SPEC_INDEX_VERSION),
  revision: oneLine.optional(),
  // Files and folders left out of the index on purpose.
  ignore: z.array(ignoredPath).optional(),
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

const specWorkspace = z.string().min(1);

export const SpecListParamsSchema = z.object({
  workspace: specWorkspace,
  session: z.string().min(1).optional(),
});

export const SpecReaderSchema = z.object({
  session: z.string(),
  agent: z.string().nullable(),
  job: z.string().nullable(),
  revision: z.string().nullable(),
  readAt: z.string(),
});

export const SpecHolderSchema = z.object({
  level: z.enum(['workspace', 'session', 'agent']),
  session: z.string().optional(),
  agent: z.string().optional(),
});
export type SpecHolder = z.infer<typeof SpecHolderSchema>;

/** What a spec-index agent is launched on. */
export const SpecLaunchSchema = z.strictObject({
  folder: z.string().min(1),
  index: z.string().min(1).optional(),
  // Where the folder is attached once accepted: session, workspace or an agent's name.
  attach: z.string().min(1).optional(),
  entries: z.array(z.string().min(1)).optional(),
});
export type SpecLaunch = z.infer<typeof SpecLaunchSchema>;

export const SpecFolderViewSchema = z.object({
  level: z.enum(['workspace', 'session', 'agent']),
  // Every attachment of the folder; `sessionName` is what to show for `session`.
  holders: z.array(SpecHolderSchema.extend({ sessionName: z.string().optional() })),
  path: z.string(),
  indexFile: z.string(),
  problem: z.string().optional(),
  revision: z.string().nullable(),
  entries: z.array(z.object({ id: z.string(), path: z.string(), description: z.string() })),
  // What a session or an agent read and is no longer what it was.
  changed: z.array(
    z.object({
      ref: z.string(),
      entry: z.string(),
      change: z.enum(['modified', 'removed']),
      readers: z.array(SpecReaderSchema),
    }),
  ),
  // Entries whose file changed since their description was written.
  outdated: z.array(z.string()),
  unlisted: z.array(z.string()),
  problems: z.array(z.string()),
  // Set when its index has something to redo.
  regen: SpecLaunchSchema.optional(),
});
export type SpecFolderView = z.infer<typeof SpecFolderViewSchema>;

export const SPEC_LINE_ACTIONS = [
  'moveToSession',
  'moveToWorkspace',
  'detach',
  'reattach',
  'remove',
] as const;
export const SpecLineActionSchema = z.enum(SPEC_LINE_ACTIONS);
export type SpecLineAction = z.infer<typeof SpecLineActionSchema>;

export const SpecPlaceSchema = SpecHolderSchema.extend({
  sessionName: z.string().optional(),
});
export type SpecPlace = z.infer<typeof SpecPlaceSchema>;

export const SpecGroupLineSchema = z.object({
  folder: z.string(),
  indexFile: z.string(),
  name: z.string(),
  place: SpecPlaceSchema,
  actions: z.array(SpecLineActionSchema),
  missing: z.boolean().optional(),
  was: z.string().optional(),
  entries: z
    .array(z.object({ id: z.string(), path: z.string(), description: z.string() }))
    .optional(),
});
export type SpecGroupLine = z.infer<typeof SpecGroupLineSchema>;

export const SpecGroupSchema = z.object({
  id: z.enum(['session', 'workspace', 'sessions', 'detached']),
  lines: z.array(SpecGroupLineSchema),
});
export type SpecGroup = z.infer<typeof SpecGroupSchema>;

export const SpecListResultSchema = z.object({
  folders: z.array(SpecFolderViewSchema),
  groups: z.array(SpecGroupSchema).optional(),
});

export const SpecReadParamsSchema = z.object({
  workspace: specWorkspace,
  folder: z.string().min(1),
  index: z.string().min(1),
  entry: SpecIdSchema,
});

export const SpecReadResultSchema = z.object({
  file: z.string(),
  text: z.string(),
  revision: z.string().nullable(),
});

const specAttachment = z.object({
  workspace: specWorkspace,
  folder: z.string().min(1),
  index: z.string().min(1).optional(),
});

export const SpecAttachParamsSchema = specAttachment.extend({ holder: SpecHolderSchema });
export const SpecDetachParamsSchema = SpecAttachParamsSchema.extend({
  confirm: z.boolean().optional(),
});
export const SpecUndetachParamsSchema = SpecAttachParamsSchema;
export const SpecMoveParamsSchema = specAttachment.extend({
  from: SpecHolderSchema,
  to: SpecHolderSchema,
  confirm: z.boolean().optional(),
});
export const SpecChangeResultSchema = z.object({ folder: z.string() });

export const SpecSummaryParamsSchema = z.object({
  workspace: specWorkspace,
  session: z.string().min(1).optional(),
});
export const SpecSummaryResultSchema = z.object({
  attachedHere: z.number().int().nonnegative(),
  fromWorkspace: z.number().int().nonnegative(),
  detachedFromHere: z.number().int().nonnegative(),
});

export const SpecReattachParamsSchema = specAttachment.extend({
  session: z.string().min(1).optional(),
});
export const SpecReattachResultSchema = z.object({
  folder: z.string(),
  place: SpecPlaceSchema,
});

export const SpecForgetParamsSchema = specAttachment;
export const SpecRestoreParamsSchema = specAttachment;
