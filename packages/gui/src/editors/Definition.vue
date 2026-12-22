<script setup lang="ts">
import TextEditor from '../ui/TextEditor.vue';
import {
  DEFINITION_LAYERS,
  DEFINITION_NAME,
  type KindDefinition,
  type KindDraftDefinition,
  type WorkflowDefinition,
  type WorkflowDraftDefinition,
} from '@rucher/protocol';
import { computed, ref, watch } from 'vue';
import {
  ACCESSES,
  AGENT_MODES,
  DELIVERABLES,
  KIND_TARGETS,
  SUPERVISOR_GESTURES,
} from '@rucher/protocol';
import type { EditableLayer } from './draft.ts';
import Pills from '../ui/Pills.vue';
import { chainText } from './chain.ts';
import KindForm from './KindForm.vue';
import type { Editors } from './store.ts';
import StepCards from './StepCards.vue';
import WorkflowForm from './WorkflowForm.vue';

const props = defineProps<{ editors: Editors }>();
const state = props.editors.state;

const noun = computed(() => (state.category === 'kinds' ? 'kind' : 'workflow'));
const shownKind = computed(() =>
  state.shown && 'kind' in state.shown ? (state.shown.kind as KindDefinition) : null,
);
const shownWorkflow = computed(() =>
  state.shown && 'workflow' in state.shown ? (state.shown.workflow as WorkflowDefinition) : null,
);
const layer = computed(() => state.shown?.chain[0]?.layer ?? state.draft?.layer ?? null);
const layers = computed<EditableLayer[]>(() =>
  state.workspace ? ['user', 'workspace'] : ['user'],
);
const names = computed(() => state.rows.map((row) => row.name));

// Personalize: the masking version in a layer above, or a copy under another name in any.
const customizeChoice = ref<boolean | null>(null);
const customizeOpen = computed(() => customizeChoice.value ?? !state.draft);
const copy = ref(false);
const copyName = ref('');
const customizeLayer = ref<EditableLayer>('user');
const maskLayers = computed(() =>
  layers.value.filter(
    (candidate) =>
      layer.value && DEFINITION_LAYERS.indexOf(candidate) > DEFINITION_LAYERS.indexOf(layer.value),
  ),
);
const customizeLayers = computed(() => (copy.value ? layers.value : maskLayers.value));
watch(
  [() => state.shown, maskLayers],
  () => {
    copy.value = maskLayers.value.length === 0;
    copyName.value = '';
    customizeChoice.value = null;
  },
  { immediate: true },
);
watch(
  customizeLayers,
  (options) => {
    if (!options.includes(customizeLayer.value)) customizeLayer.value = options.at(-1) ?? 'user';
  },
  { immediate: true },
);
const copyNameValid = computed(
  () => DEFINITION_NAME.test(copyName.value) && copyName.value !== state.selected,
);

function customize(): void {
  void props.editors.customize(customizeLayer.value, copy.value ? copyName.value : undefined);
}

const nameValid = computed(() => DEFINITION_NAME.test(state.draft?.name ?? ''));

function changed(): void {
  props.editors.changed();
}

const thenText = (items: readonly string[] | undefined): string => items?.join(' | ') ?? '';

const resolvedKind = computed(() =>
  state.category === 'kinds' && state.resolved
    ? (state.resolved as KindDraftDefinition)
    : shownKind.value,
);
const resolvedSteps = computed(() =>
  state.category === 'workflows' && state.resolved
    ? (state.resolved as WorkflowDraftDefinition).steps
    : (shownWorkflow.value?.steps ?? null),
);

// What the kind resolves to as edited, merged by the server.
const view = computed(() => {
  const base = resolvedKind.value;
  return {
    abbr: base?.abbr,
    mode: base?.mode,
    produces: producesText(base?.produces),
    supervisor: base?.supervisor ?? [],
    then: base?.then ?? [],
  };
});

function producesShape(value: KindDefinition['produces'] | undefined): string {
  if (!value || Array.isArray(value)) return 'fixed';
  return value.declared === 'all' ? 'all' : 'declared';
}

function producesList(value: KindDefinition['produces'] | undefined): string[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return value.declared === 'all' ? [] : value.declared;
}

const shownDeliver = computed(
  () => (shownKind.value as { deliver?: { level: string; target: string } } | null)?.deliver,
);

function producesText(value: KindDefinition['produces'] | undefined): string {
  if (!value) return '—';
  if (Array.isArray(value)) return value.join(', ');
  return value.declared === 'all'
    ? 'any, declared by the agent'
    : `declared among ${value.declared.join(', ')}`;
}

const displayName = computed(() => state.draft?.name || state.selected || '');
</script>

<template>
  <section
    class="definition"
    data-testid="definition"
    :aria-label="`${noun} ${state.selected ?? 'draft'}`"
  >
    <div class="main">
      <header v-if="state.selected || state.draft">
        <h3 data-testid="definition-name">
          {{ state.draft?.isNew ? `New ${noun}` : state.selected }}
        </h3>
        <span v-if="layer" class="layer" :data-layer="layer" data-testid="definition-layer">
          {{ layer }}
        </span>
        <span class="spacer" />
        <span v-if="layer === 'built-in'" class="muted">built-in · read-only</span>
        <button
          v-if="state.shown"
          type="button"
          class="primary"
          :aria-expanded="customizeOpen"
          data-testid="customize-toggle"
          @click="customizeChoice = !customizeOpen"
        >
          Customize
        </button>
      </header>
      <code v-if="state.shown?.path" class="path" data-testid="definition-path">
        {{ state.shown.path }}
      </code>

      <form
        v-if="state.shown && customizeOpen"
        class="customize"
        data-testid="customize"
        aria-label="Customize"
        @submit.prevent="customize"
      >
        <label>
          <input
            v-model="copy"
            type="checkbox"
            data-testid="customize-copy"
            :disabled="maskLayers.length === 0"
          />
          copy under another name
        </label>
        <input
          v-if="copy"
          v-model="copyName"
          aria-label="Name of the copy"
          data-testid="customize-name"
          placeholder="new-name"
          :aria-invalid="copyName !== '' && !copyNameValid"
        />
        <label>
          in
          <select
            v-model="customizeLayer"
            aria-label="Customize in layer"
            data-testid="customize-layer"
          >
            <option v-for="option in customizeLayers" :key="option" :value="option">
              {{ option }}
            </option>
          </select>
        </label>
        <button
          type="submit"
          data-testid="customize-submit"
          :disabled="state.busy || (copy && !copyNameValid)"
        >
          Customize
        </button>
        <span class="muted">
          {{
            copy
              ? 'every field set, extending its built-in root'
              : `extends: ${state.selected}, only what changes is written`
          }}
        </span>
      </form>

      <ol
        v-if="state.shown && state.shown.chain.length > 1"
        class="chain"
        aria-label="Extends chain"
        data-testid="chain"
      >
        <li v-for="(link, index) in state.shown.chain" :key="index">
          {{ link.name }} <span class="layer" :data-layer="link.layer">{{ link.layer }}</span>
          <code v-if="link.path" class="path">{{ link.path }}</code>
        </li>
      </ol>

      <p v-if="state.notice" class="notice" role="status" data-testid="notice">
        {{ state.notice }}
      </p>

      <label v-if="state.raw != null && !state.draft" class="block">
        <span class="title">File</span>
        <TextEditor
          v-model="state.raw"
          label="File"
          :rows="16"
          testid="definition-raw"
          @update:model-value="changed()"
        />
      </label>
      <div v-if="state.raw != null && !state.draft" class="actions">
        <button
          type="button"
          class="primary"
          data-testid="draft-save"
          :disabled="state.busy"
          @click="editors.save()"
        >
          Save
        </button>
        <button
          type="button"
          data-testid="draft-delete"
          :disabled="state.busy"
          @click="editors.remove()"
        >
          Delete
        </button>
      </div>

      <!-- Read-only: a built-in. -->
      <template v-if="state.shown && state.shown.valid !== false && !state.draft">
        <template v-if="shownKind">
          <h4>Frontmatter</h4>
          <div class="resolved" data-testid="resolved">
            <span class="key">name</span>
            <span class="value">{{ shownKind.name }}</span>
            <span class="key">abbr</span>
            <span class="value">{{ shownKind.abbr }}</span>
            <span class="key">mode</span>
            <Pills :model-value="shownKind.mode" label="Mode" :options="AGENT_MODES" readonly />
            <span class="key">access</span>
            <Pills
              :model-value="shownKind.access"
              label="Access"
              multi
              :options="ACCESSES"
              readonly
            />
            <span class="key">target</span>
            <Pills
              :model-value="shownKind.target"
              label="Target"
              :options="KIND_TARGETS"
              readonly
            />
            <span class="key">produces</span>
            <div class="stack">
              <Pills
                :model-value="producesShape(shownKind.produces)"
                label="Produces shape"
                :options="['fixed', 'declared', 'all']"
                :labels="{ declared: 'declared among', all: 'declared, any' }"
                readonly
              />
              <Pills
                v-if="producesShape(shownKind.produces) !== 'all'"
                :model-value="producesList(shownKind.produces)"
                label="Produces"
                multi
                :options="DELIVERABLES"
                readonly
              />
            </div>
            <span class="key">supervisor</span>
            <Pills
              :model-value="shownKind.supervisor"
              label="Supervisor gestures"
              multi
              ordered
              :options="SUPERVISOR_GESTURES"
              readonly
            />
            <span class="key">then</span>
            <Pills
              :model-value="shownKind.then"
              label="Then"
              multi
              ordered
              default-first
              :options="shownKind.then ?? []"
              readonly
            />
            <template v-if="shownDeliver">
              <span class="key">deliver</span>
              <span class="value">{{ shownDeliver.level }} on {{ shownDeliver.target }}</span>
            </template>
            <span class="key">file</span>
            <span class="value muted">built-in (read-only)</span>
          </div>
        </template>
        <template v-if="shownWorkflow">
          <p class="chain-line">{{ chainText(shownWorkflow.steps) }}</p>
          <h4>Steps</h4>
          <StepCards
            :steps="shownWorkflow.steps"
            :kinds="state.kindNames"
            :gestures="state.gestures"
          />
        </template>
        <h4>{{ state.category === 'kinds' ? 'Prompt (markdown)' : 'Notes' }}</h4>
        <pre class="prompt" data-testid="resolved-body">{{
          shownKind?.contract ?? shownWorkflow?.notes ?? ''
        }}</pre>
      </template>

      <!-- Editable: a user or workspace file, or a new one. -->
      <form
        v-if="state.draft"
        class="draft"
        data-testid="draft"
        @input="changed"
        @change="changed"
        @submit.prevent="editors.save()"
      >
        <h4>Frontmatter</h4>
        <div class="identity">
          <label class="key" for="draft-name">name</label>
          <input
            id="draft-name"
            v-model="state.draft.name"
            :readonly="!state.draft.isNew"
            data-testid="draft-name"
            :aria-invalid="state.draft.name !== '' && !nameValid"
            required
          />
          <label class="key" for="draft-layer">layer</label>
          <select
            id="draft-layer"
            v-model="state.draft.layer"
            :disabled="!state.draft.isNew"
            data-testid="draft-layer"
          >
            <option v-for="option in layers" :key="option" :value="option">{{ option }}</option>
          </select>
          <label class="key" for="draft-extends">extends</label>
          <input
            id="draft-extends"
            v-model="state.draft.extends"
            list="editor-names"
            data-testid="draft-extends"
            placeholder="(none)"
          />
          <datalist id="editor-names">
            <option v-for="name in names" :key="name" :value="name" />
          </datalist>
        </div>

        <KindForm
          v-if="state.draft.category === 'kinds'"
          :form="state.draft.kind"
          :resolved="resolvedKind as Record<string, unknown> | null"
          :defaults="state.defaults.kinds"
          :sources="state.sources"
          :kinds="state.kindNames"
          @changed="changed"
        />
        <WorkflowForm
          v-else
          :form="state.draft.workflow"
          :kinds="state.kindNames"
          :resolved="resolvedSteps"
          :defaults="state.defaults.workflows"
          :extending="state.draft.extends.trim() !== ''"
          :gestures="state.gestures"
          @changed="changed"
        />

        <label class="block">
          <span class="title">
            {{ state.category === 'kinds' ? 'Prompt (markdown)' : 'Notes (markdown)' }}
          </span>
          <TextEditor
            v-model="state.draft.body"
            :label="state.category === 'kinds' ? 'Prompt (markdown)' : 'Notes (markdown)'"
            :rows="10"
            testid="draft-body"
            :placeholder="state.draft.extends ? 'empty: the base\'s' : ''"
          />
        </label>

        <div class="actions">
          <button
            type="button"
            data-testid="draft-check"
            :disabled="state.busy || !nameValid"
            @click="editors.check()"
          >
            Check
          </button>
          <button
            type="submit"
            class="primary"
            data-testid="draft-save"
            :disabled="state.busy || !nameValid"
          >
            Save
          </button>
          <button
            v-if="!state.draft.isNew"
            type="button"
            data-testid="draft-delete"
            :disabled="state.busy"
            @click="editors.remove()"
          >
            Delete
          </button>
        </div>
      </form>

      <button
        v-if="
          state.shown &&
          state.shown.valid === false &&
          layer &&
          layer !== 'built-in' &&
          !state.draft &&
          state.raw == null
        "
        type="button"
        data-testid="definition-delete"
        :disabled="state.busy"
        @click="editors.remove()"
      >
        Delete
      </button>

      <p v-if="!state.selected && !state.draft" class="muted empty">
        Pick a {{ noun }}, or create one.
      </p>
    </div>

    <aside v-if="state.selected || state.draft" class="side">
      <h4>Check ({{ noun === 'kind' ? 'rucher kinds check' : 'rucher workflows check' }})</h4>
      <div
        v-if="state.problems?.length"
        class="box problems"
        role="alert"
        aria-label="Problems"
        data-testid="problems"
      >
        <ul>
          <li v-for="(problem, index) in state.problems" :key="index">
            <code v-if="problem.path">{{ problem.path }}</code>
            <span v-else>{{ problem.layer }} {{ problem.name }}</span
            >:
            {{ problem.message }}
          </li>
        </ul>
      </div>
      <div v-else-if="state.problems" class="box ok" role="status" data-testid="check-ok">
        No problem
      </div>
      <div v-else class="box muted">
        {{ state.draft ? 'Not checked yet: Check or Save runs it.' : 'Nothing to check.' }}
      </div>

      <template v-if="noun === 'kind' && (shownKind || state.draft)">
        <h4>Rendering in the jobs panel</h4>
        <div class="box mono" data-testid="preview">
          <div>[{{ view.abbr }}] {{ displayName }} · {{ view.mode }} · run from config</div>
          <div v-if="view.supervisor.length" class="accent">
            {{ view.supervisor.join(' · ') }}
          </div>
        </div>
        <h4>Final action</h4>
        <div class="box mono" data-testid="final-action">
          <div>produces: {{ view.produces }}</div>
          <div>supervisor: {{ view.supervisor.join(' → ') || '—' }}</div>
          <div>then: {{ thenText(view.then) || '—' }}</div>
          <div class="muted">always: later · modify · close</div>
        </div>
        <p class="muted small">
          Harness and model come from the config or the launch proposal. A launched agent keeps a
          snapshot of its type.
        </p>
      </template>
    </aside>
  </section>
</template>

<style scoped>
.definition {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 19rem;
  gap: 24px;
  padding: 18px 24px;
  overflow-y: auto;
  min-width: 0;
}
.main,
.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
header {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
}
.spacer {
  flex: 1;
}
h3 {
  margin: 0;
  font-family: var(--mono, ui-monospace, monospace);
  font-size: 18px;
}
h4 {
  margin: 6px 0 0;
  font-size: var(--fs-s, 11px);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted, #9c9c96);
}
.layer {
  font-size: var(--fs-s, 11px);
  font-family: var(--mono, ui-monospace, monospace);
  border: 1px solid var(--border, #2c2e34);
  border-radius: 4px;
  padding: 0 5px;
  color: var(--muted, #9c9c96);
}
.layer[data-layer='user'] {
  border-color: var(--accent, #f59e0b);
  color: var(--accent, #f59e0b);
}
.path {
  font-size: var(--fs-s, 11px);
  color: var(--muted-2, #85857f);
  overflow-wrap: anywhere;
}
.chain {
  margin: 0;
  padding-left: 1.2rem;
  font-size: var(--fs, 12px);
}
.chain-line {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--panel, #17181b);
  border: 1px solid var(--border, #2c2e34);
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-l, 13px);
}
.resolved,
.identity {
  display: grid;
  grid-template-columns: 7.5rem 1fr;
  gap: 10px 12px;
  align-items: center;
}
.key {
  color: var(--muted, #9c9c96);
  font-size: var(--fs, 12px);
}
.value {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-l, 13px);
}
.stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.prompt {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--border, #2c2e34);
  border-radius: 8px;
  background: var(--panel, #17181b);
  color: var(--fg, #e6e6e3);
  white-space: pre-wrap;
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs, 12px);
}
.block :deep(.cm-editor) {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs, 12px);
}
.block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.title {
  font-size: var(--fs-s, 11px);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted, #9c9c96);
}
.customize,
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.customize {
  padding: 10px 12px;
  border: 1px dashed var(--border-strong, #3a3c43);
  border-radius: 8px;
}
.draft {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.primary {
  background: var(--fg, #e6e6e3);
  color: var(--bg, #131417);
  border-color: var(--fg, #e6e6e3);
}
.muted {
  color: var(--muted, #9c9c96);
  font-size: var(--fs, 12px);
}
.small {
  font-size: var(--fs-s, 11px);
  margin: 0;
}
.notice {
  margin: 0;
  color: #4ade80;
  font-size: var(--fs, 12px);
}
.box {
  padding: 10px 12px;
  border: 1px solid var(--border, #2c2e34);
  border-radius: 8px;
  background: var(--panel, #17181b);
  font-size: var(--fs, 12px);
}
.mono {
  font-family: var(--mono, ui-monospace, monospace);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.accent {
  color: var(--accent, #f59e0b);
}
.ok {
  color: var(--fg-2, #c8c8c3);
}
.problems {
  border-color: var(--danger, #f87171);
}
.problems ul {
  margin: 0;
  padding-left: 1rem;
  color: var(--danger, #f87171);
}
[aria-invalid='true'] {
  outline: 1px solid var(--danger, #f87171);
}
.empty {
  margin: 2rem 0;
}
</style>
