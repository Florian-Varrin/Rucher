<script setup lang="ts">
import type { Span } from '../report/markdown.ts';

defineProps<{ spans: Span[] }>();
</script>

<template>
  <template v-for="(span, at) in spans" :key="at">
    <code v-if="span.type === 'code'">{{ span.text }}</code>
    <strong v-else-if="span.type === 'strong'"><Spans :spans="span.children" /></strong>
    <em v-else-if="span.type === 'em'"><Spans :spans="span.children" /></em>
    <a v-else-if="span.type === 'link'" :href="span.href" rel="noreferrer noopener" target="_blank"
      ><Spans :spans="span.children"
    /></a>
    <template v-else>{{ span.text }}</template>
  </template>
</template>
