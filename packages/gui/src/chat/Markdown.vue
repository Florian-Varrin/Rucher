<script setup lang="ts">
import { computed } from 'vue';
import { markdownBlocks, markdownSpans, type Span } from '../report/markdown.ts';

const props = defineProps<{ text: string }>();
const blocks = computed(() => markdownBlocks(props.text));

function spans(text: string): Span[] {
  return markdownSpans(text);
}
</script>

<template>
  <div class="markdown">
    <template v-for="(block, index) in blocks" :key="index">
      <component :is="block.level <= 3 ? `h${block.level}` : 'h3'" v-if="block.type === 'heading'">
        <template v-for="(span, at) in spans(block.text)" :key="at">
          <code v-if="span.type === 'code'">{{ span.text }}</code>
          <strong v-else-if="span.type === 'strong'">{{ span.text }}</strong>
          <em v-else-if="span.type === 'em'">{{ span.text }}</em>
          <a
            v-else-if="span.type === 'link'"
            :href="span.href"
            rel="noreferrer noopener"
            target="_blank"
            >{{ span.text }}</a
          >
          <template v-else>{{ span.text }}</template>
        </template>
      </component>
      <pre v-else-if="block.type === 'code'"><code>{{ block.text }}</code></pre>
      <component :is="block.ordered ? 'ol' : 'ul'" v-else-if="block.type === 'list'">
        <li v-for="(item, at) in block.items" :key="at">
          <template v-for="(span, spanAt) in spans(item)" :key="spanAt">
            <code v-if="span.type === 'code'">{{ span.text }}</code>
            <strong v-else-if="span.type === 'strong'">{{ span.text }}</strong>
            <em v-else-if="span.type === 'em'">{{ span.text }}</em>
            <a
              v-else-if="span.type === 'link'"
              :href="span.href"
              rel="noreferrer noopener"
              target="_blank"
              >{{ span.text }}</a
            >
            <template v-else>{{ span.text }}</template>
          </template>
        </li>
      </component>
      <p v-else-if="block.type === 'text'">
        <template v-for="(span, at) in spans(block.text)" :key="at">
          <code v-if="span.type === 'code'">{{ span.text }}</code>
          <strong v-else-if="span.type === 'strong'">{{ span.text }}</strong>
          <em v-else-if="span.type === 'em'">{{ span.text }}</em>
          <a
            v-else-if="span.type === 'link'"
            :href="span.href"
            rel="noreferrer noopener"
            target="_blank"
            >{{ span.text }}</a
          >
          <template v-else>{{ span.text }}</template>
        </template>
      </p>
    </template>
  </div>
</template>
