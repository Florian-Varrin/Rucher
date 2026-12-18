<script setup lang="ts">
import { onMounted } from 'vue';
import { currentPlatform } from './platform/index.ts';
import Pupitre from './pupitre/Pupitre.vue';
import { createPupitre } from './pupitre/store.ts';

const pupitre = createPupitre(currentPlatform());
onMounted(() => void pupitre.start());
</script>

<template>
  <Pupitre :pupitre="pupitre" />
</template>
