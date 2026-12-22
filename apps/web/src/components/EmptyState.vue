<script setup lang="ts">
defineProps<{ disabled: boolean }>();
defineEmits<{ pick: [text: string] }>();

const EXAMPLES = [
  { kind: 'Look something up', text: 'Show overdue invoices' },
  { kind: 'Make one change', text: 'Create a task for Priya to call the Acme lead tomorrow' },
  {
    kind: 'Several steps',
    text: 'Draft payment reminders for invoices more than two weeks late',
  },
  {
    kind: 'Only if',
    text: "If any of tomorrow's appointments are unconfirmed, text those contacts",
  },
  { kind: 'Needs a detail', text: "Cancel Sam's appointment" },
];
</script>

<template>
  <section class="empty" aria-labelledby="empty-title">
    <h2 id="empty-title">What should get done?</h2>
    <p>
      Describe it in your own words. You will see the steps as they run, and nothing is sent,
      removed or changed in bulk until you confirm it.
    </p>
    <ul class="examples">
      <li v-for="e in EXAMPLES" :key="e.text">
        <button type="button" class="example" :disabled="disabled" @click="$emit('pick', e.text)">
          <span class="example-kind">{{ e.kind }}</span>
          <span>{{ e.text }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>
