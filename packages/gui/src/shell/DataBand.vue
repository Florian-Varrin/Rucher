<script setup lang="ts">
defineProps<{ notice?: string | undefined }>();
</script>

<template>
  <p v-if="notice" class="band" role="status" data-testid="data-band">{{ notice }}</p>
</template>

<style scoped>
.band {
  flex: none;
  margin: 0;
  padding: 3px 12px;
  background: var(--warning);
  color: var(--bg);
  font-size: var(--fs);
  font-weight: 600;
  text-align: center;
}
</style>
