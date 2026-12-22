<script setup lang="ts">
import { computed } from 'vue';
import { REASON_TEXT, rowText, withStepNumbers } from '../format.ts';
import type { PlanView } from '../stores/chat.ts';
import StepRow from './StepRow.vue';

const props = defineProps<{ plan: PlanView; running: boolean; busy: boolean }>();
defineEmits<{ decide: [decision: 'yes' | 'no'] }>();

const awaiting = computed(() => props.plan.needsConfirmation && !props.plan.decision);
/** Steps that will never run now: shown as such instead of as waiting. */
const stopped = computed(
  () =>
    props.plan.decision === 'cancelled' ||
    props.plan.decision === 'superseded' ||
    (!props.running && !awaiting.value),
);
const reasons = computed(() => [
  ...new Set(props.plan.confirmation?.reasons.map((r) => r.reason) ?? []),
]);
const stepNumber = (id: string): number => props.plan.steps.findIndex((s) => s.id === id) + 1;
const DECIDED = {
  confirmed: 'You chose Confirm.',
  cancelled: 'You chose Cancel.',
  superseded: 'Replaced by your later message. This version will not run.',
};
</script>

<template>
  <section class="card plan" :class="{ awaiting }" :aria-label="`Plan: ${plan.intent}`">
    <h2>{{ plan.intent }}</h2>
    <ol class="steps">
      <StepRow
        v-for="(s, i) in plan.steps"
        :key="s.id"
        :number="i + 1"
        :view="s"
        :skip-reason="
          s.result?.skippedBecause &&
          withStepNumbers(
            s.result.skippedBecause,
            plan.steps.map((x) => x.id),
          )
        "
        :stopped="stopped"
      />
    </ol>

    <div v-if="plan.confirmation" class="confirm">
      <template v-if="awaiting">
        <h3>Check this before it runs</h3>
        <ul class="reasons">
          <li v-for="r in reasons" :key="r" :class="r">{{ REASON_TEXT[r] }}</li>
        </ul>
        <ul class="targets">
          <li v-for="p in plan.confirmation.preview" :key="p.stepId">
            <strong>Step {{ stepNumber(p.stepId) }}:</strong> {{ p.label }}, {{ p.count }}
            {{ p.count === 1 ? 'record' : 'records' }}
            <details v-if="p.examples.length">
              <summary>Examples</summary>
              <ul>
                <li v-for="(row, i) in p.examples.slice(0, 5)" :key="i">{{ rowText(row) }}</li>
              </ul>
            </details>
          </li>
        </ul>
        <div class="actions">
          <button
            type="button"
            class="button primary"
            :disabled="busy"
            @click="$emit('decide', 'yes')"
          >
            Confirm
          </button>
          <button type="button" class="button" :disabled="busy" @click="$emit('decide', 'no')">
            Cancel
          </button>
        </div>
        <p class="hint">Or type a change below, such as "only the first three".</p>
      </template>
      <template v-else-if="plan.decision">
        <div v-if="plan.decision !== 'superseded'" class="actions">
          <button
            type="button"
            class="button"
            disabled
            :aria-pressed="plan.decision === 'confirmed'"
          >
            Confirm
          </button>
          <button
            type="button"
            class="button"
            disabled
            :aria-pressed="plan.decision === 'cancelled'"
          >
            Cancel
          </button>
        </div>
        <p class="decided">{{ DECIDED[plan.decision] }}</p>
      </template>
    </div>
  </section>
</template>
