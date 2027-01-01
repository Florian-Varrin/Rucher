<script setup lang="ts">
import { computed } from 'vue';
import TextEditor from '../ui/TextEditor.vue';
import type { Settings } from './store.ts';

const props = defineProps<{ settings: Settings }>();
const file = computed(() => props.settings.state.instruction);
const locked = computed(() => props.settings.locked());
const editable = computed(() => Boolean(file.value?.editable) && !locked.value);
const unsaved = computed(
  () =>
    Boolean(file.value) &&
    props.settings.state.draft !== file.value?.text &&
    (locked.value || Boolean(props.settings.state.disk) || Boolean(props.settings.state.error)),
);
const globalRule = computed(
  () => Boolean(file.value?.id.startsWith('rules/')) && props.settings.state.page === null,
);
const found = computed(() => Boolean(file.value?.id.startsWith('repo:')));
const editorKey = computed(
  () => `${props.settings.state.instructionPage ?? ''}:${file.value?.id ?? ''}`,
);
const stateLine = computed(() => {
  if (!file.value) return '';
  if (found.value) return 'Belongs to the repo. Rucher never writes in it.';
  return file.value.path;
});
const textLabel = computed(() =>
  found.value ? 'What every agent is told, whatever its harness' : 'Text, given to the agent as is',
);
const shown = computed(() => {
  if (!file.value || !found.value) return props.settings.state.draft;
  const repo = file.value.id.slice('repo:'.length);
  return `Before you work in ${repo}, read ${file.value.label}.`;
});

function rename(event: Event): void {
  void props.settings.renameInstruction((event.target as HTMLInputElement).value);
}
</script>

<template>
  <div v-if="file" class="pane" data-testid="instructions-pane">
    <div class="head">
      <div class="who">
        <input
          v-if="globalRule && editable"
          class="name"
          :value="file.label"
          aria-label="Name"
          data-testid="instruction-name"
          @change="rename"
        />
        <div v-else class="title">{{ file.label }}</div>
        <div class="path">{{ stateLine }}</div>
      </div>
      <button
        v-if="globalRule && file.exists && editable"
        type="button"
        class="ghost"
        data-testid="instruction-delete"
        @click="settings.deleteInstruction()"
      >
        Delete
      </button>
      <button
        v-if="!found"
        type="button"
        class="ghost"
        data-testid="instruction-open"
        @click="settings.openInstruction()"
      >
        Open file
      </button>
    </div>
    <div v-if="settings.state.disk" class="disk" role="status" data-testid="instruction-disk">
      <span>The file changed on disk.</span>
      <button
        type="button"
        class="ghost"
        data-testid="instruction-keep"
        @click="settings.keepMine()"
      >
        Keep mine
      </button>
      <button
        type="button"
        class="ghost"
        data-testid="instruction-take"
        @click="settings.takeFile()"
      >
        Take the file
      </button>
    </div>
    <div v-if="unsaved" class="disk" role="status">
      <button
        type="button"
        class="ghost"
        data-testid="instruction-discard"
        @click="settings.discardDraft()"
      >
        Discard
      </button>
    </div>
    <label class="label" for="instruction-text">{{ textLabel }}</label>
    <div class="editor" @focusout="settings.saveInstruction()">
      <TextEditor
        :key="editorKey"
        :model-value="shown"
        :label="textLabel"
        :rows="12"
        :readonly="!editable"
        testid="instruction-text"
        @update:model-value="settings.setDraft($event)"
      />
    </div>
  </div>
  <p v-else class="muted">Nothing listed yet.</p>
</template>

<style scoped>
.pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.who {
  flex: 1 1 260px;
  min-width: 0;
}
.title {
  font-size: 19px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.name {
  width: 100%;
  max-width: 280px;
  height: 44px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--panel-3);
  padding: 0 12px;
  font-weight: 600;
}
.path,
.label,
.muted {
  color: var(--muted);
  font-size: var(--fs-l);
}
.label {
  margin: 0;
}
.disk {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.ghost {
  height: 44px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: transparent;
}
.editor :deep(.cm-content) {
  min-height: 18em;
  font-family: var(--mono);
}
</style>
