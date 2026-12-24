import * as z from 'zod/v4';
import { EffortSchema } from './effort.ts';
import { AgentModeSchema, DEFINITION_NAME } from './kinds.ts';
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
});
export type PresetFields = z.infer<typeof PresetFieldsSchema>;

// Where each value of a preset launch comes from, in words.
export const LaunchSourcesSchema = z.object({
  mode: z.string(),
  harness: z.string(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
});
export type LaunchSources = z.infer<typeof LaunchSourcesSchema>;

// The preset as an agent was launched with it.
export const PresetSnapshotSchema = z.object({
  name: z.string(),
  layer: z.string(),
  path: z.string().optional(),
  kind: z.string(),
  run: PresetRunObjectSchema.optional(),
  mode: AgentModeSchema.optional(),
  text: z.string(),
  sources: LaunchSourcesSchema,
});
export type PresetSnapshot = z.infer<typeof PresetSnapshotSchema>;
