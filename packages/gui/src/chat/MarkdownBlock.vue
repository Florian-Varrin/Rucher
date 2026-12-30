<script setup lang="ts">
import { type Block, markdownSpans } from '../report/markdown.ts';
import CodeBlock from './CodeBlock.vue';
import MarkdownList from './MarkdownList.vue';
import MarkdownTable from './MarkdownTable.vue';
import Spans from './Spans.vue';

defineProps<{ block: Block }>();
</script>

<template>
  <component :is="block.level <= 3 ? `h${block.level}` : 'h3'" v-if="block.type === 'heading'">
    <Spans :spans="markdownSpans(block.text)" />
  </component>
  <CodeBlock v-else-if="block.type === 'code'" :text="block.text" />
  <MarkdownList v-else-if="block.type === 'list'" :list="block" />
  <MarkdownTable v-else-if="block.type === 'table'" :table="block" />
  <p v-else-if="block.type === 'text'"><Spans :spans="markdownSpans(block.text)" /></p>
</template>
