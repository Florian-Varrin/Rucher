<script setup lang="ts">
import type { RoomHeavy } from '@rucher/protocol';

defineProps<{ heavy: RoomHeavy }>();
</script>

<template>
  <span class="heavy" :title="heavy.reason">{{ heavy.word }}</span>
</template>

<style scoped>
.heavy {
  flex: none;
  padding: 0 7px;
  border-radius: 6px;
  background: var(--border-strong);
  color: var(--fg);
  font-size: var(--fs);
  font-weight: 400;
  white-space: nowrap;
}
</style>
