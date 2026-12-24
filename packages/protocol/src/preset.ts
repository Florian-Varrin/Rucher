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
