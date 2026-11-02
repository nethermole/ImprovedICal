<script setup>
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import { addDays, fromInputs, toDateInput, toTimeInput } from '../lib/dates.js';

/**
 * Modal for creating or editing one event. `occurrence` is an existing
 * occurrence (edit mode) or null with `day` set (create mode). In create
 * mode, `start`/`end` preset the times (default 9–10 AM on `day`).
 *
 * Recurring events edit the whole series' title/location/notes; their
 * times are read-only here (see updateEventIcs in icalEvents.js). Deleting
 * a recurring event deletes the entire series. Delete needs a 2-second hold.
 */
const props = defineProps({
  occurrence: { type: Object, default: null },
  day: { type: Date, default: null },
  start: { type: Date, default: null },
  end: { type: Date, default: null },
  calendars: { type: Array, required: true },
  busy: Boolean,
});
const emit = defineEmits(['save', 'delete', 'close']);

const isNew = !props.occurrence;
const writable = computed(() => props.calendars.filter((c) => !c.readOnly));
const sourceCalendar = props.calendars.find((c) => c.url === props.occurrence?.calendarUrl);
const readOnly = Boolean(sourceCalendar?.readOnly);
const recurring = Boolean(props.occurrence?.recurring);

function initialForm() {
  if (props.occurrence) {
    const o = props.occurrence;
    // All-day ends are exclusive internally; show the inclusive last day.
    const shownEnd = o.allDay ? addDays(o.end, -1) : o.end;
    return {
      summary: o.summary === '(No title)' ? '' : o.summary,
      location: o.location,
      description: o.description,
      allDay: o.allDay,
      startDate: toDateInput(o.start),
      startTime: toTimeInput(o.start),
      endDate: toDateInput(shownEnd),
      endTime: toTimeInput(o.end),
      calendarUrl: o.calendarUrl,
    };
  }
  return {
    summary: '',
    location: '',
    description: '',
    allDay: false,
    startDate: toDateInput(props.start ?? props.day),
    startTime: props.start ? toTimeInput(props.start) : '09:00',
    endDate: toDateInput(props.end ?? props.day),
    endTime: props.end ? toTimeInput(props.end) : '10:00',
    calendarUrl: writable.value[0]?.url ?? '',
  };
}

const form = reactive(initialForm());
const validation = ref('');

// Delete fires only after the button is held for HOLD_MS (mouse, touch, or
// Space/Enter); letting go early or sliding off cancels it.
const HOLD_MS = 2000;
const holding = ref(false);
let holdTimer = null;

function startHold() {
  if (holding.value || props.busy) return;
  holding.value = true;
  holdTimer = setTimeout(() => {
    holding.value = false;
    emit('delete', props.occurrence.resourceUrl);
  }, HOLD_MS);
}

function cancelHold() {
  clearTimeout(holdTimer);
  holding.value = false;
}

onBeforeUnmount(cancelHold);

function submit() {
  const start = form.allDay ? fromInputs(form.startDate) : fromInputs(form.startDate, form.startTime);
  const end = form.allDay ? addDays(fromInputs(form.endDate), 1) : fromInputs(form.endDate, form.endTime);
  if (end < start || (form.allDay && end <= start)) {
    validation.value = 'End must be after start.';
    return;
  }
  if (isNew && !form.calendarUrl) {
    validation.value = 'No writable calendar to save into.';
    return;
  }
  validation.value = '';
  emit('save', {
    resourceUrl: props.occurrence?.resourceUrl,
    calendarUrl: form.calendarUrl,
    summary: form.summary.trim() || 'New event',
    location: form.location.trim(),
    description: form.description.trim(),
    allDay: form.allDay,
    start,
    end,
  });
}
</script>

<template>
  <div class="modal-backdrop" @mousedown.self="emit('close')">
    <form class="modal-panel event-editor" @submit.prevent="submit" @keydown.esc="emit('close')">
      <h2>{{ isNew ? 'New event' : readOnly ? 'Event' : 'Edit event' }}</h2>

      <label class="field">
        <span>Title</span>
        <input v-model="form.summary" type="text" placeholder="New event" :disabled="readOnly" autofocus />
      </label>

      <label class="field">
        <span>Calendar</span>
        <select v-model="form.calendarUrl" :disabled="!isNew">
          <option v-for="cal in isNew ? writable : calendars" :key="cal.url" :value="cal.url">
            {{ cal.name }}
          </option>
        </select>
      </label>

      <label class="checkbox-option">
        <input v-model="form.allDay" type="checkbox" :disabled="readOnly || recurring" />
        All day
      </label>

      <div class="field-row">
        <label class="field">
          <span>Starts</span>
          <input v-model="form.startDate" type="date" required :disabled="readOnly || recurring" />
        </label>
        <label v-if="!form.allDay" class="field">
          <span>&nbsp;</span>
          <input v-model="form.startTime" type="time" required :disabled="readOnly || recurring" />
        </label>
      </div>

      <div class="field-row">
        <label class="field">
          <span>Ends</span>
          <input v-model="form.endDate" type="date" required :disabled="readOnly || recurring" />
        </label>
        <label v-if="!form.allDay" class="field">
          <span>&nbsp;</span>
          <input v-model="form.endTime" type="time" required :disabled="readOnly || recurring" />
        </label>
      </div>

      <label class="field">
        <span>Location</span>
        <input v-model="form.location" type="text" :disabled="readOnly" />
      </label>

      <label class="field">
        <span>Notes</span>
        <textarea v-model="form.description" rows="3" :disabled="readOnly" />
      </label>

      <p v-if="recurring" class="hint">
        Recurring event — changes apply to the whole series, and times can't be edited here yet.
      </p>
      <p v-if="validation" class="status-line sync-error">{{ validation }}</p>

      <div class="modal-actions">
        <button
          v-if="!isNew && !readOnly"
          type="button"
          class="confirm-delete-btn hold-delete-btn"
          :class="{ holding }"
          :disabled="busy"
          :title="recurring ? 'Hold for 2 seconds to delete the entire series' : 'Hold for 2 seconds to delete'"
          @pointerdown.left="startHold"
          @pointerup="cancelHold"
          @pointerleave="cancelHold"
          @pointercancel="cancelHold"
          @keydown.space.enter.prevent="!$event.repeat && startHold()"
          @keyup.space.enter="cancelHold"
          @blur="cancelHold"
          @contextmenu.prevent
        >
          <span>{{ holding ? 'Keep holding…' : recurring ? 'Delete series' : 'Delete' }}</span>
        </button>
        <span class="modal-actions-spacer" />
        <button type="button" class="secondary-btn" @click="emit('close')">
          {{ readOnly ? 'Close' : 'Cancel' }}
        </button>
        <button v-if="!readOnly" type="submit" class="primary-btn" :disabled="busy">
          {{ busy ? 'Saving…' : 'Save' }}
        </button>
      </div>
    </form>
  </div>
</template>
