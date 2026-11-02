<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';

/**
 * Gear button opening a small account panel (same pattern as the MTG
 * cataloger's SettingsMenu): closes on an outside click or a second click.
 */
defineProps({
  username: { type: String, required: true },
  serverUrl: { type: String, required: true },
});
defineEmits(['sign-out']);
const hidePast = defineModel('hidePast', { type: Boolean, default: false });
const showCalendars = defineModel('showCalendars', { type: Boolean, default: true });
const showMyTime = defineModel('showMyTime', { type: Boolean, default: true });
const showFinder = defineModel('showFinder', { type: Boolean, default: true });
const showJobHours = defineModel('showJobHours', { type: Boolean, default: false });
const showCommutes = defineModel('showCommutes', { type: Boolean, default: true });
const tintOffDays = defineModel('tintOffDays', { type: Boolean, default: false });

const open = ref(false);
const container = ref(null);

function handlePointerDown(e) {
  if (container.value && !container.value.contains(e.target)) open.value = false;
}

watch(open, (isOpen) => {
  if (isOpen) document.addEventListener('mousedown', handlePointerDown);
  else document.removeEventListener('mousedown', handlePointerDown);
});
onBeforeUnmount(() => document.removeEventListener('mousedown', handlePointerDown));
</script>

<template>
  <div ref="container" class="settings-menu">
    <button
      type="button"
      class="settings-btn"
      aria-label="Account"
      :aria-expanded="open"
      @click="open = !open"
    >
      ⚙
    </button>
    <div v-if="open" class="settings-panel" role="menu">
      <p class="settings-status">Signed in as <strong>{{ username }}</strong></p>
      <p class="settings-status settings-status-muted">{{ serverUrl }}</p>
      <label class="checkbox-option settings-option">
        <input v-model="hidePast" type="checkbox" />
        Hide the past weeks
      </label>
      <label class="checkbox-option settings-option">
        <input v-model="showCalendars" type="checkbox" />
        Show the calendar list
      </label>
      <label class="checkbox-option settings-option">
        <input v-model="showMyTime" type="checkbox" />
        Show the MyTime import panel
      </label>
      <label class="checkbox-option settings-option">
        <input v-model="showFinder" type="checkbox" />
        Show the appointment finder
      </label>
      <label class="checkbox-option settings-option">
        <input v-model="showCommutes" type="checkbox" />
        Show the commute panel
      </label>
      <label class="checkbox-option settings-option">
        <input v-model="showJobHours" type="checkbox" />
        Show job hours per week
      </label>
      <label class="checkbox-option settings-option">
        <input v-model="tintOffDays" type="checkbox" />
        Tint days with no job shifts
      </label>
      <button type="button" class="settings-purge-btn" @click="$emit('sign-out')">Sign out</button>
    </div>
  </div>
</template>
