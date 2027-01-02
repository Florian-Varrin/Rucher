import * as z from 'zod/v4';
import { EffortSchema } from './effort.ts';
import { AgentModeSchema } from './kinds.ts';
import { HARNESS_IDS } from './run.ts';
import { ConfigSourceSchema, HarnessChoiceSchema, HarnessModelSchema } from './state.ts';
import { PresetRunObjectSchema } from './preset.ts';

const workspace = z.string().min(1).optional();
const key = z.string().min(1);
const path = z.string().min(1);

export const SETTING_CATEGORIES = [
  'interface',
  'general',
  'agents',
  'presets',
  'harnesses',
  'systemOne',
  'autonomy',
  'context',
  'machine',
  'instructions',
] as const;
export const SettingCategorySchema = z.enum(SETTING_CATEGORIES);
export type SettingCategory = z.infer<typeof SettingCategorySchema>;

export const SETTING_CONTROLS = [
  'switch',
  'list',
  'text',
  'run',
  'chips',
  'triple',
  'key',
  'env',
  'login',
  'records',
] as const;
export const SettingControlSchema = z.enum(SETTING_CONTROLS);
export type SettingControl = z.infer<typeof SettingControlSchema>;

export const SettingValueSchema = z.object({
  value: z.unknown(),
  label: z.string().min(1),
  // Offered only where it is the current value.
  kept: z.boolean().optional(),
});

// Wire form of a run pair in a row and in settings.set: the parsed object, never the short string.
export const SettingRunSchema = PresetRunObjectSchema;
export type SettingRun = z.infer<typeof SettingRunSchema>;

export const RunChoiceHarnessSchema = HarnessChoiceSchema.extend({
  label: z.string().min(1),
  off: z.boolean(),
  models: z.array(
    HarnessModelSchema.extend({
      label: z.string().min(1),
      efforts: z.array(EffortSchema),
    }),
  ),
});

export const RunChoicesSchema = z.object({
  empty: z.object({
    harness: z.string().min(1),
    model: z.string().min(1),
    effort: z.string().min(1),
    start: z.string().min(1).nullable(),
  }),
  harnesses: z.array(RunChoiceHarnessSchema),
  starts: z.array(z.object({ value: AgentModeSchema, label: z.string().min(1) })).nullable(),
});
export type RunChoices = z.infer<typeof RunChoicesSchema>;

export const RoomShareSchema = z.object({
  percent: z.number().int(),
  text: z.string().min(1),
});

// The maximum room as a share of the machine; `custom` false is automatic.
export const SettingRoomSchema = z.object({
  custom: z.boolean(),
  automatic: z.string().min(1),
  choices: z.array(RoomShareSchema),
  current: RoomShareSchema.extend({ note: z.string().nullable() }),
  position: z.number().int(),
});
export type SettingRoom = z.infer<typeof SettingRoomSchema>;

export const SettingColumnSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  control: z.enum(['text', 'list', 'switch']),
  values: z.array(SettingValueSchema).nullable(),
  unit: z.string().nullable(),
  readOnly: z.boolean(),
});
export type SettingColumn = z.infer<typeof SettingColumnSchema>;

export const SettingPartSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});

export const LoginActionSchema = z.object({
  id: z.enum(['login', 'cancel']),
  label: z.string().min(1),
});

export const LOGIN_STATES = ['out', 'wait', 'in', 'expired', 'env'] as const;
export const LoginStateSchema = z.enum(LOGIN_STATES);
export type LoginState = z.infer<typeof LoginStateSchema>;

export const HarnessLoginStatusSchema = z.object({
  harness: z.enum(HARNESS_IDS),
  state: LoginStateSchema,
  variable: z.string().nullable(),
  installed: z.boolean(),
  version: z.string().nullable(),
  error: z.string().nullable(),
  status: z.string().min(1),
  action: LoginActionSchema.nullable(),
});
export type HarnessLoginStatus = z.infer<typeof HarnessLoginStatusSchema>;
export const HarnessLoginParamsSchema = z.object({
  harness: z.enum(HARNESS_IDS),
});
export const HarnessLoginEventSchema = HarnessLoginStatusSchema;

// Key rows: `{ id, set, variable }`. The id is what keys.set and keys.reveal take.
// Env rows: `{ id, variable, found }`. Login rows: the HarnessLoginStatus fields.
// Records rows: an array of objects whose keys are the column ids.
// Written back to a fixed list, an editable cell left out is unchanged.
// A key set to "" is removed. A login error is a short sentence, never SDK output.
export const SettingRowSchema = z.object({
  key,
  label: z.string().min(1),
  explanation: z.string(),
  category: SettingCategorySchema,
  group: z.string().nullable(),
  control: SettingControlSchema,
  values: z.array(SettingValueSchema).nullable(),
  value: z.unknown(),
  source: ConfigSourceSchema,
  default: z.unknown(),
  inherited: z.unknown(),
  version: z.string().nullable(),
  error: z.string().nullable(),
  locked: z.string().nullable(),
  unit: z.string().nullable(),
  placeholder: z.string().nullable(),
  input: z.enum(['text', 'number']).nullable(),
  typed: z.string().nullable(),
  parts: z.array(SettingPartSchema).nullable(),
  columns: z.array(SettingColumnSchema).nullable(),
  // True: a records list with no add and no delete. Null when the row is not records.
  fixed: z.boolean().nullable(),
  choices: RunChoicesSchema.nullable(),
  // Current measure of a machine limit; null when the row has none, and on a sensors list.
  reading: z.string().nullable(),
  sourceText: z.string().min(1),
  changed: z.boolean(),
  reset: z.string().nullable(),
  // Older servers omit it.
  room: SettingRoomSchema.nullable().optional(),
  // The Agents list item this row belongs to: `default`, or a kind name. Older servers omit it.
  item: z.string().min(1).nullable().optional(),
});
export type SettingRow = z.infer<typeof SettingRowSchema>;

export const SettingsFileSchema = z.object({
  path,
  broken: z
    .object({
      message: z.string().min(1),
      line: z.number().int().positive().nullable(),
    })
    .nullable(),
});

export const SettingsCategorySchema = z.object({
  id: SettingCategorySchema,
  label: z.string().min(1),
  global: z.boolean(),
  workspace: z.boolean(),
  applies: z.string().min(1),
  device: z.boolean(),
});

export const SettingsListParamsSchema = z.object({ workspace });
// On a workspace page, `file` is workspace.json and `global` is the global config, so a broken
// global file is still reported. On the global page, `file` is the global config and `global` is null.
export const SettingsListResultSchema = z.object({
  workspace: z.string().nullable(),
  file: SettingsFileSchema,
  global: SettingsFileSchema.nullable(),
  writable: z.boolean(),
  categories: z.array(SettingsCategorySchema),
  settings: z.array(SettingRowSchema),
});

// Text and number: the client sends the text as typed; the server parses it.
// Triple: an object of texts keyed by part id, always with all parts.
// Records: the whole array, cells as typed.
// Run pairs travel as SettingRun. A key or env row carries `id` in its value: that is what
// keys.set and keys.reveal take. An empty key value removes the key.
export const SettingsSetParamsSchema = z.object({
  workspace,
  key,
  value: z.unknown(),
});
export const SettingsResetParamsSchema = z.object({ workspace, key });
export const SettingsUndoParamsSchema = z.object({
  workspace,
  token: z.string().min(1),
});
export const SettingsWriteResultSchema = z.object({
  setting: SettingRowSchema,
  undo: z.string().nullable(),
  message: z.string().min(1),
});

export const SettingsChangedEventSchema = z.object({
  workspace: z.string().nullable(),
});

export const InstructionFileSchema = z.object({
  id: z.string().min(1),
  path,
  label: z.string().min(1),
  editable: z.boolean(),
  group: z.string().min(1),
  note: z.string().nullable(),
  exists: z.boolean(),
});
export const InstructionsListParamsSchema = z.object({ workspace });
export const InstructionsListResultSchema = z.object({
  files: z.array(InstructionFileSchema),
});
export const InstructionsShowParamsSchema = z.object({
  workspace,
  id: z.string().min(1),
});
export const InstructionsShowResultSchema = InstructionFileSchema.extend({
  text: z.string(),
  revision: z.string().min(1),
});
// An unknown id creates the file. `revision` refuses the save when the file moved on.
export const InstructionsSaveParamsSchema = z.object({
  workspace,
  id: z.string().min(1),
  text: z.string(),
  revision: z.string().min(1).optional(),
});
export const InstructionsSaveResultSchema = InstructionFileSchema.extend({
  revision: z.string().min(1),
});
export const InstructionsRenameParamsSchema = z.object({
  workspace,
  id: z.string().min(1),
  to: z.string().min(1),
});
export const InstructionsDeleteParamsSchema = z.object({
  workspace,
  id: z.string().min(1),
});
export const InstructionsChangedEventSchema = z.object({
  workspace: z.string().nullable(),
});

export const KeyIdSchema = z.string().min(1);
export const KeysSetParamsSchema = z.object({
  id: KeyIdSchema,
  value: z.string(),
});
export const KeysSetResultSchema = z.object({
  id: KeyIdSchema,
  set: z.boolean(),
});
export const KeysRevealParamsSchema = z.object({ id: KeyIdSchema });
export const KeysRevealResultSchema = z.object({
  id: KeyIdSchema,
  set: z.boolean(),
  value: z.string().nullable(),
  variable: z.string().nullable(),
});

export const ORIGINAL_CHOICES = ['keep', 'take'] as const;
export const OriginalChoiceSchema = z.enum(ORIGINAL_CHOICES);
