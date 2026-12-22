<script setup lang="ts">
defineProps<{ message: string; nearest: { id: string; name: string }[] }>();
</script>

<template>
  <section class="card unsupported" aria-label="Not supported">
    <p>{{ message }}</p>
    <template v-if="nearest.length">
      <h3>Closest things I can do</h3>
      <ul>
        <li v-for="a in nearest" :key="a.id">{{ a.name }}</li>
      </ul>
    </template>
  </section>
</template>
