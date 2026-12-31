import {
  type Harness,
  type HarnessInfo,
  HarnessCapabilitiesSchema,
  type ModelInfo,
} from '@rucher/protocol';
import { versionWarning } from '@rucher/system';

export interface HarnessState {
  // Undefined until read.
  models?: readonly ModelInfo[] | undefined;
  unusable?: string | undefined;
}

// What a harness can do, as a client reads it.
export function harnessInfo(
  harness: Harness,
  { models, unusable }: HarnessState = {},
): HarnessInfo {
  const warning = harness.binary && versionWarning(harness.binary);
  return {
    id: harness.id,
    capabilities: HarnessCapabilitiesSchema.parse(harness.capabilities),
    ...(models
      ? {
          models: models.map(({ id, label, default: isDefault }) => ({
            id,
            ...(label ? { label } : {}),
            ...(isDefault ? { default: true } : {}),
            efforts: harness.capabilities.effort(id),
          })),
        }
      : {}),
    ...(unusable ? { unusable } : {}),
    ...(warning ? { warning } : {}),
  };
}
