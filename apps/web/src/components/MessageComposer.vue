<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { composerHeight } from '../format.ts';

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

// Grow with the text (typing, a long paste) up to 40% of the window, then scroll; shrink back after sending.
watch(text, async () => {
  await nextTick();
  const el = input.value;
  if (!el) return;
  el.style.height = 'auto';
  const border = el.offsetHeight - el.clientHeight;
  const fit = composerHeight(el.scrollHeight + border, window.innerHeight * 0.4);
  el.style.height = `${fit.height}px`;
  el.style.overflowY = fit.scroll ? 'auto' : 'hidden';
});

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
