<script setup lang="ts">
import { type List, markdownSpans } from '../report/markdown.ts';
import Spans from './Spans.vue';

defineProps<{ list: List }>();
</script>

<template>
  <component :is="list.ordered ? 'ol' : 'ul'" :start="list.start">
    <li v-for="(item, at) in list.items" :key="at">
      <template v-for="(part, partAt) in item" :key="partAt">
        <Spans v-if="typeof part === 'string'" :spans="markdownSpans(part)" />
        <MarkdownList v-else :list="part" />
      </template>
    </li>
  </component>
</template>

<style scoped>
/* The thread is itself a list: the browser would count one level too many. */
ul {
  list-style-type: disc;
}
ul ul {
  list-style-type: circle;
}
ul ul ul {
  list-style-type: square;
}
</style>
