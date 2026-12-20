<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { type AttachmentInput, EFFORTS } from '@rucher/protocol';
import type { Chat } from '../chat/store.ts';
import type { Pupitre } from '../pupitre/store.ts';
import { treeOf } from '../tree/tree.ts';
import { carriesFiles, droppedPaths } from '../references/paths.ts';
import { agentAttachments, attachmentKey, plansKinds, summaryLine } from './launch.ts';
import type { Launcher } from './store.ts';

const props = defineProps<{ pupitre: Pupitre; chat: Chat; launcher: Launcher }>();
const state = props.launcher.state;
const form = state.form;

const current = computed(() => {
  const selected = props.pupitre.state.selected;
  for (const workspace of treeOf(props.pupitre.state)) {
    const session = workspace.sessions.find((item) => item.id === selected?.session);
    if (session) return { workspace: workspace.name || null, session };
  }
  return null;
});
// Agents run in a server session only.
const canLaunch = computed(
  () => current.value?.session.served === true && props.pupitre.state.connection === 'open',
);

const dialog = ref<HTMLDialogElement | null>(null);
const taskField = ref<HTMLTextAreaElement | null>(null);
const firstOption = ref<HTMLInputElement | null>(null);
const docInput = ref<HTMLInputElement | null>(null);
const docPath = ref('');

const suggestion = computed(() => state.suggestion);
const cold = computed(() => suggestion.value?.mode === 'cold');
const needsRepo = computed(() => (suggestion.value?.repos.length ?? 0) > 1);
const summary = computed(() => (suggestion.value ? summaryLine(form, suggestion.value) : null));
const problem = computed(() => props.launcher.problem());
const sessionTitle = computed(
  () =>
    treeOf(props.pupitre.state)
      .flatMap((workspace) => workspace.sessions)
      .find((session) => session.id === state.session)?.title ?? '',
);

const options = computed(() => {
  const view = treeOf(props.pupitre.state)
    .flatMap((workspace) => workspace.sessions)
    .find((session) => session.id === state.session)?.view;
  return agentAttachments(view?.agents ?? [], plansKinds(state.kinds));
});
const docs = computed(() =>
  form.attachments.flatMap((attachment) => (attachment.type === 'doc' ? [attachment.path] : [])),
);

watch(
  () => state.session,
  async (session) => {
    if (session && !dialog.value?.open) {
      dialog.value?.showModal();
      await nextTick();
      taskField.value?.focus();
    } else if (!session && dialog.value?.open) {
      dialog.value.close();
    }
  },
);

async function open(): Promise<void> {
  if (!current.value || !canLaunch.value) return;
  const taken = (current.value.session.view?.agents ?? []).map((agent) => agent.name);
  await props.launcher.open(current.value.session.id, current.value.workspace, {}, taken);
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

function addDoc(): void {
  const path = docPath.value.trim();
  if (!path) return;
  docPath.value = '';
  if (!attached(`doc:${path}`)) toggle({ type: 'doc', path });
}

// A drop on the card attaches to this agent, not to the session.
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
  if (result && session) props.pupitre.select({ session, agent: result.agent.name });
}

async function askMain(): Promise<void> {
  const session = state.session;
  const text = await props.launcher.askMainText();
  if (text && session) {
    props.pupitre.select({ session, agent: null });
    await props.chat.send({ session, agent: null }, { to: 'main' }, text, { working: [] });
  }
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
  form.pick = name;
  props.launcher.changed();
}

defineExpose({ open });

function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && !['checkbox', 'radio'].includes(target.type))
  );
}

function key(event: KeyboardEvent): void {
  if (event.isComposing) return;
  const target = event.target;
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    void launch();
  } else if (event.key === 'Enter' && target instanceof HTMLTextAreaElement) {
    return;
  } else if (event.key === 'Enter' && target === docInput.value) {
    event.preventDefault();
    addDoc();
  } else if (
    event.key === 'Enter' &&
    !(target instanceof HTMLButtonElement) &&
    !(target instanceof HTMLSelectElement)
  ) {
    event.preventDefault();
    void launch();
  } else if (event.key === 'e' && !state.editing && !typing(target) && !event.ctrlKey) {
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
    :disabled="!canLaunch"
    :title="canLaunch ? undefined : 'Agents run in a server session'"
    @click="open"
  >
    + agent
  </button>
  <dialog
    ref="dialog"
    class="card"
    aria-labelledby="launch-title"
    data-testid="launch-card"
    @close="launcher.close()"
    @dragover="over"
    @drop="drop"
    @keydown="key"
  >
    <form v-if="state.session" @submit.prevent="launch">
      <h2 id="launch-title">
        New agent <span class="muted">› {{ sessionTitle }}</span>
      </h2>

      <div class="pills" role="group" aria-label="Kind or workflow" data-testid="launch-kind">
        <button
          v-for="row in state.kinds"
          :key="`k-${row.name}`"
          type="button"
          class="pill"
          :aria-pressed="form.pick === row.name"
          :title="row.layer === 'built-in' ? undefined : row.layer"
          :data-testid="`launch-kind-${row.name}`"
          @click="pick(row.name)"
        >
          {{ row.name
          }}<small v-if="row.layer !== 'built-in'" class="layer">{{ layerMark(row.layer) }}</small>
        </button>
        <template v-if="state.workflows.length > 0">
          <span class="sep" aria-hidden="true"></span>
          <button
            v-for="row in state.workflows"
            :key="`w-${row.name}`"
            type="button"
            class="pill workflow"
            :aria-pressed="form.pick === row.name"
            :title="(row.steps ?? []).join(' › ')"
            :data-testid="`launch-kind-${row.name}`"
            @click="pick(row.name)"
          >
            {{ row.name }}
          </button>
        </template>
      </div>
      <p v-if="pickedSteps" class="muted steps" data-testid="launch-steps">{{ pickedSteps }}</p>
      <p v-if="form.target" class="hint" data-testid="launch-target">On {{ form.target }}</p>

      <textarea
        ref="taskField"
        class="task"
        rows="4"
        :value="form.task"
        data-testid="launch-task"
        aria-label="Instruction"
        placeholder="What the agent does"
        @input="launcher.setTask(($event.target as HTMLTextAreaElement).value)"
      />

      <p v-if="summary" class="summary" data-testid="launch-summary">
        <code>{{ summary }}</code>
      </p>
      <p v-if="suggestion?.suggestCold && !cold" class="hint" data-testid="launch-suggest-cold">
        The main's context is above {{ suggestion.mainContext?.coldAbove }} tokens: cold is
        suggested.
      </p>

      <button
        type="button"
        class="fold"
        data-testid="launch-edit"
        aria-keyshortcuts="e"
        :aria-expanded="state.editing"
        @click="edit"
      >
        {{ state.editing ? '▾' : '▸' }} options
      </button>

      <fieldset v-if="state.editing" class="options" data-testid="launch-options">
        <legend>Options</legend>
        <label class="field">
          <span>Name</span>
          <input
            ref="firstOption"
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
          <select v-model="form.harness" data-testid="launch-harness" @change="launcher.changed()">
            <option :value="null">default ({{ suggestion?.harness }})</option>
            <option v-for="id in pupitre.state.harnesses" :key="id" :value="id">{{ id }}</option>
          </select>
        </label>
        <label class="field">
          <span>Model</span>
          <input
            v-model="form.model"
            data-testid="launch-model"
            :placeholder="suggestion?.model ?? 'the harness default'"
            @input="launcher.changed()"
          />
        </label>
        <p v-if="suggestion" class="muted source">from {{ suggestion.runSource }}</p>
        <label class="field">
          <span>Effort</span>
          <select v-model="form.effort" data-testid="launch-effort" @change="launcher.changed()">
            <option :value="null">default</option>
            <option v-for="effort in EFFORTS" :key="effort" :value="effort">{{ effort }}</option>
          </select>
        </label>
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

      <fieldset class="attachments" data-testid="launch-attachments">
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

      <label v-if="cold" class="field mission">
        <span>Mission</span>
        <textarea
          :value="form.mission"
          rows="6"
          data-testid="launch-mission"
          @input="launcher.setMission(($event.target as HTMLTextAreaElement).value)"
        />
      </label>

      <p v-if="state.error" class="error" role="alert" data-testid="launch-error">
        {{ state.error }}
      </p>
      <p v-else-if="problem" class="muted" role="status" data-testid="launch-problem">
        {{ problem }}
      </p>

      <div class="buttons">
        <button type="button" data-testid="launch-cancel" @click="launcher.close()">
          Cancel <kbd>esc</kbd>
        </button>
        <button
          v-if="cold && suggestion?.askMain"
          type="button"
          data-testid="launch-ask-main"
          title="The main writes the mission and launches"
          @click="askMain"
        >
          Ask the main
        </button>
        <button
          type="submit"
          class="primary"
          data-testid="launch-submit"
          :disabled="problem !== null || state.busy"
        >
          Launch <kbd>ctrl+⏎</kbd>
        </button>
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
.card {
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
.card::backdrop {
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
.task {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  font: inherit;
  font-size: var(--fs-l, 13px);
  color: inherit;
  background: var(--panel-2, #1c1d21);
  border: 1px solid var(--border-strong, #3a3c43);
  border-radius: 6px;
  padding: 0.5rem 0.6rem;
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
.mission textarea {
  resize: vertical;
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
