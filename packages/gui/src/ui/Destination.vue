<script setup lang="ts">
import type { DestinationView } from '@rucher/protocol';
import { visible } from '../chat/tools.ts';

defineProps<{ destination: DestinationView }>();
</script>

<template>
  <div class="destination">
    <p>
      Destination: <span class="label">{{ visible(destination.label) }}</span
      ><template v-if="destination.place"> · {{ visible(destination.place) }}</template>
    </p>
    <p v-if="destination.note" class="warning">{{ visible(destination.note) }}</p>
  </div>
</template>

<style scoped>
.destination {
  color: var(--fg-2);
  font-size: var(--fs-l);
  overflow-wrap: anywhere;
}
p {
  margin: 0;
}
.label {
  font-weight: 500;
}
.warning {
  color: var(--warning);
}
</style>
