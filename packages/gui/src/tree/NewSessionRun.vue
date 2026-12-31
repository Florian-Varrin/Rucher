<script setup lang="ts">
import type { Effort, HarnessId } from '@rucher/protocol';
import { computed, watch } from 'vue';
import type { Desk, SessionRun } from '../desk/store.ts';
import { followChoices, withRun } from './session-choices.ts';

const props = defineProps<{ desk: Desk; workspace: string; disabled: boolean }>();
const run = defineModel<SessionRun>({ required: true });
// The session cannot be created as picked, or not yet.
const held = defineModel<boolean>('held');

const { choices, pending } = followChoices(props.desk, () => props.workspace, run);
const refused = computed(() => choices.value?.harnesses.filter((one) => one.unavailable) ?? []);
const reason = computed(
  () => refused.value.find((one) => one.id === choices.value?.harness)?.unavailable,
);
watch(
  () => pending.value || reason.value !== undefined,
  (value) => (held.value = value),
  { immediate: true },
);
// Kept in the list while the server has not read the harness's models.
const models = computed(() => {
  const offered = choices.value?.models ?? [];
  const { model } = run.value;
  return model && !offered.some((one) => one.id === model)
    ? [{ id: model, label: model }, ...offered]
    : offered;
});

function set(patch: {
  harness?: HarnessId | undefined;
  model?: string | undefined;
  effort?: Effort | undefined;
}): void {
  run.value = withRun(run.value, patch);
}

const picked = (event: Event): string => (event.target as HTMLSelectElement).value;
</script>

<template>
  <div v-if="choices" class="run">
    <label>
      <span>Harness</span>
      <select
        :value="run.harness ?? ''"
        :disabled="disabled"
        data-testid="new-session-harness"
        @change="set({ harness: (picked($event) || undefined) as HarnessId | undefined })"
      >
        <option value="" :disabled="!run.harness && reason !== undefined">
          default{{ run.harness ? '' : ` (${choices.harness})` }}
        </option>
        <option
          v-for="harness in choices.harnesses"
          :key="harness.id"
          :value="harness.id"
          :disabled="harness.unavailable !== undefined"
        >
          {{ harness.id }}
        </option>
      </select>
    </label>
    <p
      v-for="harness in refused"
      :key="harness.id"
      class="why"
      data-testid="new-session-harness-refused"
    >
      no {{ harness.id }}: {{ harness.unavailable }}
    </p>
    <label>
      <span>Model</span>
      <select
        :value="run.model ?? ''"
        :disabled="disabled"
        data-testid="new-session-model"
        @change="set({ model: picked($event) || undefined })"
      >
        <option value="">
          default{{ !run.model && choices.model ? ` (${choices.model})` : '' }}
        </option>
        <option v-for="model in models" :key="model.id" :value="model.id">
          {{ model.label ?? model.id }}
        </option>
      </select>
    </label>
    <label>
      <span>Effort</span>
      <select
        :value="run.effort ?? ''"
        :disabled="disabled"
        data-testid="new-session-effort"
        @change="set({ effort: (picked($event) || undefined) as Effort | undefined })"
      >
        <option value="">
          default{{ !run.effort && choices.effort ? ` (${choices.effort})` : '' }}
        </option>
        <option v-for="effort in choices.efforts" :key="effort" :value="effort">
          {{ effort }}
        </option>
      </select>
    </label>
  </div>
</template>

<style scoped>
.run {
  display: flex;
  flex: 1 0 100%;
  flex-direction: column;
  min-width: 0;
  gap: 4px;
  padding-bottom: 4px;
}
label {
  display: flex;
  align-items: center;
  gap: 8px;
}
label span {
  width: 56px;
  flex: none;
  color: var(--muted);
}
select {
  flex: 1;
  min-width: 0;
  width: 0;
  height: 32px;
  box-sizing: border-box;
  border-radius: 8px;
}
.why {
  margin: 0;
  color: var(--muted);
  font-size: var(--fs-s);
}
</style>
