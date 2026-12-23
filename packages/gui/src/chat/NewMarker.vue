<script setup lang="ts">
defineProps<{ fading: boolean }>();
</script>

<template>
  <li
    class="new-marker"
    :class="{ fading }"
    role="separator"
    aria-label="New messages"
    data-testid="new-marker"
  >
    <span class="line" aria-hidden="true">New</span>
  </li>
</template>

<style scoped>
/* No height of its own: it comes and goes without moving the rows. */
.new-marker {
  position: relative;
  flex: none;
  height: 0;
  list-style: none;
  transition: opacity 0.6s;
}
.new-marker.fading {
  opacity: 0;
}
.line {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-xs, 10px);
  line-height: 1;
  color: var(--unread, #60a5fa);
  pointer-events: none;
}
.line::before,
.line::after {
  content: '';
  flex: 1;
  height: 1px;
  background: currentColor;
}
@media (prefers-reduced-motion: reduce) {
  .new-marker {
    transition: none;
  }
}
</style>
