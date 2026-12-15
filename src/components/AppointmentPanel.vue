<script setup>
/**
 * Sidebar group for finding a free appointment time: given the hours of the
 * day you're available, how long the appointment is, and a date range (by
 * default today through the last event on the Job calendar), lists the free
 * stretches long enough for it on every shown calendar. Clicking "book" on
 * one opens the new-event editor at its start, for the appointment's length.
 * "Show openings on calendar" marks every free stretch on the month view.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { findOpenings, lastDay, MAX_DAYS, windowMinutes } from '../lib/appointmentFinder.js';
import { addDays, formatTime, fromInputs, startOfDay, toDateInput } from '../lib/dates.js';
import { pickShiftCalendar, rememberedShiftCalendar } from '../lib/mytimeSchedule.js';
import { log, logDev } from '../lib/log.js';

const props = defineProps({
  calendars: { type: Array, required: true },
  hidden: { type: Set, required: true },
  fetchOccurrences: { type: Function, required: true },
  changes: { type: Number, required: true }, // bumps when calendar data is re-fetched
});
const emit = defineEmits(['book', 'preview']);

/** Range end used when the Job calendar has nothing coming up. */
const FALLBACK_DAYS = 13;

const startTime = ref('09:00');
const endTime = ref('17:00');
const durationHours = ref(1);
const durationMinutes = ref(0);
// Blank fields count as 0, so "2 h" with the minutes cleared still works.
const minutes = computed(() => (Number(durationHours.value) || 0) * 60 + (Number(durationMinutes.value) || 0));
const from = ref(toDateInput(new Date()));
const to = ref('');
const showBusy = ref(false);
const showAll = ref(false);

const days = ref(null); // result of findOpenings, or null before a search
const searchedMinutes = ref(60); // the duration `days` was found for
const searching = ref(false);
const message = ref('');

const shown = computed(() => props.calendars.filter((c) => !props.hidden.has(c.url)));

// Default the range end to the last Job entry, once, unless already chosen.
let defaultLoaded = false;
watch(
  () => props.calendars,
  async (list) => {
    if (defaultLoaded || !list.length) return;
    defaultLoaded = true;
    const job = pickShiftCalendar(
      list.filter((c) => !c.readOnly),
      rememberedShiftCalendar()
    );
    const today = startOfDay(new Date());
    let last = null;
    try {
      if (job) last = lastDay(await props.fetchOccurrences([job], today, addDays(today, MAX_DAYS)));
    } catch (err) {
      log('appointment finder: job calendar lookup failed', { status: err?.status, message: err?.message });
    }
    if (!to.value) to.value = toDateInput(last && last >= today ? last : addDays(today, FALLBACK_DAYS));
  },
  { immediate: true }
);

function problem() {
  if (!from.value || !to.value || !startTime.value || !endTime.value) return 'Fill in both times and both dates.';
  if (!(minutes.value > 0)) return 'Enter how long the appointment takes.';
  if (minutes.value > windowMinutes(startTime.value, endTime.value)) {
    return 'The appointment is longer than the hours you gave.';
  }
  if (to.value < from.value) return 'The range ends before it starts.';
  const length = (fromInputs(to.value) - fromInputs(from.value)) / 86_400_000 + 1;
  if (length > MAX_DAYS) return `Pick a range of at most ${MAX_DAYS} days.`;
  return '';
}

let request = 0;
async function search() {
  const mine = ++request;
  message.value = problem();
  if (message.value) {
    days.value = null;
    return;
  }
  const query = {
    from: from.value,
    to: to.value,
    startTime: startTime.value,
    endTime: endTime.value,
    minutes: minutes.value,
  };
  searching.value = true;
  try {
    // One extra day so windows running past midnight see the next morning.
    const occurrences = await props.fetchOccurrences(
      shown.value.map((c) => c.url),
      fromInputs(query.from),
      addDays(fromInputs(query.to), 2)
    );
    if (mine !== request) return;
    days.value = findOpenings(query, occurrences);
    searchedMinutes.value = query.minutes;
    logDev('appointment finder: searched', {
      ...query,
      calendars: shown.value.map((c) => c.name),
      openings: days.value.reduce((n, d) => n + d.openings.length, 0),
      fullDays: days.value.filter((d) => !d.openings.length).length,
    });
  } catch (err) {
    if (mine === request) {
      days.value = null;
      message.value = `Couldn't check the calendars: ${err.message}`;
    }
  } finally {
    if (mine === request) searching.value = false;
  }
}

// Debounced, so typing a date or paging months doesn't fire a search per change.
let timer = null;
watch(
  [from, to, startTime, endTime, minutes, () => shown.value.map((c) => c.url).join(), () => props.changes],
  () => {
    clearTimeout(timer);
    timer = setTimeout(search, 400);
  }
);
onBeforeUnmount(() => clearTimeout(timer));

const openingCount = computed(() => days.value?.reduce((n, d) => n + d.openings.length, 0) ?? 0);
const fullDays = computed(() => days.value?.filter((d) => !d.openings.length).length ?? 0);

// One row per free stretch, plus (when asked) one per day with no room.
const rows = computed(() =>
  (days.value ?? []).flatMap((d) => {
    if (d.openings.length) return d.openings.map((o) => ({ ...o, busy: null }));
    return showBusy.value ? [{ start: d.start, end: d.end, busy: d.conflicts }] : [];
  })
);

// Start time picked within each opening (keyed by its start), changed by
// scrolling over its book button; defaults to the earliest start.
const picks = ref({});
watch(days, () => (picks.value = {}));
const QUARTER_HOUR_MS = 15 * 60_000;
const pickOf = (row) => picks.value[row.start.toISOString()] ?? row.start;
const endOf = (start) => new Date(+start + searchedMinutes.value * 60_000);

// What the month view shows: with showAll on, every opening in full (bright,
// labelled with its start times and end time) plus the hovered one's picked
// time; otherwise the hovered opening (pale) with its picked time.
const hovered = ref(null);
const openings = computed(() => (days.value ?? []).flatMap((d) => d.openings));
function previewOf() {
  const row = hovered.value;
  const windows = showAll.value ? openings.value : row ? [row] : [];
  if (!windows.length) return null;
  return {
    windows: windows.map(({ start, end, latestStart }) => ({ start, end, latestStart, full: showAll.value })),
    picks: row ? [{ start: pickOf(row), end: endOf(pickOf(row)) }] : [],
  };
}
watch(previewOf, (p) => emit('preview', p));
onBeforeUnmount(() => emit('preview', null));

/** Marks the hovered opening (or none, for null) on the month view. */
function preview(row) {
  hovered.value = row;
}

/** Moves the row's picked start a quarter hour later (down) or earlier (up). */
function nudge(row, event) {
  const current = +pickOf(row);
  const next =
    event.deltaY > 0
      ? Math.ceil((current + 1) / QUARTER_HOUR_MS) * QUARTER_HOUR_MS
      : Math.floor((current - 1) / QUARTER_HOUR_MS) * QUARTER_HOUR_MS;
  const clamped = new Date(Math.min(Math.max(next, +row.start), +row.latestStart));
  picks.value = { ...picks.value, [row.start.toISOString()]: clamped };
}

function book(row) {
  const start = pickOf(row);
  preview(null);
  emit('book', { start, end: endOf(start) });
}

function durationLabel(total) {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return [h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ');
}

const dayFmt =new Intl.DateTimeFormat([], { weekday: 'short', month: 'short', day: 'numeric' });
// A full day shows the hours checked; an opening shows the start times that
// still finish before the next event, e.g. "11:00 AM–11:30 AM".
function timesLabel(r) {
  if (r.busy) return `${formatTime(r.start)}–${formatTime(r.end)}`;
  return +r.latestStart > +r.start ? `${formatTime(r.start)}–${formatTime(r.latestStart)}` : formatTime(r.start);
}
const busyTitle = (busy) =>
  `No room: ${busy.map((o) => `${o.summary} (${formatTime(o.start)}–${formatTime(o.end)})`).join(', ')}`;
</script>

<template>
  <section class="mytime-panel appointment-panel">
    <h2>Appointment finder</h2>

    <label class="field">
      <span>Available from</span>
      <input v-model="startTime" type="time" required />
    </label>
    <label class="field">
      <span>Available until</span>
      <input v-model="endTime" type="time" required />
    </label>
    <fieldset class="appointment-duration">
      <legend>Duration</legend>
      <label class="field">
        <input v-model.number="durationHours" type="number" min="0" step="1" aria-label="Hours" />
        <span>hours</span>
      </label>
      <label class="field">
        <input v-model.number="durationMinutes" type="number" min="0" max="59" step="5" aria-label="Minutes" />
        <span>minutes</span>
      </label>
    </fieldset>
    <label class="field">
      <span>First day</span>
      <input v-model="from" type="date" required />
    </label>
    <label class="field">
      <span>Last day</span>
      <input v-model="to" type="date" required />
    </label>
    <p class="status-line">Checks your shown calendars. All-day events don't count as busy.</p>

    <p v-if="message" class="status-line">{{ message }}</p>
    <p v-else-if="searching && !days" class="status-line">Checking calendars…</p>
    <template v-else-if="days">
      <p class="status-line">
        {{ openingCount }} opening{{ openingCount === 1 ? '' : 's' }}, {{ fullDays }} full
        day{{ fullDays === 1 ? '' : 's' }}{{ searching ? ' · checking…' : '' }}
      </p>
      <label v-if="openingCount" class="checkbox-option">
        <input v-model="showAll" type="checkbox" />
        Show openings on calendar
      </label>
      <label v-if="fullDays" class="checkbox-option">
        <input v-model="showBusy" type="checkbox" />
        Show full days
      </label>
      <p v-if="openingCount" class="status-line">Times shown are when the appointment can start.</p>
      <ul v-if="rows.length" class="mytime-shifts appointment-list">
        <li
          v-for="r in rows"
          :key="r.start.toISOString()"
          :class="r.busy ? 'mytime-shift-ignore' : 'mytime-shift-new'"
          :title="r.busy ? busyTitle(r.busy) : `Free ${formatTime(r.start)}–${formatTime(r.end)}`"
        >
          <span class="appointment-when">
            <span>{{ dayFmt.format(r.start) }}</span>
            <span>{{ timesLabel(r) }}</span>
          </span>
          <span v-if="r.busy" class="mytime-badge">full</span>
          <button
            v-else
            type="button"
            class="mytime-badge mytime-choice"
            :title="`Create a ${durationLabel(searchedMinutes)} event starting ${formatTime(pickOf(r))}. Scroll to change the time.`"
            @click="book(r)"
            @mouseenter="preview(r)"
            @mouseleave="preview(null)"
            @focus="preview(r)"
            @blur="preview(null)"
            @wheel.prevent="nudge(r, $event)"
          >
            {{ +pickOf(r) === +r.start ? 'book' : formatTime(pickOf(r)) }}
          </button>
        </li>
      </ul>
    </template>
  </section>
</template>
