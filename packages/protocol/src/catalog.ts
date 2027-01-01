import * as z from 'zod/v4';
import {
  AccessSchema,
  AgentModeSchema,
  DEFINITION_NAME,
  DefinitionLayerSchema,
  KindDefinitionSchema,
  KindDefaultsSchema,
  KindDraftDefinitionSchema,
  KindTargetSchema,
} from './kinds.ts';
import { LevelSchema } from './level.ts';
import { PresetRunObjectSchema } from './preset.ts';
import { OriginalChoiceSchema, RunChoicesSchema } from './settings.ts';

// The kinds a workspace resolves, as `rucher kinds` lists them.
// Without a workspace, the built-in and user layers only.

const workspace = z.string().min(1).optional();
const name = z.string().min(1);
const path = z.string().nullable();

export const DefinitionsParamsSchema = z.object({ workspace });
export const DefinitionParamsSchema = z.object({ workspace, name });

const ChainLinkSchema = z.object({ name, layer: DefinitionLayerSchema, path });

// What the definition's own file sets, before extends, for the editors; null for a built-in.
const DefinitionFileSchema = z
  .object({
    extends: z.string().nullable(),
    fields: z.record(z.string(), z.unknown()),
    body: z.string(),
  })
  .nullable();

// An invalid definition is listed with `valid` false and no resolved fields.
const definitionRow = {
  name,
  layer: DefinitionLayerSchema,
  extends: z.string().nullable(),
  path,
  valid: z.boolean(),
};

export const KindRowSchema = z.object({
  ...definitionRow,
  abbr: z.string().nullable(),
  mode: AgentModeSchema.nullable(),
  access: z.array(AccessSchema).nullable(),
  target: KindTargetSchema.nullable(),
  // A definition of this name in a layer above is invalid, so this one stands in for it.
  problems: z.boolean(),
});
export const KindsListResultSchema = z.object({
  // What an editor starts a field from, whatever the definition.
  defaults: KindDefaultsSchema,
  kinds: z.array(KindRowSchema),
});

const KIND_FIELDS = [
  'abbr',
  'mode',
  'access',
  'target',
  'produces',
  'supervisor',
  'then',
  'contract',
] as const;

const KindSourcesSchema = z.record(z.enum(KIND_FIELDS), z.string().nullable());

export const KindsShowResultSchema = z.object({
  kind: KindDefinitionSchema.nullable(),
  path,
  // The definition first, then each base it extends.
  chain: z.array(ChainLinkSchema),
  // The definition of the chain each field comes from; null when none sets it.
  sources: KindSourcesSchema,
  file: DefinitionFileSchema,
  // The file as written, so an unparsable definition can still be read.
  raw: z.string().nullable().optional(),
  valid: z.boolean().optional(),
  originalChanged: z.boolean().optional(),
  // The layer holding the original text, set when it changed.
  originalLayer: DefinitionLayerSchema.optional(),
  differences: z
    .object({
      before: z.string(),
      after: z.string(),
    })
    .nullable()
    .optional(),
  warnings: z.array(z.string()).optional(),
  choices: RunChoicesSchema.optional(),
  // Set by `kinds.original`.
  undo: z.string().nullable().optional(),
});

// The editors write the user or the workspace layer; built-ins are read-only.
export const EditableLayerSchema = z.enum(['user', 'workspace']);

// What the editor's form holds: the frontmatter without name and extends, and the markdown below it.
export const DefinitionDraftSchema = z.object({
  layer: EditableLayerSchema,
  name: z.string().regex(DEFINITION_NAME, 'lowercase letters, digits and dashes'),
  extends: name.optional(),
  fields: z
    .record(z.string(), z.unknown())
    .refine(
      (fields) => !('name' in fields) && !('extends' in fields),
      'name and extends are params',
    ),
  body: z.string(),
});

// Without a draft, every problem of the layers; with one, those the draft would bring.
export const DefinitionCheckParamsSchema = z.object({
  workspace,
  draft: DefinitionDraftSchema.optional(),
});

export const DefinitionProblemSchema = z.object({
  name: z.string().nullable(),
  layer: DefinitionLayerSchema,
  path,
  message: z.string(),
});
// `resolved` is the draft merged onto its bases as far as they read, even when it has problems:
// a field of the draft that fails its schema is dropped, and a base that is missing or cyclic is
// left out. Fields still missing are absent. It is null only without a draft, or when a
// definition of the same name in a layer above masks the draft.
// `sources` says which definition of the draft's chain each resolved field comes from, as
// `kinds.show` does for a saved one; null with `resolved`.
export const KindsCheckResultSchema = z.object({
  problems: z.array(DefinitionProblemSchema),
  resolved: KindDraftDefinitionSchema.nullable(),
  sources: KindSourcesSchema.nullable(),
  preview: z.string().optional(),
  warnings: z.array(z.string()).optional(),
  choices: RunChoicesSchema.optional(),
});
// Refused with the problems when the draft does not check. `raw` writes the file as typed, so an
// unparsable definition can be fixed in the editor.
export const DefinitionSaveParamsSchema = DefinitionDraftSchema.extend({
  workspace,
  raw: z.string().optional(),
});

// By default the version that masks it under the same name, extending it; with `as`, a copy.
export const DefinitionCustomizeParamsSchema = z.object({
  workspace,
  name,
  layer: EditableLayerSchema,
  as: z.string().regex(DEFINITION_NAME, 'lowercase letters, digits and dashes').optional(),
});

export const DefinitionSaveResultSchema = z.object({
  name,
  layer: EditableLayerSchema,
  path: z.string(),
  created: z.boolean(),
  // Null when no file changed; an older server omits it.
  undo: z.string().nullable().optional(),
});

export const DefinitionDeleteResultSchema = z.object({
  name,
  layer: EditableLayerSchema,
  path: z.string(),
  undo: z.string().nullable().optional(),
});

// The presets a workspace resolves, read afresh; without a workspace, the built-in and user layers.
export const PresetRowSchema = z.object({
  name,
  layer: DefinitionLayerSchema,
  path,
  // False when a definition of this name is wrong: a launch of it is refused.
  valid: z.boolean(),
  kind: z.string().nullable(),
  mode: AgentModeSchema.nullable(),
  run: PresetRunObjectSchema.nullable(),
  // An older server omits it.
  level: LevelSchema.nullable().optional(),
  text: z.string(),
});
const PresetProblemSchema = z.object({
  name: z.string().optional(),
  layer: DefinitionLayerSchema,
  path,
  message: z.string(),
});
export const PresetsListResultSchema = z.object({
  presets: z.array(PresetRowSchema),
  problems: z.array(PresetProblemSchema),
  // Names a command or skill file has too.
  warnings: z.array(PresetProblemSchema),
});

// What presets.list would now answer differs, for a workspace a client has listed.
export const PresetsChangedEventSchema = z.object({ workspace });

const PRESET_FIELDS = ['kind', 'run', 'mode', 'level', 'text'] as const;
const PresetSourcesSchema = z.record(z.enum(PRESET_FIELDS), z.string().nullable());

export const PresetsShowResultSchema = z.object({
  preset: PresetRowSchema.nullable(),
  path,
  chain: z.array(ChainLinkSchema),
  sources: PresetSourcesSchema,
  file: DefinitionFileSchema,
  raw: z.string().nullable().optional(),
  valid: z.boolean().optional(),
  originalChanged: z.boolean().optional(),
  // The layer holding the original text, set when it changed.
  originalLayer: DefinitionLayerSchema.optional(),
  differences: z
    .object({
      before: z.string(),
      after: z.string(),
    })
    .nullable()
    .optional(),
  warnings: z.array(z.string()),
  choices: RunChoicesSchema,
  // Set by `presets.original`.
  undo: z.string().nullable().optional(),
});

export const PresetDraftSchema = DefinitionDraftSchema;

export const PresetsCheckParamsSchema = z.object({
  workspace,
  draft: PresetDraftSchema.optional(),
});
export const PresetsCheckResultSchema = z.object({
  problems: z.array(DefinitionProblemSchema),
  resolved: PresetRowSchema.nullable(),
  sources: PresetSourcesSchema.nullable(),
  preview: z.string(),
  warnings: z.array(z.string()),
  choices: RunChoicesSchema,
});
export const PresetsSaveParamsSchema = PresetDraftSchema.extend({
  workspace,
  raw: z.string().optional(),
});

export const DefinitionRenameParamsSchema = z.object({
  workspace,
  name,
  to: z.string().regex(DEFINITION_NAME, 'lowercase letters, digits and dashes'),
  layer: EditableLayerSchema,
});

export const OriginalChoiceParamsSchema = z.object({
  workspace,
  name,
  choice: OriginalChoiceSchema,
});

export const DefinitionUndoParamsSchema = z.object({ workspace, token: z.string().min(1) });
export const DefinitionUndoResultSchema = z.object({ message: z.string().min(1) });
