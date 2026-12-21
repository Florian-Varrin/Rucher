<script setup lang="ts">
import {
  ACCESSES,
  AGENT_MODES,
  DELIVER_LEVELS,
  DELIVER_TARGETS,
  DELIVERABLES,
  KIND_TARGETS,
  SUPERVISOR_GESTURES,
  THEN_PRIMITIVES,
} from '@rucher/protocol';
import { computed } from 'vue';
import Pills from '../ui/Pills.vue';
import { type KindForm, type KindKey, KIND_KEYS, kindFieldStart } from './draft.ts';

const props = defineProps<{
  form: KindForm;
  // The kind as it resolves now, and the definition each field comes from.
  resolved: Record<string, unknown> | null;
  // What a field starts from once the file sets it and nothing resolves it.
  defaults: Record<string, unknown> | null;
  sources: Record<string, string | null> | null;
  kinds: string[];
}>();
const emit = defineEmits<{ changed: [] }>();

const LABELS: Record<KindKey, string> = {
  abbr: 'Tag',
  mode: 'Mode',
  access: 'Access',
  target: 'Target',
  produces: 'Produces',
  supervisor: 'Supervisor gestures',
  then: 'Then',
  deliver: 'Deliver',
};

function toggle(key: KindKey, on: boolean): void {
  if (on) {
    (props.form as Record<KindKey, unknown>)[key] = kindFieldStart(
      key,
      props.resolved ?? {},
      props.defaults ?? {},
    );
  } else {
    delete props.form[key];
  }
  emit('changed');
}

function inherited(key: KindKey): string {
  const value = props.resolved?.[key];
  if (value === undefined) return 'not set';
  const text = Array.isArray(value)
    ? value.join(', ')
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
  const source = props.sources?.[key];
  return source ? `${text} (from ${source})` : text;
}

const BARE_THEN = THEN_PRIMITIVES.filter((item) => item !== 'promote' && item !== 'spawn');
const thenOptions = computed(() => {
  const options = [...BARE_THEN, ...props.kinds.map((kind) => `promote ${kind}`)] as string[];
  const extra = (props.form.then ?? []).filter((item) => !options.includes(item));
  const spawns = props.kinds.flatMap((kind) => [`spawn ${kind}`, `spawn ${kind} with accepted`]);
  return [...options, ...spawns, ...extra];
});

function setField(key: KindKey, value: string | string[]): void {
  (props.form as Record<KindKey, unknown>)[key] = value;
  emit('changed');
}

function setShape(shape: string | string[]): void {
  producesShape.value = shape as string;
  emit('changed');
}

function setDeliver(key: 'level' | 'target', value: string | string[]): void {
  (props.form.deliver as Record<string, unknown>)[key] = value;
  emit('changed');
}

function setProduced(list: string | string[]): void {
  (props.form.produces as { list: string[] }).list = list as string[];
  emit('changed');
}

const SHAPES = ['fixed', 'declared', 'all'];
const SHAPE_LABELS = { fixed: 'fixed', declared: 'declared among', all: 'declared, any' };
const producesShape = computed({
  get: () => {
    const produces = props.form.produces;
    if (!produces?.declared) return 'fixed';
    return produces.all ? 'all' : 'declared';
  },
  set: (shape: string) => {
    const produces = props.form.produces!;
    produces.declared = shape !== 'fixed';
    produces.all = shape === 'all';
  },
});
</script>

<template>
  <div class="fields" data-testid="kind-form">
    <div v-for="key in KIND_KEYS" :key="key" class="field" :data-testid="`field-${key}`">
      <label class="label">
        <input
          type="checkbox"
          :checked="form[key] !== undefined"
          :aria-label="`Set ${LABELS[key]} in this file`"
          :data-testid="`set-${key}`"
          @change="toggle(key, ($event.target as HTMLInputElement).checked)"
        />
        {{ LABELS[key] }}
      </label>
      <div class="control">
        <p v-if="form[key] === undefined" class="inherited" :data-testid="`inherited-${key}`">
          {{ inherited(key) }}
        </p>

        <input
          v-else-if="key === 'abbr'"
          v-model="form.abbr"
          class="abbr"
          aria-label="Tag"
          data-testid="input-abbr"
          placeholder="2 to 4 letters or digits"
          size="6"
        />

        <Pills
          v-else-if="key === 'mode'"
          :model-value="form.mode"
          label="Mode"
          testid="mode"
          :options="AGENT_MODES"
          @update:model-value="setField('mode', $event)"
        />

        <Pills
          v-else-if="key === 'access' && form.access"
          :model-value="form.access"
          label="Access"
          testid="access"
          multi
          :options="ACCESSES"
          @update:model-value="setField('access', $event)"
        />

        <Pills
          v-else-if="key === 'target'"
          :model-value="form.target"
          label="Target"
          testid="target"
          :options="KIND_TARGETS"
          @update:model-value="setField('target', $event)"
        />

        <template v-else-if="key === 'produces' && form.produces">
          <Pills
            :model-value="producesShape"
            label="Produces shape"
            testid="produces-shape"
            :options="SHAPES"
            :labels="SHAPE_LABELS"
            @update:model-value="setShape"
          />
          <Pills
            v-if="!form.produces.all"
            :model-value="form.produces.list"
            label="Produces"
            testid="produces"
            multi
            :options="DELIVERABLES"
            @update:model-value="setProduced"
          />
        </template>

        <Pills
          v-else-if="key === 'supervisor' && form.supervisor"
          :model-value="form.supervisor"
          label="Supervisor gestures"
          testid="supervisor"
          multi
          ordered
          :options="SUPERVISOR_GESTURES"
          @update:model-value="setField('supervisor', $event)"
        />

        <Pills
          v-else-if="key === 'then'"
          :model-value="form.then"
          label="Then"
          testid="then"
          multi
          ordered
          default-first
          :options="thenOptions"
          @update:model-value="setField('then', $event)"
        />

        <div v-else-if="key === 'deliver' && form.deliver" class="deliver">
          <Pills
            :model-value="form.deliver.level"
            label="Deliver level"
            testid="deliver-level"
            :options="DELIVER_LEVELS"
            @update:model-value="setDeliver('level', $event)"
          />
          <span class="on">on</span>
          <Pills
            :model-value="form.deliver.target"
            label="Deliver target"
            testid="deliver-target"
            :options="DELIVER_TARGETS"
            @update:model-value="setDeliver('target', $event)"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fields {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.field {
  display: grid;
  grid-template-columns: 7.5rem 1fr;
  gap: 12px;
  align-items: start;
}
.label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted, #9c9c96);
  font-size: var(--fs, 12px);
  padding-top: 4px;
}
.control {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.inherited {
  margin: 0;
  padding-top: 4px;
  color: var(--muted-2, #85857f);
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-s, 11px);
}
.deliver {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.on {
  color: var(--muted, #9c9c96);
  font-size: var(--fs-s, 11px);
}
.abbr {
  width: 6rem;
}
</style>
