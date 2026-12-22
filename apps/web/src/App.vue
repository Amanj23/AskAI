<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useChatStore } from './stores/chat.ts';
import AppHeader from './components/AppHeader.vue';
import MessageComposer from './components/MessageComposer.vue';
import EmptyState from './components/EmptyState.vue';
import TurnView from './components/TurnView.vue';

defineProps<{ mock: boolean }>();
const chat = useChatStore();
const composer = ref<InstanceType<typeof MessageComposer>>();
const thread = ref<HTMLElement>();

/** Follow the stream only while the reader is already at the bottom. */
let stick = true;
function onScroll(): void {
  const el = thread.value!;
  stick = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
}
watch(
  () => chat.turns,
  async (now, before) => {
    if (now.length > (before?.length ?? 0)) stick = true;
    await nextTick();
    if (stick && thread.value) thread.value.scrollTop = thread.value.scrollHeight;
  },
);
// Hand focus back to the input once a turn finishes, unless the reader is using something else.
watch(
  () => chat.busy,
  async (busy) => {
    await nextTick();
    if (!busy && document.activeElement === document.body) composer.value?.focus();
  },
);

const pendingConfirm = computed(() =>
  chat.turns.some((t) => t.plan?.needsConfirmation && t.plan.decision === undefined),
);
</script>

<template>
  <div class="app">
    <AppHeader />
    <p v-if="mock" class="demo-banner">Demo mode: replies are canned and no server is used.</p>
    <main ref="thread" class="thread" tabindex="-1" @scroll="onScroll">
      <div class="column">
        <EmptyState v-if="chat.turns.length === 0" :disabled="chat.busy" @pick="chat.send" />
        <TurnView
          v-for="(turn, i) in chat.turns"
          :key="turn.id"
          :turn="turn"
          :latest="i === chat.turns.length - 1"
        />
      </div>
    </main>
    <footer class="dock">
      <div class="column">
        <MessageComposer
          ref="composer"
          :busy="chat.busy"
          :placeholder="
            pendingConfirm ? 'Confirm above, or type a change to the plan' : 'Ask for something'
          "
          @send="chat.send"
        />
      </div>
    </footer>
    <p class="sr-only" aria-live="polite">{{ chat.announcement }}</p>
  </div>
</template>
