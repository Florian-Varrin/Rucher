<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Pupitre } from '../pupitre/store.ts';
import { carriesFiles, droppedPaths } from './paths.ts';
import type { References } from './store.ts';

const props = defineProps<{ pupitre: Pupitre; references: References }>();
const state = props.references.state;
const session = computed(() => props.pupitre.state.selected?.session ?? null);
const path = ref('');
const dragging = ref(false);

watch(session, (id) => void props.references.show(id), { immediate: true });

function fileName(full: string): string {
  return full.split(/[\\/]/).pop() ?? full;
}

function size(bytes: number | null): string {
  if (bytes === null) return '';
  return bytes >= 1024 ? `${Math.round(bytes / 1024)} kB` : `${bytes} B`;
}

async function add(): Promise<void> {
  const value = path.value.trim();
  if (!value) return;
  path.value = '';
  await props.references.add([value]);
}

// The whole window takes a drop: documents go to the selected session.
function over(event: DragEvent): void {
  if (!session.value || event.defaultPrevented || !carriesFiles(event.dataTransfer)) return;
  event.preventDefault();
  dragging.value = true;
}

function leave(event: DragEvent): void {
  if (!event.relatedTarget) dragging.value = false;
}

function drop(event: DragEvent): void {
  if (!dragging.value || !event.dataTransfer || event.defaultPrevented) return;
  event.preventDefault();
  dragging.value = false;
  const { paths, unnamed } = droppedPaths(event.dataTransfer);
  if (paths.length > 0) void props.references.add(paths);
  else if (unnamed > 0) {
    props.references.fail(
      'The browser gives no path for a dropped file: type its absolute path below.',
    );
  }
}

onMounted(() => {
  window.addEventListener('dragover', over);
  window.addEventListener('dragleave', leave);
  window.addEventListener('drop', drop);
});
onBeforeUnmount(() => {
  window.removeEventListener('dragover', over);
  window.removeEventListener('dragleave', leave);
  window.removeEventListener('drop', drop);
});
</script>

<template>
  <section
    v-if="session"
    class="references"
    :class="{ dragging }"
    aria-labelledby="references-title"
    data-testid="references"
  >
    <h3 id="references-title">Reference documents</h3>
    <p v-if="dragging" class="drop" data-testid="references-drop">
      Drop to attach to every agent of this session
    </p>
    <ul v-if="state.references.length > 0">
      <li
        v-for="reference in state.references"
        :key="reference.id"
        :data-testid="`reference-${reference.id}`"
      >
        <span class="title" :title="reference.path">
          {{ reference.title ?? fileName(reference.path) }}
        </span>
        <span v-if="reference.missing" class="missing">missing</span>
        <span v-else class="muted">{{ size(reference.bytes) }}</span>
        <button
          type="button"
          class="link"
          :aria-label="`Detach ${reference.title ?? fileName(reference.path)}`"
          :data-testid="`reference-remove-${reference.id}`"
          @click="references.remove(reference.id)"
        >
          detach
        </button>
      </li>
    </ul>
    <p v-else class="muted empty">None. Every agent's brief lists them.</p>
    <form class="add" @submit.prevent="add">
      <input
        v-model="path"
        data-testid="references-path"
        aria-label="Absolute path of a markdown document"
        placeholder="/absolute/path/to/spec.md, or drop it"
      />
      <button type="submit" data-testid="references-add" :disabled="!path.trim()">Attach</button>
    </form>
    <p v-if="state.error" class="error" role="alert" data-testid="references-error">
      {{ state.error }}
    </p>
  </section>
</template>

<style scoped>
.references {
  padding: 0.4rem 1rem 0.8rem;
  border-top: 1px solid var(--border);
  font-size: 0.85rem;
}
.references.dragging {
  outline: 2px dashed var(--accent);
  outline-offset: -4px;
}
h3 {
  margin: 0.4rem 0;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
li {
  display: flex;
  align-items: baseline;
  gap: 0.4rem;
  padding: 0.15rem 0;
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.muted {
  color: var(--muted);
}
.missing {
  color: var(--danger);
}
.empty,
.drop {
  margin: 0;
}
.drop {
  color: var(--accent);
}
.add {
  display: flex;
  gap: 0.4rem;
  margin-top: 0.4rem;
}
.add input {
  flex: 1;
  min-width: 0;
  font: inherit;
  color: inherit;
  background: var(--field);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.25rem 0.5rem;
}
.add button {
  border: 1px solid var(--border);
  background: var(--field);
  color: inherit;
  border-radius: 6px;
  padding: 0.2rem 0.6rem;
  cursor: pointer;
}
.add button:disabled {
  opacity: 0.5;
  cursor: default;
}
.link {
  border: none;
  background: none;
  color: var(--accent);
  cursor: pointer;
  font-size: 0.8rem;
}
.error {
  margin: 0.3rem 0 0;
  color: var(--danger);
  white-space: pre-wrap;
}
button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
</style>
