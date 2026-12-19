<script setup lang="ts">
import { ref, watch } from 'vue';
import type { MethodResult } from '@rucher/protocol';
import type { Pupitre } from '../pupitre/store.ts';

const props = defineProps<{ pupitre: Pupitre; open: boolean; workspace: string | null }>();
const emit = defineEmits<{ close: [] }>();
const shown = ref<MethodResult<'config.show'> | null>(null);
const error = ref<string | null>(null);

watch(
  () => [props.open, props.workspace] as const,
  async ([open, workspace]) => {
    if (!open) return;
    error.value = null;
    try {
      shown.value = await props.pupitre.request('config.show', workspace ? { workspace } : {});
    } catch (caught) {
      shown.value = null;
      error.value = (caught as Error).message;
    }
  },
);
</script>

<template>
  <div v-if="open" class="backdrop" data-testid="config" @click.self="emit('close')">
    <div class="config" role="dialog" aria-labelledby="config-title">
      <header>
        <h2 id="config-title">Config</h2>
        <button
          type="button"
          aria-label="Close config"
          data-testid="config-close"
          @click="emit('close')"
        >
          ✕
        </button>
      </header>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <dl v-else-if="shown">
        <template v-for="(value, key) in shown.values" :key="key">
          <dt>{{ key }}</dt>
          <dd>
            {{ value }}
            <span class="muted"
              >{{ shown.sources[key]?.level }} · {{ shown.sources[key]?.origin }}</span
            >
          </dd>
        </template>
      </dl>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  background: rgb(0 0 0 / 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 15;
}
.config {
  width: min(36rem, 92vw);
  max-height: 80vh;
  overflow: auto;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.8rem 1rem;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
h2 {
  margin: 0;
  font-size: 1rem;
}
dl {
  display: grid;
  grid-template-columns: 12rem 1fr;
  gap: 0.3rem 0.8rem;
}
dt {
  font-family: var(--mono);
  font-size: 0.8rem;
}
.muted {
  color: var(--muted);
  font-size: 0.8rem;
}
.error {
  color: var(--danger);
}
button {
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
}
</style>
