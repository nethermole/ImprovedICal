<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useCalendar } from './composables/useCalendar.js';
import { addDays, addMonths, formatMonth, startOfDay, startOfMonth } from './lib/dates.js';
import { MAX_DAYS } from './lib/appointmentFinder.js';
import { isCommute, pickShiftCalendar, rememberedShiftCalendar } from './lib/mytimeSchedule.js';
import { log } from './lib/log.js';
import LoginForm from './components/LoginForm.vue';
import AccountMenu from './components/AccountMenu.vue';
import CalendarList from './components/CalendarList.vue';
import MonthView from './components/MonthView.vue';
import MyTimePanel from './components/MyTimePanel.vue';
import AppointmentPanel from './components/AppointmentPanel.vue';
import CommutePanel from './components/CommutePanel.vue';
import EventEditor from './components/EventEditor.vue';

const cal = useCalendar();
const {
  status,
  account,
  calendars,
  hidden,
  month,
  grid,
  occurrences,
  syncing,
  lastSynced,
  error,
  changes,
} = cal;

// { occurrence } to edit, { day, start?, end? } to create, or null when closed.
const editing = ref(null);
const saving = ref(false);
// Appointment finder opening shown on the month view while its book button is hovered.
const preview = ref(null);
// Commute panel's event picker mode, and the panel itself to hand picks to.
const pickingCommute = ref(false);
const commutePanel = ref(null);

/** A checkbox setting remembered on this device. */
function storedFlag(key, fallback) {
  let initial = fallback;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null) initial = saved === '1';
  } catch {
    // storage unavailable — use the default
  }
  const flag = ref(initial);
  watch(flag, (on) => {
    try {
      localStorage.setItem(key, on ? '1' : '0');
    } catch {
      // storage unavailable — the setting lasts for this page load only
    }
  });
  return flag;
}

const hidePast = storedFlag('calendar-hide-past-v1', false);
const showCalendars = storedFlag('calendar-show-calendars-v1', true);
const showMyTime = storedFlag('calendar-show-mytime-v1', true);
const showFinder = storedFlag('calendar-show-finder-v1', true);
const showJobHours = storedFlag('calendar-show-job-hours-v1', false);
const showCommutes = storedFlag('calendar-show-commutes-v1', true);
const tintOffDays = storedFlag('calendar-tint-off-days-v1', false);

// The calendar MyTime shifts go into, totalled per week when showJobHours is on
// and used for the off-day tint when tintOffDays is on.
const jobCalendar = computed(() =>
  pickShiftCalendar(
    calendars.value.filter((c) => !c.readOnly),
    rememberedShiftCalendar()
  )
);

// Last day with a (non-commute) Job event from today on, so the off-day tint
// stops there even when it's beyond the shown weeks. Looked up again after
// every re-fetch, since a sync or import can move it.
const lastJobDay = ref(null);
let jobLookup = 0;
watch(
  [tintOffDays, jobCalendar, changes],
  async ([on, job]) => {
    const lookup = ++jobLookup;
    if (!on || !job) {
      lastJobDay.value = null;
      return;
    }
    const today = startOfDay(new Date());
    try {
      const found = (await cal.fetchOccurrences([job], today, addDays(today, MAX_DAYS))).filter((o) => !isCommute(o));
      if (lookup !== jobLookup) return;
      lastJobDay.value = found.length ? startOfDay(new Date(Math.max(...found.map((o) => +o.start)))) : null;
    } catch (err) {
      log('off-day tint: job calendar lookup failed', { status: err?.status, message: err?.message });
    }
  },
  { immediate: true }
);

const colors = computed(() => Object.fromEntries(calendars.value.map((c) => [c.url, c.color])));
const syncLabel = computed(() => {
  if (syncing.value) return 'Syncing…';
  return lastSynced.value ? `Synced ${lastSynced.value.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
});

async function onSave(draft) {
  saving.value = true;
  const ok = await cal.saveEvent(draft);
  saving.value = false;
  if (ok) editing.value = null;
}

async function onDelete(resourceUrl) {
  saving.value = true;
  const ok = await cal.removeEvent(resourceUrl);
  saving.value = false;
  if (ok) editing.value = null;
}

onMounted(cal.resume);
</script>

<template>
  <div class="app">
    <header class="app-header">
      <h1>Calendar</h1>
      <div v-if="status === 'ready'" class="app-header-actions">
        <div class="month-nav">
          <button type="button" class="nav-btn" aria-label="Previous month" @click="month = addMonths(month, -1)">‹</button>
          <button type="button" class="nav-btn" @click="month = startOfMonth(new Date())">Today</button>
          <button type="button" class="nav-btn" aria-label="Next month" @click="month = addMonths(month, 1)">›</button>
        </div>
        <button
          type="button"
          class="settings-btn"
          aria-label="Sync now"
          title="Sync now"
          :disabled="syncing"
          @click="cal.sync({ full: true })"
        >
          ⟳
        </button>
        <AccountMenu
          v-model:hide-past="hidePast"
          v-model:show-calendars="showCalendars"
          v-model:show-my-time="showMyTime"
          v-model:show-finder="showFinder"
          v-model:show-job-hours="showJobHours"
          v-model:show-commutes="showCommutes"
          v-model:tint-off-days="tintOffDays"
          :username="account.username"
          :server-url="account.serverUrl"
          @sign-out="cal.signOut"
        />
      </div>
    </header>

    <LoginForm
      v-if="status !== 'ready'"
      :connecting="status === 'connecting'"
      :error="error"
      @sign-in="cal.signIn"
    />

    <template v-else>
      <div class="month-heading">
        <h2>{{ formatMonth(month) }}</h2>
        <span class="status-line">{{ syncLabel }}</span>
      </div>
      <p v-if="error" class="status-line sync-error">{{ error }}</p>

      <div class="calendar-layout">
        <aside class="sidebar">
          <CalendarList v-if="showCalendars" :calendars="calendars" :hidden="hidden" @toggle="cal.toggleCalendar" />
          <MyTimePanel
            v-if="showMyTime"
            :calendars="calendars"
            :plan-import="cal.planShiftImport"
            :apply-import="cal.applyShiftImport"
          />
          <AppointmentPanel
            v-if="showFinder"
            :calendars="calendars"
            :hidden="hidden"
            :fetch-occurrences="cal.fetchOccurrences"
            :changes="changes"
            @book="({ start, end }) => (editing = { day: start, start, end })"
            @preview="(p) => (preview = p)"
          />
          <CommutePanel
            v-if="showCommutes"
            ref="commutePanel"
            v-model:picking="pickingCommute"
            :add-commutes="cal.addCommutes"
          />
        </aside>
        <MonthView
          :month="month"
          :days="grid.days"
          :occurrences="occurrences"
          :colors="colors"
          :hide-past="hidePast"
          :job-calendar="showJobHours ? jobCalendar : ''"
          :off-day-calendar="tintOffDays ? jobCalendar : ''"
          :off-days-until="lastJobDay"
          :preview="preview"
          :picking="pickingCommute"
          @new-event="(day) => (editing = { day })"
          @open-event="(occurrence) => (editing = { occurrence })"
          @pick-event="(occurrence) => commutePanel?.pick(occurrence)"
        />
      </div>
    </template>

    <EventEditor
      v-if="editing"
      :key="editing.occurrence?.key ?? editing.day?.toISOString()"
      :occurrence="editing.occurrence ?? null"
      :day="editing.day ?? null"
      :start="editing.start ?? null"
      :end="editing.end ?? null"
      :calendars="calendars"
      :busy="saving"
      @save="onSave"
      @delete="onDelete"
      @close="editing = null"
    />
  </div>
</template>
