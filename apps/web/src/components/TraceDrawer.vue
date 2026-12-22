<script setup lang="ts">
import { computed } from 'vue';
import type { TraceSpan } from '@askai/core';
import { formatCost, formatMs } from '../format.ts';

const props = defineProps<{ spans: TraceSpan[] }>();
const ordered = computed(() => [...props.spans].sort((a, b) => a.startMs - b.startMs));
const tokens = (s: TraceSpan): string =>
  s.inputTokens === undefined ? '' : `${s.inputTokens} / ${s.outputTokens ?? 0}`;
</script>

<template>
  <details class="trace">
    <summary>Trace, {{ spans.length }} {{ spans.length === 1 ? 'span' : 'spans' }}</summary>
    <div class="trace-scroll" tabindex="0" role="region" aria-label="Trace spans">
      <table>
        <thead>
          <tr>
            <th scope="col">Kind</th>
            <th scope="col">Name</th>
            <th scope="col" class="num">Time</th>
            <th scope="col">Model</th>
            <th scope="col" class="num">Tokens in / out</th>
            <th scope="col" class="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in ordered" :key="s.spanId">
            <td>{{ s.kind }}</td>
            <td>{{ s.name }}</td>
            <td class="num">{{ formatMs(s.durationMs) }}</td>
            <td>{{ s.model ?? '' }}</td>
            <td class="num">{{ tokens(s) }}</td>
            <td class="num">{{ s.costUsd === undefined ? '' : formatCost(s.costUsd) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </details>
</template>
