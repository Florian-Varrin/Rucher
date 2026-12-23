<script setup lang="ts">
defineProps<{
  icon: 'tools' | 'thought' | 'event' | 'reply';
  // Nothing to unfold.
  still?: boolean;
  chevron?: boolean;
  open?: boolean;
  got?: boolean;
}>();

const PATHS = {
  tools: 'M3 5l4 4-4 4M9.5 13H15',
  thought: 'M9 2.5l1.6 4.9L15.5 9l-4.9 1.6L9 15.5l-1.6-4.9L2.5 9l4.9-1.6z',
  reply: 'M4 4v5h10M10.5 5.5L14 9l-3.5 3.5',
};
</script>

<template>
  <component
    :is="still ? 'div' : 'button'"
    :type="still ? undefined : 'button'"
    class="head"
    :class="icon"
  >
    <svg class="icon" viewBox="0 0 18 18" aria-hidden="true">
      <circle v-if="icon === 'event'" cx="9" cy="9" r="3.5" />
      <path v-else :d="PATHS[icon]" />
    </svg>
    <slot />
    <span v-if="chevron" class="chevron" aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
    <svg
      v-if="got"
      class="icon got"
      viewBox="0 0 18 18"
      role="img"
      aria-label="received by the session"
      data-testid="received-mark"
    >
      <path d="M9 3v7M6 7.5L9 10.5l3-3M3 11v3.5h12V11" />
    </svg>
  </component>
</template>

<style scoped src="./line.css"></style>
