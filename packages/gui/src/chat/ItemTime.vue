<script setup lang="ts">
import { computed } from 'vue';
import { age, isOld, stamp, times } from './times.ts';

// `under`: the age alone, below the item, once it is a minute old.
const props = defineProps<{ at: number; under?: boolean }>();
const text = computed(() => {
  if (!props.under) return stamp(props.at, times.now);
  return isOld(props.at, times.now) ? age(props.at, times.now) : null;
});
</script>

<template>
  <span
    v-if="text"
    class="time"
    :class="{ under }"
    aria-hidden="true"
    :data-testid="under ? 'item-age' : 'item-time'"
    >{{ text }}</span
  >
</template>

<style scoped>
/* Out of the flow, in the gap between rows: nothing moves and no text is covered. */
.time {
  position: absolute;
  right: 0;
  bottom: 100%;
  z-index: 1;
  padding: 0 4px;
  height: 14px;
  line-height: 14px;
  font-family: var(--sans);
  font-size: 11px;
  white-space: nowrap;
  color: var(--muted);
  background: var(--bg);
  pointer-events: none;
  user-select: none;
}
.time.under {
  top: 100%;
  bottom: auto;
}
</style>
