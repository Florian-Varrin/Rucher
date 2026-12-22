<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { type AttachmentInput, EFFORTS } from '@rucher/protocol';
import type { Chat } from '../chat/store.ts';
import type { Desk } from '../desk/store.ts';
import { spawnAgent } from '../desk/actions.ts';
import { treeOf } from '../tree/tree.ts';
import TextEditor from '../ui/TextEditor.vue';
import { newDocAttachments, routeDrop } from '../platform/native-files.ts';
import { carriesFiles, droppedPaths } from '../references/paths.ts';
import {
  attachmentKey,
  launchOptions,
  modelChoices,
  moveActive,
  sameChain,
  summaryLine,
  targetOptions,
  thenChoices,
} from './launch.ts';
import type { Launcher } from './store.ts';

const props = defineProps<{ desk: Desk; chat: Chat; launcher: Launcher }>();
const state = props.launcher.state;
const form = state.form;

const current = computed(() => {
  const selected = props.desk.state.selected;
  for (const workspace of treeOf(props.desk.state)) {
    const session = workspace.sessions.find((item) => item.id === selected?.session);
    if (session) return { workspace: workspace.name || null, session };
  }
  return null;
});
// Agents run in a server session only.
const canLaunch = computed(
  () => current.value?.session.served === true && props.desk.state.connection === 'open',
);

const dialog = ref<HTMLDialogElement | null>(null);
const instruction = ref<InstanceType<typeof TextEditor> | null>(null);
const launchButton = ref<HTMLButtonElement | null>(null);
const firstOption = ref<HTMLInputElement | null>(null);
const docInput = ref<HTMLInputElement | null>(null);
const docPath = ref('');
const query = ref('');
const active = ref(-1);

const suggestion = computed(() => state.suggestion);
const cold = computed(() => suggestion.value?.mode === 'cold');
const needsRepo = computed(() => (suggestion.value?.repos.length ?? 0) > 1);
const showTarget = computed(() => (suggestion.value?.targets.length ?? 0) > 0 || !!form.target);
const targets = computed(() => targetOptions(suggestion.value, form.target));
const chains = computed(() => thenChoices(suggestion.value, form.then));
const thenIndex = computed(() =>
  chains.value.findIndex((chain) => sameChain(chain.then, form.then)),
);
const summary = computed(() => (suggestion.value ? summaryLine(form, suggestion.value) : null));
const problem = computed(() => props.launcher.problem());
const requesting = computed(() => state.step === 'request');
const canBack = computed(
  () => state.proposal === null && form.workflowRun === null && form.target === null,
);
const sessionTitle = computed(
  () =>
    treeOf(props.desk.state)
      .flatMap((workspace) => workspace.sessions)
      .find((session) => session.id === state.session)?.title ?? '',
);

const groups = computed(() => launchOptions(state.kinds, state.workflows, query.value));
const flat = computed(() => groups.value.flatMap((group) => group.options));
const models = computed(() => modelChoices(suggestion.value, form.model));

const options = computed(() => {
  const view = treeOf(props.desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((session) => session.id === state.session)?.view;
  return (view?.attachable ?? []).map((option) => ({
    ...option,
    key: attachmentKey(option.attachment),
  }));
});
const docs = computed(() =>
  form.attachments.flatMap((attachment) => (attachment.type === 'doc' ? [attachment.path] : [])),
);
const attachedLabels = computed(() =>
  form.attachments.map((attachment) => attachmentKey(attachment)),
);

async function focusStep(): Promise<void> {
  await nextTick();
  if (requesting.value) instruction.value?.focus();
  else if (launchButton.value && !launchButton.value.disabled) launchButton.value.focus();
  else dialog.value?.focus();
}

watch(
  () => state.session,
  async (session) => {
    if (session && !dialog.value?.open) {
      query.value = '';
      active.value = -1;
      dialog.value?.showModal();
      await focusStep();
    } else if (!session && dialog.value?.open) {
      dialog.value.close();
    }
  },
);
watch(() => state.step, focusStep);
watch(
  () => state.suggestion,
  () => {
    const at = document.activeElement;
    if (!requesting.value && dialog.value?.open && (at === document.body || at === dialog.value)) {
      void focusStep();
    }
  },
);
watch(query, () => (active.value = flat.value.length > 0 ? 0 : -1));

async function open(): Promise<void> {
  if (!current.value || !canLaunch.value) return;
  await spawnAgent(props.desk, props.launcher, current.value.session.id, {});
}

function attached(key: string): boolean {
  return form.attachments.some((attachment) => attachmentKey(attachment) === key);
}

function toggle(attachment: AttachmentInput): void {
  const key = attachmentKey(attachment);
  form.attachments = attached(key)
    ? form.attachments.filter((item) => attachmentKey(item) !== key)
    : [...form.attachments, attachment];
  props.launcher.changed();
}

function setThen(index: number): void {
  form.then = index < 0 ? null : (chains.value[index]?.then ?? null);
  props.launcher.changed();
}

function addDoc(): void {
  const path = docPath.value.trim();
  if (!path) return;
  docPath.value = '';
  if (!attached(`doc:${path}`)) toggle({ type: 'doc', path });
}

// The desktop shell gives a drop's paths itself; an open proposal takes them, not the session.
onUnmounted(
  props.desk.platform.onDrop?.((paths) => {
    const added = newDocAttachments(routeDrop(paths, !!state.session).proposal, form.attachments);
    if (added.length === 0) return;
    form.attachments = [...form.attachments, ...added];
    props.launcher.changed();
  }) ?? (() => {}),
);

// A drop on the proposal attaches to this agent, not to the session.
function over(event: DragEvent): void {
  if (carriesFiles(event.dataTransfer)) event.preventDefault();
}

function drop(event: DragEvent): void {
  if (!event.dataTransfer) return;
  event.preventDefault();
  const { paths, unnamed } = droppedPaths(event.dataTransfer);
  for (const path of paths) if (!attached(`doc:${path}`)) toggle({ type: 'doc', path });
  if (paths.length === 0 && unnamed > 0) {
    state.error = 'The browser gives no path for a dropped file: type its absolute path.';
  }
}

async function launch(): Promise<void> {
  const session = state.session;
  const result = await props.launcher.launch();
  if (result && session) props.desk.select({ session, agent: result.agent.name });
}

async function requestProposal(): Promise<void> {
  const session = state.session;
  const proposal = await props.launcher.ask();
  if (proposal !== null && session) props.desk.select({ session, agent: null });
}

function submit(): void {
  void (requesting.value ? requestProposal() : launch());
}

async function dismiss(): Promise<void> {
  await props.launcher.dismiss();
}

async function edit(): Promise<void> {
  state.editing = !state.editing;
  if (!state.editing) return;
  await nextTick();
  firstOption.value?.focus();
}

function layerMark(layer: string): string {
  return `·${layer === 'user' ? 'u' : layer === 'workspace' ? 'w' : layer.charAt(0)}`;
}

const pickedSteps = computed(() => {
  const row = state.workflows.find((item) => item.name === form.pick);
  return row ? (row.steps ?? []).join(' › ') : '';
});

function pick(name: string): void {
  form.pick = form.pick === name ? '' : name;
}

function filterKey(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    active.value = moveActive(active.value, event.key === 'ArrowDown' ? 1 : -1, flat.value.length);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const option = flat.value[active.value];
    if (option) pick(option.name);
  } else if (event.key === 'Backspace' && query.value === '' && form.pick) {
    event.preventDefault();
    form.pick = '';
  }
}

defineExpose({ open });

function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && !['checkbox', 'radio'].includes(target.type)) ||
    (target instanceof HTMLElement && target.closest('.cm-editor') !== null)
  );
}

function key(event: KeyboardEvent): void {
  if (event.isComposing || event.defaultPrevented) return;
  const target = event.target;
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    submit();
  } else if (event.key === 'Enter' && target === docInput.value) {
    event.preventDefault();
    addDoc();
  } else if (event.key === 'Enter' && typing(target) && target instanceof HTMLElement) {
    if (target instanceof HTMLInputElement && !requesting.value) {
      event.preventDefault();
      void launch();
    }
  } else if (
    event.key === 'Enter' &&
    !requesting.value &&
    !(target instanceof HTMLButtonElement) &&
    !(target instanceof HTMLSelectElement)
  ) {
    event.preventDefault();
    void launch();
  } else if (event.key === 'e' && !requesting.value && !state.editing && !typing(target)) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    void edit();
  }
}
</script>

<template>
  <button
    type="button"
    class="open"
    data-testid="launch-open"
    aria-haspopup="dialog"
    aria-keyshortcuts="Alt+L"
    :disabled="!canLaunch"
    :title="canLaunch ? undefined : 'Agents run in a server session'"
    @click="open"
  >
    + launch
  </button>
  <dialog
    ref="dialog"
    class="proposal"
    tabindex="-1"
    aria-labelledby="launch-title"
    data-testid="launch-proposal"
    @close="launcher.close()"
    @dragover="over"
    @drop="drop"
    @keydown="key"
  >
    <form v-if="state.session" @submit.prevent="submit">
      <h2 id="launch-title">
        {{ requesting ? 'Launch' : 'Launch proposal' }}
        <span class="muted">› {{ sessionTitle }}</span>
      </h2>
      <p v-if="state.proposalProblem" class="muted" data-testid="launch-proposal-reason">
        {{ state.proposalProblem }}
      </p>

      <template v-if="requesting">
        <TextEditor
          ref="instruction"
          v-model="form.task"
          label="Instruction"
          testid="launch-task"
          placeholder="What to launch: the main prepares the proposal"
          :rows="5"
          @submit="submit"
        />

        <div class="selector" data-testid="launch-selector">
          <div class="picked">
            <span class="muted">Agent or workflow</span>
            <button
              v-if="form.pick"
              type="button"
              class="pill picked-pill"
              aria-label="Clear the pick"
              data-testid="launch-picked"
              @click="form.pick = ''"
            >
              {{ form.pick }} ×
            </button>
            <span v-else class="muted">none: the main chooses</span>
          </div>
          <input
            v-model="query"
            class="filter"
            role="combobox"
            aria-label="Filter the agents and workflows"
            aria-controls="launch-list"
            aria-expanded="true"
            :aria-activedescendant="
              active >= 0 ? `launch-option-${flat[active]?.group}-${flat[active]?.name}` : undefined
            "
            data-testid="launch-filter"
            placeholder="filter"
            @keydown="filterKey"
          />
          <div id="launch-list" role="listbox" aria-label="Agents and workflows" class="list">
            <template v-for="group in groups" :key="group.group">
              <div class="group" role="presentation">{{ group.group }}</div>
              <div
                v-for="option in group.options"
                :id="`launch-option-${group.group}-${option.name}`"
                :key="`${group.group}-${option.name}`"
                role="option"
                class="option"
                :aria-selected="form.pick === option.name"
                :class="{
                  active:
                    flat[active]?.name === option.name && flat[active]?.group === option.group,
                }"
                :title="option.hint || (option.layer === 'built-in' ? undefined : option.layer)"
                :data-testid="`launch-kind-${option.name}`"
                @click="pick(option.name)"
              >
                {{ option.name
                }}<small v-if="option.layer !== 'built-in'" class="layer">{{
                  layerMark(option.layer)
                }}</small>
                <small v-if="option.hint" class="muted hint-steps">{{ option.hint }}</small>
              </div>
            </template>
            <p v-if="groups.length === 0" class="muted">no match</p>
          </div>
        </div>
        <p v-if="pickedSteps" class="muted steps" data-testid="launch-steps">{{ pickedSteps }}</p>
      </template>

      <template v-else>
        <TextEditor
          :model-value="form.task"
          label="Task"
          testid="launch-proposal-task"
          placeholder="What this agent does"
          :rows="3"
          @update:model-value="launcher.setTask"
          @submit="submit"
        />
        <label v-if="showTarget" class="field">
          <span>Target</span>
          <select
            :value="form.target ?? ''"
            data-testid="launch-target"
            @change="
              ((form.target = ($event.target as HTMLSelectElement).value || null),
              launcher.changed())
            "
          >
            <option value="">none</option>
            <option v-for="name in targets" :key="name" :value="name">{{ name }}</option>
          </select>
        </label>
        <label v-if="chains.length > 0" class="field">
          <span>Then</span>
          <select
            :value="thenIndex"
            data-testid="launch-then"
            @change="setThen(Number(($event.target as HTMLSelectElement).value))"
          >
            <option :value="-1">none</option>
            <option v-for="(chain, index) in chains" :key="chain.label" :value="index">
              {{ chain.label }}
            </option>
          </select>
        </label>
        <p v-if="summary" class="summary" data-testid="launch-summary">
          <code>{{ summary }}</code>
        </p>
        <p class="label-line" data-testid="launch-label">{{ form.label }}</p>
        <p v-if="suggestion?.suggestCold && !cold" class="hint" data-testid="launch-suggest-cold">
          The main's context is above {{ suggestion.mainContext?.coldAbove }} tokens: cold is
          suggested.
        </p>
        <p
          v-if="attachedLabels.length > 0 && !state.editing"
          class="muted"
          data-testid="launch-attached"
        >
          Attached: {{ attachedLabels.join(', ') }}
        </p>
        <pre v-if="cold && !state.editing" class="mission-view" data-testid="launch-mission-view">{{
          form.mission
        }}</pre>

        <button
          type="button"
          class="fold"
          data-testid="launch-edit"
          aria-keyshortcuts="e"
          :aria-expanded="state.editing"
          @click="edit"
        >
          {{ state.editing ? '▾' : '▸' }} edit <kbd>e</kbd>
        </button>

        <fieldset v-if="state.editing" class="options" data-testid="launch-options">
          <legend>Edit</legend>
          <label class="field">
            <span>Task label</span>
            <input
              ref="firstOption"
              :value="form.label"
              data-testid="launch-label-input"
              @input="launcher.setLabel(($event.target as HTMLInputElement).value)"
            />
          </label>
          <label class="field">
            <span>Name</span>
            <input
              :value="form.name"
              data-testid="launch-name"
              @input="launcher.setName(($event.target as HTMLInputElement).value)"
            />
          </label>
          <div class="field" role="radiogroup" aria-label="Context">
            <span>Context</span>
            <label v-for="mode in ['fork', 'cold'] as const" :key="mode" class="inline">
              <input
                type="radio"
                name="launch-mode"
                :value="mode"
                :checked="suggestion?.mode === mode"
                :disabled="mode === 'fork' && suggestion?.forkUnavailable !== null"
                :data-testid="`launch-mode-${mode}`"
                @change="((form.mode = mode), launcher.changed())"
              />
              {{ mode }}
            </label>
            <span v-if="suggestion?.forkUnavailable" class="muted"
              >no fork: {{ suggestion.forkUnavailable }}</span
            >
          </div>
          <label class="field">
            <span>Harness</span>
            <select
              v-model="form.harness"
              data-testid="launch-harness"
              @change="launcher.changed()"
            >
              <option :value="null">default ({{ suggestion?.harness }})</option>
              <option v-for="id in desk.state.harnesses" :key="id" :value="id">{{ id }}</option>
            </select>
          </label>
          <label class="field">
            <span>Model</span>
            <select v-model="form.model" data-testid="launch-model" @change="launcher.changed()">
              <option value="">default ({{ suggestion?.runSource ?? 'the harness' }})</option>
              <option v-for="model in models" :key="model.id" :value="model.id">
                {{ model.label }}
              </option>
            </select>
          </label>
          <label class="field">
            <span>Effort</span>
            <select v-model="form.effort" data-testid="launch-effort" @change="launcher.changed()">
              <option :value="null">default</option>
              <option v-for="effort in EFFORTS" :key="effort" :value="effort">{{ effort }}</option>
            </select>
          </label>
          <div v-if="cold" class="field mission">
            <span>Mission</span>
            <TextEditor
              :model-value="form.mission"
              label="Mission"
              testid="launch-mission"
              :rows="6"
              @update:model-value="launcher.setMission"
              @submit="submit"
            />
          </div>
        </fieldset>

        <label v-if="needsRepo" class="field">
          <span>Repo</span>
          <select v-model="form.repo" data-testid="launch-repo" @change="launcher.changed()">
            <option :value="null" disabled>Pick the repo of its worktree</option>
            <option v-for="repo in suggestion?.repos ?? []" :key="repo" :value="repo">
              {{ repo }}
            </option>
          </select>
        </label>
      </template>

      <fieldset
        v-if="requesting || state.editing"
        class="attachments"
        data-testid="launch-attachments"
      >
        <legend>Attachments</legend>
        <label v-for="option in options" :key="option.key" class="inline">
          <input
            type="checkbox"
            :checked="attached(option.key)"
            :data-testid="`launch-attach-${option.key}`"
            @change="toggle(option.attachment)"
          />
          {{ option.label }}
        </label>
        <ul v-if="docs.length > 0" class="docs">
          <li v-for="path in docs" :key="path">
            <code>{{ path }}</code>
            <button
              type="button"
              class="link"
              :aria-label="`Remove ${path}`"
              @click="toggle({ type: 'doc', path })"
            >
              remove
            </button>
          </li>
        </ul>
        <div class="doc">
          <input
            ref="docInput"
            v-model="docPath"
            data-testid="launch-doc"
            aria-label="Absolute path of a markdown document to attach"
            placeholder="/absolute/path/to/spec.md"
          />
          <button type="button" data-testid="launch-doc-add" @click="addDoc">Attach</button>
        </div>
      </fieldset>

      <p v-if="state.error" class="error" role="alert" data-testid="launch-error">
        {{ state.error }}
      </p>
      <p
        v-else-if="!requesting && problem"
        class="muted"
        role="status"
        data-testid="launch-problem"
      >
        {{ problem }}
      </p>

      <div class="buttons">
        <button type="button" data-testid="launch-cancel" @click="launcher.close()">
          Cancel <kbd>esc</kbd>
        </button>
        <template v-if="requesting">
          <button
            type="button"
            data-testid="launch-direct"
            :disabled="!form.pick || !form.task.trim() || state.busy"
            :title="
              form.pick ? 'Show the proposal now, without the main' : 'Pick an agent or a workflow'
            "
            @click="launcher.direct()"
          >
            Launch direct
          </button>
          <button
            type="submit"
            class="primary"
            data-testid="launch-ask-main"
            title="The main prepares the launch proposal"
            :disabled="!form.task.trim() || state.busy"
          >
            Ask the main <kbd>ctrl+⏎</kbd>
          </button>
        </template>
        <template v-else>
          <button v-if="canBack" type="button" data-testid="launch-back" @click="launcher.back()">
            Back
          </button>
          <button
            v-if="state.proposal !== null"
            type="button"
            data-testid="launch-dismiss"
            @click="dismiss"
          >
            Dismiss
          </button>
          <button
            ref="launchButton"
            type="submit"
            class="primary"
            data-testid="launch-submit"
            :disabled="problem !== null || state.busy"
          >
            Launch <kbd>⏎</kbd>
          </button>
        </template>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.open {
  border: 1px solid var(--border-strong, #3a3c43);
  background: var(--panel-2, #1c1d21);
  color: var(--fg-2, #e6e6e3);
  font-family: var(--mono, ui-monospace, monospace);
  border-radius: 4px;
  padding: 0.15rem 0.6rem;
  font-size: var(--fs-s, 11px);
  cursor: pointer;
}
.open:disabled {
  opacity: 0.5;
  cursor: default;
}
.proposal {
  width: min(42rem, 92vw);
  max-height: 90vh;
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 8px;
  background: var(--panel, #17181b);
  color: var(--fg-2, #e6e6e3);
  font-family: var(--sans, Inter, system-ui, sans-serif);
  font-size: var(--fs, 12px);
  padding: 1rem 1.2rem;
}
.proposal::backdrop {
  background: rgb(0 0 0 / 0.6);
}
form {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
h2 {
  margin: 0;
  font-size: var(--fs-l, 13px);
  font-weight: 600;
}
.muted {
  color: var(--muted-2, #9c9c96);
  font-weight: normal;
}
.pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.layer {
  margin-left: 0.15rem;
  opacity: 0.6;
}
.steps {
  margin: 0;
  font-family: var(--mono, ui-monospace, monospace);
}
.sep {
  width: 1px;
  height: 1rem;
  background: var(--border-strong, #3a3c43);
  margin: 0 0.2rem;
}
.pill {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-s, 11px);
  color: var(--muted-2, #9c9c96);
  background: transparent;
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 999px;
  padding: 0.1rem 0.6rem;
  cursor: pointer;
}
.pill[aria-pressed='true'] {
  color: var(--accent, #f59e0b);
  border-color: var(--accent, #f59e0b);
  background: rgb(245 158 11 / 0.12);
}
.selector {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.picked {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.picked-pill {
  color: var(--accent, #f59e0b);
  border-color: var(--accent, #f59e0b);
}
.filter {
  font: inherit;
  color: inherit;
  background: var(--panel-2, #1c1d21);
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  padding: 0.3rem 0.5rem;
}
.list {
  max-height: 11rem;
  overflow-y: auto;
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  padding: 0.2rem;
}
.group {
  padding: 0.2rem 0.4rem;
  color: var(--muted-2, #9c9c96);
  font-size: var(--fs-s, 11px);
  text-transform: uppercase;
}
.option {
  padding: 0.2rem 0.5rem;
  border-radius: 4px;
  cursor: pointer;
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-s, 11px);
}
.option.active {
  background: var(--panel-2, #1c1d21);
}
.option[aria-selected='true'] {
  color: var(--accent, #f59e0b);
}
.hint-steps {
  margin-left: 0.5rem;
}
.label-line {
  margin: 0;
  font-size: var(--fs-l, 13px);
}
.mission-view {
  margin: 0;
  max-height: 12rem;
  overflow: auto;
  white-space: pre-wrap;
  font: inherit;
  color: var(--fg-2, #e6e6e3);
  background: var(--bg, #131417);
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  padding: 0.4rem 0.6rem;
}
.fold {
  align-self: flex-start;
  border: none;
  background: none;
  color: var(--muted-2, #9c9c96);
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-s, 11px);
  padding: 0;
  cursor: pointer;
}
.field {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.field > span:first-child {
  flex: none;
  width: 8.5rem;
  color: var(--muted-2, #9c9c96);
}
.field input:not([type]),
.field select,
.field textarea,
.doc input {
  flex: 1;
  min-width: 0;
  font: inherit;
  color: inherit;
  background: var(--panel-2, #1c1d21);
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  padding: 0.3rem 0.5rem;
}
.mission {
  align-items: flex-start;
}
.mission :deep(.text-editor) {
  flex: 1;
  min-width: 0;
}
.inline {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  margin-right: 0.8rem;
}
.summary {
  margin: 0;
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  background: var(--bg, #131417);
  color: var(--fg-2, #e6e6e3);
}
.summary code {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-s, 11px);
  overflow-wrap: anywhere;
}
.hint {
  margin: 0;
  color: var(--accent, #f59e0b);
}
.source {
  margin: -0.3rem 0 0 9.1rem;
  font-size: var(--fs-s, 11px);
}
fieldset {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0;
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  padding: 0.5rem 0.8rem 0.7rem;
}
legend {
  color: var(--muted-2, #9c9c96);
}
.docs {
  list-style: none;
  margin: 0;
  padding: 0;
}
.docs code {
  font-family: var(--mono, ui-monospace, monospace);
  overflow-wrap: anywhere;
}
.doc {
  display: flex;
  gap: 0.4rem;
}
.error {
  margin: 0;
  color: var(--danger, #f87171);
}
p[role='status'] {
  margin: 0;
}
.buttons {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
.buttons button,
.doc button {
  border: 1px solid var(--border-strong, #3a3c43);
  background: var(--panel-2, #1c1d21);
  color: inherit;
  font: inherit;
  border-radius: 6px;
  padding: 0.3rem 0.8rem;
  cursor: pointer;
}
kbd {
  font-family: var(--mono, ui-monospace, monospace);
  font-size: var(--fs-xs, 10px);
  opacity: 0.7;
  margin-left: 0.3rem;
}
.buttons .primary:not(:disabled) {
  background: var(--accent, #f59e0b);
  color: #1a1203;
  border-color: var(--accent, #f59e0b);
}
.buttons button:disabled {
  opacity: 0.5;
  cursor: default;
}
.link {
  border: none;
  background: none;
  color: var(--accent, #f59e0b);
  cursor: pointer;
  font-size: var(--fs-s, 11px);
}
button:focus-visible,
input:focus-visible,
select:focus-visible,
textarea:focus-visible {
  outline: 2px solid var(--accent, #f59e0b);
  outline-offset: 1px;
}
</style>
