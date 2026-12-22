<script setup lang="ts">
import { computed } from 'vue';
import { formatCost, formatMs, totals } from '../format.ts';
import type { Turn } from '../stores/chat.ts';

const props = defineProps<{ turn: Turn }>();
const sum = computed(() => totals(props.turn.spans));
const metrics = computed(() => {
  const t = props.turn;
  const s = sum.value;
  const out: [string, string][] = [];
  if (t.ttfurMs !== undefined) out.push(['First response', formatMs(t.ttfurMs)]);
  if (t.totalMs !== undefined) out.push(['Total', formatMs(t.totalMs)]);
  if (t.confirmMs !== undefined) out.push(['Confirm to done', formatMs(t.confirmMs)]);
  if (s.calls) {
    const cached = s.cacheRead ? `, ${s.cacheRead.toLocaleString('en-US')} cached` : '';
    out.push(['Model calls', String(s.calls)]);
    out.push([
      'Tokens',
      `${s.input.toLocaleString('en-US')} in, ${s.output.toLocaleString('en-US')} out${cached}`,
    ]);
    out.push(['Cost', formatCost(s.costUsd)]);
  }
  return out;
});
</script>

<template>
  <dl v-if="metrics.length" class="metrics">
    <div v-for="[name, value] in metrics" :key="name">
      <dt>{{ name }}</dt>
      <dd>{{ value }}</dd>
    </div>
  </dl>
</template>
