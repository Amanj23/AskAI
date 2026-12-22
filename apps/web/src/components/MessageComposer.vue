<script setup lang="ts">
import { ref } from 'vue';

const props = defineProps<{ busy: boolean; placeholder: string }>();
const emit = defineEmits<{ send: [text: string] }>();
const text = ref('');
const input = ref<HTMLTextAreaElement>();

function submit(): void {
  if (props.busy || !text.value.trim()) return;
  emit('send', text.value);
  text.value = '';
}

function onKeydown(e: KeyboardEvent): void {
  // isComposing: Enter is confirming an IME candidate, not sending.
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  submit();
}

defineExpose({ focus: () => input.value?.focus() });
</script>

<template>
  <form class="composer" @submit.prevent="submit">
    <label class="sr-only" for="message">Message</label>
    <textarea
      id="message"
      ref="input"
      v-model="text"
      rows="2"
      :placeholder="placeholder"
      :disabled="busy"
      aria-describedby="composer-hint"
      @keydown="onKeydown"
    ></textarea>
    <button type="submit" class="button primary" :disabled="busy || !text.trim()">
      {{ busy ? 'Working' : 'Send' }}
    </button>
    <p id="composer-hint" class="hint">Enter sends. Shift+Enter adds a line.</p>
  </form>
</template>
