<script setup lang="ts">
import { computed } from 'vue';
import { markdownBlocks, markdownSpans } from '../report/markdown.ts';
import MarkdownList from './MarkdownList.vue';
import MarkdownTable from './MarkdownTable.vue';
import Spans from './Spans.vue';

const props = defineProps<{ text: string }>();
const blocks = computed(() => markdownBlocks(props.text));
</script>

<template>
  <div class="markdown">
    <template v-for="(block, index) in blocks" :key="index">
      <component :is="block.level <= 3 ? `h${block.level}` : 'h3'" v-if="block.type === 'heading'">
        <Spans :spans="markdownSpans(block.text)" />
      </component>
      <pre v-else-if="block.type === 'code'"><code>{{ block.text }}</code></pre>
      <MarkdownList v-else-if="block.type === 'list'" :list="block" />
      <MarkdownTable v-else-if="block.type === 'table'" :table="block" />
      <p v-else-if="block.type === 'text'"><Spans :spans="markdownSpans(block.text)" /></p>
    </template>
  </div>
</template>
