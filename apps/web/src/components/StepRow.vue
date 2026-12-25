<script setup lang="ts">
import { computed } from 'vue';
import { recordContent, resultChip, rowText, stepState } from '../format.ts';
import type { StepView } from '../stores/chat.ts';

const props = defineProps<{
  number: number;
  view: StepView;
  stopped: boolean;
  skipReason?: string | undefined;
}>();

const state = computed(() => stepState(props.view.result));
const MARK = { done: '✓', failed: '✗', skipped: '⤼', unchanged: '↺' } as const;
const TEXT = {
  pending: 'Waiting',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  unchanged: 'Unchanged, already in that state',
};
const stateText = computed(() =>
  state.value === 'pending' && props.stopped ? 'Not run' : TEXT[state.value],
);
const mark = computed(() =>
  state.value === 'pending' || state.value === 'running' ? undefined : MARK[state.value],
);
const chip = computed(() => (props.view.result ? resultChip(props.view.result) : ''));
const failedItems = computed(
  () => props.view.result?.items?.filter((i) => i.status === 'failed') ?? [],
);
const rows = computed(() => props.view.result?.handle?.preview ?? []);
const content = computed(() => recordContent(props.view.result));
const total = computed(() => props.view.result?.handle?.count ?? 0);
</script>

<template>
  <li class="step" :class="[state, { partial: failedItems.length }]">
    <span class="marker" aria-hidden="true">
      <span v-if="state === 'running'" class="spinner"></span>
      <template v-else>{{ mark ?? number }}</template>
    </span>
    <div class="step-body">
      <p class="step-line">
        <span class="label">{{ view.label }}</span>
        <span v-if="chip" class="chip">{{ chip }}</span>
      </p>
      <p class="state" :class="{ 'sr-only': state === 'done' || state === 'pending' }">
        {{ stateText }}
      </p>
      <p v-if="view.result?.error" class="step-error">{{ view.result.error.message }}</p>
      <p v-if="skipReason" class="why">{{ skipReason }}</p>
      <ul v-if="failedItems.length" class="item-errors" aria-label="Items that failed">
        <li v-for="i in failedItems" :key="i.key">
          <code>{{ i.key }}</code> {{ i.error?.message ?? 'failed' }}
        </li>
      </ul>
      <details v-if="content" class="content" open>
        <summary>{{ content.title ?? 'Text' }}</summary>
        <p class="body">{{ content.body }}</p>
      </details>
      <details v-else-if="rows.length && !view.result?.items">
        <summary>Preview</summary>
        <ul>
          <li v-for="(row, i) in rows" :key="i">{{ rowText(row) }}</li>
        </ul>
        <p v-if="total > rows.length" class="why">and {{ total - rows.length }} more</p>
      </details>
    </div>
  </li>
</template>
