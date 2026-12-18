import * as z from 'zod/v4';
import {
  AccessSchema,
  AgentModeSchema,
  DefinitionLayerSchema,
  KindDefinitionSchema,
  WorkflowDefinitionSchema,
} from './kinds.ts';

// The kinds and workflows a workspace resolves, as `rucher kinds` and `rucher workflows` list them.
// Without a workspace, the built-in and user layers only.

const workspace = z.string().min(1).optional();
const name = z.string().min(1);
const path = z.string().nullable();

export const DefinitionsParamsSchema = z.object({ workspace });
export const DefinitionParamsSchema = z.object({ workspace, name });

const ChainLinkSchema = z.object({ name, layer: DefinitionLayerSchema, path });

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
  // A definition of this name in a layer above is invalid, so this one stands in for it.
  problems: z.boolean(),
});
export const KindsListResultSchema = z.object({ kinds: z.array(KindRowSchema) });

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

export const KindsShowResultSchema = z.object({
  kind: KindDefinitionSchema,
  path,
  // The definition first, then each base it extends.
  chain: z.array(ChainLinkSchema).min(1),
  // The definition of the chain each field comes from; null when none sets it.
  sources: z.record(z.enum(KIND_FIELDS), z.string().nullable()),
});

export const WorkflowRowSchema = z.object({
  ...definitionRow,
  steps: z.array(z.string()).nullable(),
});
export const WorkflowsListResultSchema = z.object({ workflows: z.array(WorkflowRowSchema) });

export const WorkflowsShowResultSchema = z.object({
  workflow: WorkflowDefinitionSchema,
  path,
  chain: z.array(ChainLinkSchema).min(1),
});
