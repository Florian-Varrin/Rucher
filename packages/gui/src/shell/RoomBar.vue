<script setup lang="ts">
import type { RoomShares } from '@rucher/protocol';

defineProps<{ shares: RoomShares; tight: boolean }>();
</script>

<template>
  <span class="track" :class="{ tight }" aria-hidden="true">
    <i class="reserved" :style="{ flexGrow: shares.reserved }" />
    <i :style="{ flexGrow: shares.free }" />
    <i class="cut" :style="{ flexGrow: shares.heldBack }" />
    <i class="cut" :style="{ flexGrow: shares.keptFree }" />
  </span>
</template>

<style scoped>
.track {
  display: flex;
  height: 8px;
  overflow: hidden;
  border-radius: 4px;
  background: var(--border-strong);
}
i {
  display: block;
  flex-basis: 0;
}
.reserved {
  background: var(--fg-2);
}
.tight .reserved {
  background: var(--accent);
}
.cut {
  background: repeating-linear-gradient(135deg, var(--muted-2) 0 2px, var(--panel) 2px 6px);
}
</style>
