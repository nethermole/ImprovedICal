<script setup>
import { computed, onUnmounted, ref } from 'vue';
import { addDays, formatTime, sameDay, startOfDay } from '../lib/dates.js';
import { layoutWeek } from '../lib/monthLayout.js';
import { isCommute } from '../lib/mytimeSchedule.js';

/**
 * 6-week month grid. Each event is listed on every day it touches; clicking
 * an empty part of a day starts a new event there, clicking an event opens it.
 * Within a week, events sit on a shared time axis and are as tall as the time
 * they cover (see monthLayout.js). A yellow line across today marks the
 * current time, kept up to date while the page sits open.
 */
const props = defineProps({
  month: { type: Date, required: true },
  days: { type: Array, required: true },
  occurrences: { type: Array, required: true },
  colors: { type: Object, required: true }, // calendarUrl -> color
  hidePast: { type: Boolean, default: false }, // drop weeks that ended before today
  // Appointment finder preview, or null: free stretches `{ windows: [{ start,
  // end, latestStart, full }] }` (`full` ones drawn bright, labelled with the
  // start times at the top) and picked appointment times `{ picks: [{ start,
  // end }] }`. Events are faded while it's shown.
  preview: { type: Object, default: null },
  // Calendar whose events are totalled in a column after each week (commutes
  // left out), or '' for no column.
  jobCalendar: { type: String, default: '' },
  // Calendar whose days without events (commutes don't count) get a blue
  // tint, or '' for no tint. Days after its last event aren't tinted: that's
  // `offDaysUntil` (its last event day found beyond the shown weeks) or the
  // last one shown, whichever is later.
  offDayCalendar: { type: String, default: '' },
  offDaysUntil: { type: Date, default: null },
  // Event picker mode (commute panel): hovering outlines an event, clicking
  // one emits `pick-event` instead of opening it, and empty days ignore clicks.
  picking: { type: Boolean, default: false },
});
const emit = defineEmits(['new-event', 'open-event', 'pick-event']);

function newEvent(day) {
  if (!props.picking) emit('new-event', day);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const now = ref(new Date());
const clock = setInterval(() => (now.value = new Date()), 30_000);
onUnmounted(() => clearInterval(clock));

/**
 * Time from now until the next timed event starts, as "1 hr 5 min" (hours
 * left out when under an hour), or '' when no shown event starts later.
 */
const untilNext = computed(() => {
  const t = +now.value;
  let next = Infinity;
  for (const o of props.occurrences) if (!o.allDay && +o.start > t && +o.start < next) next = +o.start;
  if (next === Infinity) return '';
  const mins = Math.ceil((next - t) / 60_000);
  const h = Math.floor(mins / 60);
  return `${h ? `${h} hr ` : ''}${mins % 60} min`;
});

function eventsOn(day) {
  const next = addDays(day, 1);
  return props.occurrences.filter(
    (o) => o.start < next && (o.end > day || (+o.end === +o.start && sameDay(o.start, day)))
  );
}

/**
 * Date, then the week's all-day rows, then its time axis (15-minute slots,
 * 2rem per hour). Built here because CSS `repeat(0, …)` is invalid and would
 * drop the whole template for weeks without all-day or timed events.
 */
function rowTemplate(allDayRows, slots) {
  return [
    'auto',
    allDayRows && `repeat(${allDayRows}, calc(1.35rem + 2px))`,
    slots && `repeat(${slots}, 0.5rem)`,
  ]
    .filter(Boolean)
    .join(' ');
}

const marks = computed(() => {
  const p = props.preview;
  if (!p) return [];
  const out = p.windows.map((w) => ({ ...w, pick: false }));
  // Over a full opening, a picked time is outlined so it stands out.
  const outlined = p.windows.some((w) => w.full);
  for (const { start, end } of p.picks) out.push({ start, end, pick: true, outlined });
  return out;
});

/** Hours of timed, non-commute events on the job calendar within [from, to). */
function jobHours(from, to) {
  let ms = 0;
  for (const o of props.occurrences) {
    if (o.calendarUrl !== props.jobCalendar || o.allDay) continue;
    if (isCommute(o)) continue;
    ms += Math.max(0, Math.min(+o.end, +to) - Math.max(+o.start, +from));
  }
  return ms / 3_600_000;
}

/** Last day the off-day tint reaches, or null when there's nothing to tint. */
const tintUntil = computed(() => {
  if (!props.offDayCalendar) return null;
  let last = props.offDaysUntil ? +props.offDaysUntil : -Infinity;
  for (const o of props.occurrences) {
    if (o.calendarUrl === props.offDayCalendar && !isCommute(o) && +o.start > last) last = +o.start;
  }
  return last === -Infinity ? null : startOfDay(new Date(last));
});

const cells = computed(() => {
  const out = [];
  const todayStart = startOfDay(now.value);
  for (let i = 0; i < props.days.length; i += 7) {
    if (props.hidePast && props.days[i + 6] < todayStart) continue;
    const week = props.days.slice(i, i + 7).map((day) => ({ day, events: eventsOn(day) }));
    const { allDayRows, slots, days } = layoutWeek(week, marks.value, now.value);
    week.forEach(({ day, events }, d) => {
      out.push({
        day,
        style: { gridTemplateRows: rowTemplate(allDayRows, slots), '--lanes': days[d].lanes },
        ...days[d],
        inMonth: day.getMonth() === props.month.getMonth(),
        isToday: sameDay(day, now.value),
        isOff:
          !!tintUntil.value &&
          day <= tintUntil.value &&
          !events.some((o) => o.calendarUrl === props.offDayCalendar && !isCommute(o)),
      });
    });
    if (props.jobCalendar) {
      const hours = jobHours(props.days[i], addDays(props.days[i], 7));
      out.push({ day: props.days[i], hours, hoursLabel: `${+hours.toFixed(2)} hr` });
    }
  }
  return out;
});

/**
 * Slots (0.5rem each) a chip needs before its second, end-time line fits:
 * two 1.15rem lines plus padding and the 2px gap (see .event-chip).
 */
const TWO_LINE_SLOTS = 6;

/** The event's end time; an event running past `day` names the day it ends on. */
function endTime(occ, day) {
  const weekday = sameDay(occ.end, day) ? '' : `${occ.end.toLocaleDateString([], { weekday: 'short' })} `;
  return `${weekday}${formatTime(occ.end)}`;
}

function label(occ, day, span) {
  if (occ.allDay) return occ.summary;
  // Only label the start time on the day the event begins. A chip too short
  // for the end-time line puts the end time after the start instead.
  if (!sameDay(occ.start, day)) return occ.summary;
  const end = span < TWO_LINE_SLOTS ? ` - ${endTime(occ, day)}` : '';
  return `${formatTime(occ.start)}${end} ${occ.summary}`;
}

/** The chip's end-time line, or '' when the chip is too short for it. */
function endLabel(occ, day, span) {
  if (occ.allDay || span < TWO_LINE_SLOTS) return '';
  return endTime(occ, day);
}

/** An opening's viable start times, e.g. "11:00 AM–11:30 AM". */
function startTimes(mark) {
  const latest = mark.latestStart;
  return latest && +latest > +mark.start ? `${formatTime(mark.start)}–${formatTime(latest)}` : formatTime(mark.start);
}

function isContinuation(occ, day) {
  return startOfDay(occ.start) < day;
}
</script>

<template>
  <div class="month-view" :class="{ 'month-view-hours': jobCalendar, 'month-view-picking': picking, 'month-view-previewing': preview }">
    <div v-for="name in WEEKDAYS" :key="name" class="month-weekday">{{ name }}</div>
    <div v-if="jobCalendar" class="month-weekday">Job</div>
    <template v-for="cell in cells" :key="(cell.hours === undefined ? '' : 'hours-') + cell.day.toISOString()">
    <div
      v-if="cell.hours !== undefined"
      class="month-hours"
      :class="{ 'month-hours-none': !cell.hours }"
      title="Job hours this week, not counting commutes"
    >
      {{ cell.hoursLabel }}
    </div>
    <div
      v-else
      class="month-cell"
      :class="{ 'month-cell-outside': !cell.inMonth, 'month-cell-today': cell.isToday, 'month-cell-off': cell.isOff }"
      :style="cell.style"
      @click.self="newEvent(cell.day)"
    >
      <span class="month-date" @click="newEvent(cell.day)">{{ cell.day.getDate() }}</span>
      <div
        v-for="{ mark, row, span } in cell.marked"
        :key="`${mark.pick ? 'pick' : 'range'}-${mark.start.toISOString()}`"
        class="appointment-preview"
        :class="{
          'appointment-preview-pick': mark.pick,
          'appointment-preview-full': mark.full,
          'appointment-preview-outlined': mark.outlined,
        }"
        :style="{ gridRow: `${row + 2} / span ${span}` }"
      >
        <template v-if="mark.pick && sameDay(mark.start, cell.day)">
          {{ formatTime(mark.start) }}–{{ formatTime(mark.end) }}
        </template>
        <template v-else-if="!mark.pick">
          <span v-if="mark.full && sameDay(mark.start, cell.day)" class="appointment-preview-label">
            {{ startTimes(mark) }}
          </span>
          <span v-if="sameDay(new Date(+mark.end - 1), cell.day)" class="appointment-preview-label appointment-preview-end">
            {{ formatTime(mark.end) }}
          </span>
        </template>
      </div>
      <div
        v-if="cell.now"
        class="month-now"
        :style="{ gridRow: cell.now.row + 2, '--frac': cell.now.frac }"
        :title="`Now: ${formatTime(now)}`"
      >
        <span v-if="untilNext" class="month-now-label">{{ untilNext }}</span>
      </div>
      <button
        v-for="{ occ, row, span, lane, over } in cell.placed"
        :key="occ.key"
        type="button"
        class="event-chip"
        :class="{
          'event-chip-allday': occ.allDay,
          'event-chip-continued': isContinuation(occ, cell.day),
          'event-chip-recurring': occ.recurring,
          'event-chip-over': over,
        }"
        :style="{
          '--event-color': colors[occ.calendarUrl],
          gridRow: `${row + 2} / span ${span}`,
          gridColumn: lane === null ? '1 / -1' : lane + 1,
        }"
        :title="occ.recurring ? `${occ.summary} (repeats)` : occ.summary"
        @click="$emit(picking ? 'pick-event' : 'open-event', occ)"
      >
        <svg v-if="occ.recurring" class="event-chip-repeat" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13 8a5 5 0 1 1-1.46-3.54" />
          <path d="M12 1.5v3.5H8.5" />
        </svg>
        <span class="event-chip-label">{{ label(occ, cell.day, span) }}</span>
        <span v-if="endLabel(occ, cell.day, span)" class="event-chip-label event-chip-end">
          {{ endLabel(occ, cell.day, span) }}
        </span>
      </button>
    </div>
    </template>
    <p v-if="!cells.length" class="month-empty status-line">Every week of this month is in the past.</p>
  </div>
</template>
