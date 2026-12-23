import { type Harness, type HarnessInfo, HarnessCapabilitiesSchema } from '@rucher/protocol';

// What a harness can do, as a client reads it: the model-dependent `effort` stays out.
export function harnessInfo(harness: Harness): HarnessInfo {
  return { id: harness.id, capabilities: HarnessCapabilitiesSchema.parse(harness.capabilities) };
}
