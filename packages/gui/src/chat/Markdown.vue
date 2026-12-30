<script setup lang="ts">
import { computed } from 'vue';
import { type Block, keepBlocks, markdownBlocks } from '../report/markdown.ts';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ text: string }>();
const blocks = computed<Block[]>((before) => keepBlocks(markdownBlocks(props.text), before));
</script>

<template>
  <div class="markdown">
    <MarkdownBlock v-for="(block, index) in blocks" :key="index" :block="block" />
  </div>
</template>
