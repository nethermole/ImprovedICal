<script setup>
/** Sidebar of the account's calendars, each with a visibility checkbox. */
defineProps({
  calendars: { type: Array, required: true },
  hidden: { type: Set, required: true },
});
defineEmits(['toggle']);
</script>

<template>
  <section class="calendar-list">
    <h2>Calendars</h2>
    <p v-if="!calendars.length" class="empty-state">No calendars found.</p>
    <label v-for="cal in calendars" :key="cal.url" class="checkbox-option">
      <input type="checkbox" :checked="!hidden.has(cal.url)" @change="$emit('toggle', cal.url)" />
      <span class="calendar-swatch" :style="{ background: cal.color }" />
      <span class="calendar-name">{{ cal.name }}</span>
      <span v-if="cal.readOnly" class="calendar-readonly" title="Read-only">🔒</span>
    </label>
  </section>
</template>
