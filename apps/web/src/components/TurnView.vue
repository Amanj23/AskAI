<script setup lang="ts">
import { computed } from 'vue';
import { canRetry, useChatStore, type Turn } from '../stores/chat.ts';
import { waitingText } from '../format.ts';
import ClarifyCard from './ClarifyCard.vue';
import MessageBubble from './MessageBubble.vue';
import MetricsFooter from './MetricsFooter.vue';
import PlanCard from './PlanCard.vue';
import TraceDrawer from './TraceDrawer.vue';
import UnsupportedCard from './UnsupportedCard.vue';

const props = defineProps<{ turn: Turn; latest: boolean }>();
const chat = useChatStore();

/** The server follows an `error` with a failed `final` that quotes it: say it once. */
const errors = computed(() =>
  props.turn.errors.filter((m) => !props.turn.final?.message.includes(m)),
);

const waiting = computed(
  () =>
    props.turn.running &&
    !props.turn.plan &&
    !props.turn.clarify &&
    !props.turn.unsupported &&
    !props.turn.final,
);
</script>

<template>
  <article class="turn" :aria-busy="turn.running">
    <MessageBubble from="user" :text="turn.text" />
    <p v-if="waiting" class="waiting" role="status">
      <span class="spinner" aria-hidden="true"></span> {{ waitingText(turn.route) }}
    </p>
    <PlanCard
      v-if="turn.plan"
      :plan="turn.plan"
      :running="turn.running"
      :busy="chat.busy"
      @decide="(d) => chat.confirm(turn.id, d)"
    />
    <ClarifyCard
      v-if="turn.clarify"
      :question="turn.clarify.question"
      :options="turn.clarify.options"
      :disabled="chat.busy || !latest"
      @choose="chat.send"
    />
    <UnsupportedCard
      v-if="turn.unsupported"
      :message="turn.unsupported.message"
      :nearest="turn.unsupported.nearest"
    />
    <MessageBubble
      v-if="turn.final"
      from="agent"
      :text="turn.final.message"
      :summary="turn.final.summary"
    />
    <div
      v-if="turn.errors.length"
      :class="{ error: errors.length || !canRetry(turn) }"
      :role="errors.length ? 'alert' : undefined"
    >
      <p v-for="(message, i) in errors" :key="i">{{ message }}</p>
      <button
        v-if="canRetry(turn)"
        type="button"
        class="button"
        :disabled="chat.busy"
        @click="chat.retry(turn.id)"
      >
        Try again
      </button>
      <p v-else-if="!turn.running">
        Some steps may already have run. Check the records before asking again.
      </p>
    </div>
    <template v-if="!turn.running">
      <MetricsFooter :turn="turn" />
      <TraceDrawer v-if="turn.spans.length" :spans="turn.spans" />
    </template>
  </article>
</template>
