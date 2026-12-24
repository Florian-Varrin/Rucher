<script setup lang="ts">
import { type Block, markdownSpans } from '../report/markdown.ts';
import Spans from './Spans.vue';

defineProps<{ table: Extract<Block, { type: 'table' }> }>();
</script>

<template>
  <div class="table" tabindex="0" role="region" aria-label="Table">
    <table>
      <thead>
        <tr>
          <th
            v-for="(cell, column) in table.header"
            :key="column"
            :style="{ textAlign: table.align[column] ?? undefined }"
          >
            <Spans :spans="markdownSpans(cell)" />
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, at) in table.rows" :key="at">
          <td
            v-for="(cell, column) in row"
            :key="column"
            :style="{ textAlign: table.align[column] ?? undefined }"
          >
            <Spans :spans="markdownSpans(cell)" />
          </td>
          <td v-if="row.length < table.header.length" :colspan="table.header.length - row.length" />
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
/* Where it is shown, text keeps its line breaks and wraps anywhere: columns would be crushed. */
.table {
  margin: 0.4rem 0;
  overflow-x: auto;
  white-space: normal;
  overflow-wrap: normal;
}
table {
  border-collapse: collapse;
}
th,
td {
  padding: 4px 10px;
  border: 1px solid var(--border-strong);
  text-align: left;
  vertical-align: top;
}
th {
  background: var(--card, var(--panel-2));
}
</style>
