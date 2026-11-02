<script setup>
/**
 * Sidebar group for adding commutes around any event: enter how long the
 * commute takes, press "Pick an event", then click an event on the month
 * view. A "Commute" event of that length is added right before and right
 * after it, on the same calendar. Picking ends after one event, on a second
 * press of the button, on Escape, or on a right-click.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatTime } from '../lib/dates.js';

const props = defineProps({
  addCommutes: { type: Function, required: true },
});
const picking = defineModel('picking', { type: Boolean, default: false });

const DURATION_KEY = 'calendar-commute-minutes-v1';

function storedMinutes() {
  try {
    const saved = Number(localStorage.getItem(DURATION_KEY));
    if (saved > 0) return saved;
  } catch {
    // storage unavailable — use the default
  }
  return 35;
}

const initial = storedMinutes();
const hours = ref(Math.floor(initial / 60));
const mins = ref(initial % 60);
// Blank fields count as 0, so "1 h" with the minutes cleared still works.
const minutes = computed(() => (Number(hours.value) || 0) * 60 + (Number(mins.value) || 0));
watch(minutes, (total) => {
  if (!(total > 0)) return;
  try {
    localStorage.setItem(DURATION_KEY, String(total));
  } catch {
    // storage unavailable — the duration lasts for this page load only
  }
});

const adding = ref(false);
const message = ref('');

function togglePicking() {
  if (!picking.value && !(minutes.value > 0)) {
    message.value = 'Enter how long the commute takes.';
    return;
  }
  message.value = '';
  picking.value = !picking.value;
}

function onKey(e) {
  if (e.key === 'Escape') picking.value = false;
}
// A right-click anywhere cancels picking, without opening the browser's menu.
function onContextMenu(e) {
  e.preventDefault();
  picking.value = false;
}
function stopListening() {
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('contextmenu', onContextMenu);
}
watch(picking, (on) => {
  if (!on) return stopListening();
  document.addEventListener('keydown', onKey);
  document.addEventListener('contextmenu', onContextMenu);
});
onBeforeUnmount(() => {
  stopListening();
  picking.value = false;
});

/** Called by the parent with the occurrence clicked while picking. */
async function pick(occ) {
  picking.value = false;
  if (occ.allDay) {
    message.value = "All-day events can't have commutes.";
    return;
  }
  const total = minutes.value;
  adding.value = true;
  message.value = '';
  const ok = await props.addCommutes(occ, total);
  adding.value = false;
  message.value = ok
    ? `Added commutes ${formatTime(new Date(+occ.start - total * 60_000))}–${formatTime(occ.start)} and ${formatTime(occ.end)}–${formatTime(new Date(+occ.end + total * 60_000))} around "${occ.summary}".`
    : "Couldn't add the commutes.";
}
defineExpose({ pick });
</script>

<template>
  <section class="mytime-panel appointment-panel commute-panel">
    <h2>Commutes</h2>

    <fieldset class="appointment-duration">
      <legend>Commute time</legend>
      <label class="field">
        <input v-model.number="hours" type="number" min="0" step="1" aria-label="Hours" />
        <span>hours</span>
      </label>
      <label class="field">
        <input v-model.number="mins" type="number" min="0" max="59" step="5" aria-label="Minutes" />
        <span>minutes</span>
      </label>
    </fieldset>

    <div class="mytime-actions">
      <button
        type="button"
        :class="picking ? 'nav-btn' : 'primary-btn'"
        :disabled="adding"
        @click="togglePicking"
      >
        {{ picking ? 'Cancel' : 'Pick an event' }}
      </button>
    </div>
    <p v-if="picking" class="status-line">Click an event to put commutes before and after it. Esc or right-click cancels.</p>
    <p v-else-if="adding" class="status-line">Adding commutes…</p>
    <p v-else-if="message" class="status-line">{{ message }}</p>
  </section>
</template>
