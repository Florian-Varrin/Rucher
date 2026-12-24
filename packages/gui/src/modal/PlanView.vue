<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Markdown from '../chat/Markdown.vue';
import type { Desk } from '../desk/store.ts';
import TextEditor from '../ui/TextEditor.vue';
import { vimStore } from '../ui/vim.ts';
import { createPlanView } from './plan.ts';
import { onChanged } from './read.ts';
import { changed, type Modal } from './store.ts';

const props = defineProps<{
  desk: Desk;
  modal: Modal;
  session: string;
  agent: string;
  // The server runs the session: an edit would reach the agent.
  served: boolean;
}>();

const view = createPlanView(props.desk, props.modal, props.session, props.agent);
const state = view.state;
const edit = computed(() => view.edit());
const dirty = computed(() => edit.value !== undefined && changed(edit.value));
const editable = computed(() => props.served && state.plan !== null && !state.plan.frozen);
const answered = computed(() => state.questions.filter((question) => question.answer !== null));
const reading = ref<HTMLElement | null>(null);
const editor = ref<InstanceType<typeof TextEditor> | null>(null);

function focus(): void {
  if (editor.value) editor.value.focus();
  else reading.value?.focus();
}

watch(
  () => edit.value !== undefined,
  () => void nextTick(focus),
);

function start(): void {
  if (editable.value) view.start();
}
function restore(): void {
  if (editable.value) view.restore();
}
const elsewhere = computed(
  () => !dirty.value && props.modal.pending(props.session, props.agent) === 'elsewhere',
);
function takeOver(): void {
  props.modal.takeOver(props.session, props.agent);
  state.leaving = false;
}
// A version that arrived under the text being edited.
const arrived = computed(() =>
  edit.value && state.plan && state.plan.version > edit.value.base ? state.plan : null,
);

const stop = onChanged(props.desk, () => void view.load());
watch(
  () => props.desk.state.connection,
  (connection) => {
    if (connection === 'open') void view.load();
  },
);
onMounted(() => {
  focus();
  void view.load();
});
onBeforeUnmount(stop);

function keydown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() === 's' && !event.repeat && editable.value) void view.save();
    return;
  }
  if (event.altKey || edit.value || event.repeat) return;
  const key = event.key.toLowerCase();
  if (key === 'e' && editable.value) {
    event.preventDefault();
    start();
  } else if (key === 'r' && editable.value && state.dropped) {
    event.preventDefault();
    restore();
  }
}

const count = (n: number): string => `${n} ${n === 1 ? 'line' : 'lines'}`;

const editedLine = computed(() => {
  const { edited, plan } = state;
  if (!edited || !plan || plan.frozen) return null;
  const who = edited.author === 'session' ? 'the session' : 'you';
  const parts = [
    edited.lines.added.length && `${count(edited.lines.added.length)} added`,
    edited.lines.removed.length && `${count(edited.lines.removed.length)} removed`,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return `Edited by ${who} · ${parts.join(' · ')} · ${props.agent} gets only the change`;
});

const head = computed(() => {
  const version = state.plan && state.plan.version > 1 ? state.plan.version : undefined;
  if (!edit.value) return { version, hint: editable.value ? 'E to edit · ' : '' };
  return {
    version,
    editing: true,
    unsaved: dirty.value,
    vim: vimStore.on ? vimStore.mode?.toUpperCase() : undefined,
    hint: `Ctrl+S to save · Esc ${dirty.value ? 'twice ' : ''}to cancel · `,
  };
});

defineExpose({ keydown, escape: () => view.escape(), focus, head });
</script>

<template>
  <div class="view" data-testid="plan-view">
    <p v-if="state.saveError ?? state.error" class="error" role="alert" data-testid="plan-error">
      {{ state.saveError ?? state.error }}
    </p>
    <p v-if="state.updated" class="notice" role="status" data-testid="plan-updated">
      {{ state.updated }}
    </p>
    <div v-if="state.dropped" class="dropped" role="alert" data-testid="plan-dropped">
      <p>
        {{ agent }} handed in without
        {{ state.dropped.author === 'session' ? "the session's" : 'your' }} edit (version
        {{ state.dropped.version }}):
      </p>
      <pre><span v-for="(line, index) in state.dropped.lines.added" :key="`a${index}`">+ {{ line }}
</span><span v-for="(line, index) in state.dropped.lines.removed" :key="`r${index}`">- {{ line }} (back)
</span></pre>
      <button v-if="editable && !edit" type="button" data-testid="plan-restore" @click="restore">
        Compare that text with the current version · R
      </button>
    </div>
    <p v-if="elsewhere && editable" class="stale" role="alert" data-testid="plan-elsewhere">
      An unsaved edit of this plan is in another window.
      <button type="button" data-testid="plan-take-over" @click="takeOver">
        Open that text here
      </button>
    </p>
    <p v-if="arrived" class="stale" role="alert" data-testid="plan-arrived">
      Version {{ arrived.version }}, by {{ arrived.author }}, arrived while you edit. Your text is
      untouched: Ctrl+S shows both.
    </p>
    <p v-else-if="edit?.restored" class="stale" role="alert" data-testid="plan-restored">
      Your earlier text, beside the current version {{ edit.refused?.version }}. Ctrl+S saves your
      text and replaces that version: copy over what you want to keep of it.
    </p>
    <p v-else-if="edit?.refused" class="stale" role="alert" data-testid="plan-refused">
      Version {{ edit.refused.version }} arrived while you edited. Your text is kept: Ctrl+S saves
      it over that version.
    </p>
    <p v-if="state.leaving" class="stale" role="alert" data-testid="plan-leaving">
      Unsaved changes: Ctrl+S saves them, Esc or another click outside discards them.
    </p>

    <div v-if="edit" class="editing" :class="{ compared: edit.refused }">
      <div class="mine">
        <h3 v-if="edit.refused">Your text</h3>
        <TextEditor
          ref="editor"
          :model-value="edit.text"
          label="Plan"
          testid="plan-editor"
          :rows="12"
          enter-only
          @update:model-value="view.write"
        />
      </div>
      <div v-if="edit.refused" class="theirs" tabindex="0" data-testid="plan-newer">
        <h3>Version {{ edit.refused.version }}</h3>
        <pre>{{ edit.refused.content }}</pre>
      </div>
    </div>
    <div v-else ref="reading" class="reading" tabindex="-1" data-testid="plan-text">
      <p v-if="!state.plan && !state.error">Loading…</p>
      <Markdown v-if="state.plan" :text="state.plan.content" />
      <template v-if="answered.length > 0">
        <h3>Answers</h3>
        <dl data-testid="plan-answers">
          <template v-for="question in answered" :key="question.n">
            <dt>{{ question.n }}. {{ question.text }}</dt>
            <dd>{{ question.answer }}</dd>
          </template>
        </dl>
      </template>
    </div>

    <footer v-if="state.plan?.frozen || !served || dirty || editedLine">
      <p v-if="state.plan?.frozen" data-testid="plan-frozen">
        Approved at version {{ state.plan.version }}: read-only.
        <template v-if="dirty">Your text cannot be saved; Esc twice discards it.</template>
      </p>
      <p v-else-if="!served">This session runs in its terminal: the plan is read-only here.</p>
      <p v-else-if="dirty" data-testid="plan-dirty">Unsaved changes · Ctrl+S saves a version</p>
      <p v-else data-testid="plan-edited">{{ editedLine }}</p>
    </footer>
  </div>
</template>

<style scoped src="./view.css"></style>
<style scoped>
.editing {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 12px;
}
.mine,
.theirs {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.mine .text-editor {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.mine :deep(.cm-editor) {
  flex: 1;
  min-height: 0;
  border: 0;
  background: none;
  outline: none;
}
.mine :deep(.cm-content) {
  padding: 0;
}
.mine :deep(.cm-scroller) {
  max-height: none;
  font-family: var(--mono);
  font-size: var(--fs-l);
  color: var(--fg-2);
}
.theirs {
  overflow: auto;
}
.dropped {
  flex: none;
  max-height: 30%;
  overflow-y: auto;
  padding: 8px 12px;
  border: 1px solid var(--accent);
  border-radius: 8px;
}
dt {
  color: var(--fg-2);
}
dd {
  margin: 0 0 8px;
}
</style>
