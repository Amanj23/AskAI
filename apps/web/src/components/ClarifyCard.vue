<script setup lang="ts">
defineProps<{ question: string; options: string[]; disabled: boolean }>();
defineEmits<{ choose: [option: string] }>();
</script>

<template>
  <section class="card clarify" aria-label="Question from Ask AI">
    <p class="question">{{ question }}</p>
    <ul v-if="options.length" class="options">
      <li v-for="o in options" :key="o">
        <button
          type="button"
          class="button option"
          :disabled="disabled"
          @click="$emit('choose', o)"
        >
          {{ o }}
        </button>
      </li>
    </ul>
    <p v-if="!disabled" class="hint">You can also type your answer.</p>
  </section>
</template>
