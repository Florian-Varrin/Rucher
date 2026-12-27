import * as z from 'zod/v4';
import { EffortSchema } from './effort.ts';
import { AgentModeSchema, DEFINITION_NAME } from './kinds.ts';
import { LevelSchema } from './level.ts';
import { HARNESS_IDS, RunPairSchema } from './run.ts';

/** The object form of a preset's `run`, apart from the string one so an error names its key. */
export const PresetRunObjectSchema = z.strictObject({
  harness: z.enum(HARNESS_IDS).optional(),
  model: z.string().min(1).optional(),
  effort: EffortSchema.optional(),
});

/** A preset file's frontmatter without name and extends: every field may come from its base. */
export const PresetFieldsSchema = z.strictObject({
  kind: z.string().regex(DEFINITION_NAME, 'lowercase letters, digits and dashes').optional(),
  run: RunPairSchema.optional(),
  mode: AgentModeSchema.optional(),
  level: LevelSchema.optional(),
});
export type PresetFields = z.infer<typeof PresetFieldsSchema>;

// Why an agent runs on each value, in words.
export const RunSourcesSchema = z.object({
  harness: z.string(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
});
export type RunSources = z.infer<typeof RunSourcesSchema>;

// A preset also says where the mode comes from.
export const LaunchSourcesSchema = RunSourcesSchema.extend({ mode: z.string() });
export type LaunchSources = z.infer<typeof LaunchSourcesSchema>;

// The preset as an agent was launched with it.
export const PresetSnapshotSchema = z.object({
  name: z.string(),
  layer: z.string(),
  path: z.string().optional(),
  kind: z.string(),
  run: PresetRunObjectSchema.optional(),
  mode: AgentModeSchema.optional(),
  level: LevelSchema.optional(),
  text: z.string(),
  sources: LaunchSourcesSchema,
});
export type PresetSnapshot = z.infer<typeof PresetSnapshotSchema>;
