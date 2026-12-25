<script setup lang="ts">
import { computed } from 'vue';
import { textBlocks } from '../format.ts';

const props = defineProps<{
  from: 'user' | 'agent';
  text: string;
  summary?: { done: number; failed: number; skipped: number; pending: number };
}>();

const blocks = computed(() => textBlocks(props.text));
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
    <div class="text">
      <template v-for="(b, i) in blocks" :key="i">
        <p v-if="b.kind === 'p'">
          <template v-for="(part, j) in b.parts" :key="j">
            <strong v-if="part.bold">{{ part.text }}</strong>
            <template v-else>{{ part.text }}</template>
          </template>
        </p>
        <component :is="b.kind" v-else>
          <li v-for="(item, j) in b.items" :key="j">
            <template v-for="(part, k) in item" :key="k">
              <strong v-if="part.bold">{{ part.text }}</strong>
              <template v-else>{{ part.text }}</template>
            </template>
          </li>
        </component>
      </template>
    </div>
    <ul v-if="counts.length" class="summary" aria-label="Step results">
      <li v-for="c in counts" :key="c.key" :class="c.key">
        {{ c.n }} {{ c.key === 'pending' ? 'not run' : c.key }}
      </li>
    </ul>
  </div>
</template>
