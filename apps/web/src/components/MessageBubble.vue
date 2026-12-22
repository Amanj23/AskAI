<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  from: 'user' | 'agent';
  text: string;
  summary?: { done: number; failed: number; skipped: number; pending: number };
}>();

const counts = computed(() =>
  (['done', 'failed', 'skipped', 'pending'] as const)
    .map((key) => ({ key, n: props.summary?.[key] ?? 0 }))
    .filter((c) => c.n > 0),
);
const tone = computed(() => {
  if (!props.summary?.failed) return '';
  return props.summary.done ? 'partial' : 'failed';
});
</script>

<template>
  <div class="bubble" :class="[from, tone]">
    <span class="sr-only">{{ from === 'user' ? 'You said:' : 'Ask AI said:' }}</span>
    <p v-if="tone" class="verdict">
      {{ tone === 'partial' ? 'Only part of this was done' : 'This did not work' }}
    </p>
    <p class="text">{{ text }}</p>
    <ul v-if="counts.length" class="summary" aria-label="Step results">
      <li v-for="c in counts" :key="c.key" :class="c.key">
        {{ c.n }} {{ c.key === 'pending' ? 'not run' : c.key }}
      </li>
    </ul>
  </div>
</template>
