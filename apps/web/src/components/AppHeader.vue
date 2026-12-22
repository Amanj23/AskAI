<script setup lang="ts">
import { useChatStore } from '../stores/chat.ts';

const chat = useChatStore();

function reset(): void {
  const ok = window.confirm(
    'Reset demo data?\n\nAll records return to their starting state and this conversation is cleared.',
  );
  if (ok) void chat.resetDemo();
}
</script>

<template>
  <header class="header">
    <div class="header-main">
      <h1>Ask AI</h1>
      <p v-if="chat.health" class="health" :class="{ bad: !chat.health.ok }">
        <span class="dot" aria-hidden="true"></span>
        {{ chat.health.ok ? 'Connected' : 'Server unhealthy' }}, {{ chat.health.llmMode }} mode
        <span class="models">
          (fast: {{ chat.health.models.fast }}, strong: {{ chat.health.models.strong }})
        </span>
      </p>
      <p v-else-if="chat.healthError" class="health bad">
        <span class="dot" aria-hidden="true"></span>
        Server unreachable
        <button type="button" class="link" @click="chat.loadHealth">Check again</button>
      </p>
      <p v-else class="health">Connecting</p>
    </div>
    <button type="button" class="button" :disabled="chat.busy" @click="reset">
      Reset demo data
    </button>
    <p v-if="chat.resetError" class="reset-error" role="alert">{{ chat.resetError }}</p>
  </header>
</template>
