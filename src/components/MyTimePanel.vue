<script setup>
/**
 * Sidebar group for MyTime: a link to the MyTime schedule (when configured), the
 * "Load & copy schedule" bookmarklet, and a box to paste the copied schedule.
 * A paste is parsed into shifts, compared against the chosen calendar, and
 * applied on request: new shifts are created, changed ones updated, and
 * previously imported shifts no longer on the schedule removed. With "Add
 * commutes" checked, each shift also gets a "Commute" event before and after
 * it, including shifts imported earlier.
 */
import { computed, ref, watch } from 'vue';
import { MYTIME_BOOKMARKLET_HREF } from '../lib/mytimeBookmarklet.js';
import {
  COMMUTE_KEY,
  COMMUTE_MINUTES,
  parseSchedule,
  pickShiftCalendar,
  rememberedShiftCalendar,
  shiftDrafts,
  SHIFT_CALENDAR_KEY,
} from '../lib/mytimeSchedule.js';
import { BOOKMARKLET_SUMMARY_RE } from '../lib/mytimeBookmarklet.js';
import { log, logTime } from '../lib/log.js';

const props = defineProps({
  calendars: { type: Array, required: true },
  planImport: { type: Function, required: true },
  applyImport: { type: Function, required: true },
});

// Your employer's MyTime schedule page, from VITE_MYTIME_URL in .env.local (kept out
// of the repo). The link is hidden when it isn't set.
const MYTIME_URL = import.meta.env.VITE_MYTIME_URL || '';
const pasted = ref('');
const showBookmarkletHelp = ref(false);

const writable = computed(() => props.calendars.filter((c) => !c.readOnly));
const target = ref(rememberedShiftCalendar());

// Default to the remembered calendar, else one that looks like a work calendar.
watch(
  writable,
  (list) => {
    target.value = pickShiftCalendar(list, target.value);
  },
  { immediate: true }
);
watch(target, (url) => {
  try {
    localStorage.setItem(SHIFT_CALENDAR_KEY, url);
  } catch {
    // storage unavailable — falls back to the default next time
  }
});

function storedCommute() {
  try {
    return localStorage.getItem(COMMUTE_KEY) === '1';
  } catch {
    return false;
  }
}
const commute = ref(storedCommute());
watch(commute, (on) => {
  try {
    localStorage.setItem(COMMUTE_KEY, on ? '1' : '0');
  } catch {
    // storage unavailable — the setting lasts for this page load only
  }
});

const parsed = computed(() => parseSchedule(pasted.value));
const drafts = computed(() => shiftDrafts(parsed.value.shifts, { commute: commute.value }));

const plan = ref(null);
// UID -> 'new' | 'replace' | 'ignore' for each shift not imported before,
// and 'changed' | 'ignore' for each imported shift that changed.
const choices = ref({});
const planning = ref(false);
const applying = ref(false);
const message = ref('');
let planRequest = 0;

async function refreshPlan() {
  const request = ++planRequest;
  plan.value = null;
  if (!drafts.value.length || !target.value) return;
  planning.value = true;
  try {
    const result = await props.planImport(target.value, drafts.value, parsed.value.range);
    if (request === planRequest) {
      // Default: replace an event you already made for the shift, else add it.
      choices.value = Object.fromEntries([
        ...result.create.map(({ draft, match }) => [draft.uid, match ? 'replace' : 'new']),
        ...result.update.map(({ draft }) => [draft.uid, 'changed']),
      ]);
      plan.value = result;
    }
  } catch (err) {
    if (request === planRequest) message.value = `Couldn't check the calendar: ${err.message}`;
  } finally {
    if (request === planRequest) planning.value = false;
  }
}

watch(drafts, (list) => {
  if (!pasted.value.trim()) return;
  list = list.filter((d) => !d.shiftUid);
  const { range } = parsed.value;
  const summary = {
    lines: pasted.value.split('\n').filter((l) => l.trim()).length,
    bookmarklet: pasted.value.match(BOOKMARKLET_SUMMARY_RE)?.[0] ?? '(none — copied by hand or old bookmark)',
    commute: commute.value,
  };
  log(
    'mytime paste parsed',
    {
      ...summary,
      shifts: list.map((d) => `${d.uid} ${logTime(d.start)}–${logTime(d.end).slice(11)} ${d.summary}`),
      range: range && [logTime(range.start), logTime(range.end)],
    },
    { ...summary, shifts: list.length, rangeDays: range ? Math.round((range.end - range.start) / 86_400_000) : 0 }
  );
});

watch([drafts, target], () => {
  message.value = '';
  refreshPlan();
});

const changeCount = computed(() => {
  if (!plan.value) return 0;
  const kept = (list) => list.filter(({ draft }) => choices.value[draft.uid] !== 'ignore').length;
  return kept(plan.value.create) + kept(plan.value.update) + plan.value.remove.length;
});

const createEntry = (uid) => plan.value?.create.find(({ draft }) => draft.uid === uid);
const updateEntry = (uid) => plan.value?.update.find(({ draft }) => draft.uid === uid);

/** The choices a shift's badge cycles through, default first; [] when it has none. */
function choiceOrder(uid) {
  if (updateEntry(uid)) return ['changed', 'ignore'];
  const entry = createEntry(uid);
  if (!entry) return [];
  return entry.match ? ['replace', 'new', 'ignore'] : ['new', 'ignore'];
}

// New shifts with a matching event cycle replace → new → ignore, other new
// shifts new ↔ ignore, and changed shifts changed ↔ ignore.
function cycleChoice(uid) {
  const order = choiceOrder(uid);
  const next = order[(order.indexOf(choices.value[uid]) + 1) % order.length];
  // A shift's commutes follow it: ignored with it, back to their default with it.
  const legs = drafts.value.filter((d) => d.shiftUid === uid && choiceOrder(d.uid).length);
  const follow = Object.fromEntries(legs.map((d) => [d.uid, next === 'ignore' ? 'ignore' : choiceOrder(d.uid)[0]]));
  choices.value = { ...choices.value, ...follow, [uid]: next };
}

function choiceTitle(uid) {
  const match = createEntry(uid)?.match?.occurrence;
  const hint = match ? `Same times as your event "${match.summary}". ` : '';
  const what = {
    replace: 'Replace it with the imported shift.',
    new: match ? 'Add the shift alongside it.' : 'Add this shift.',
    changed: 'MyTime changed this shift; update the event to match.',
    ignore: updateEntry(uid) ? 'Leave the event as it is.' : "Don't import this shift.",
  }[choices.value[uid]];
  return `${hint}${what} Click to change.`;
}

async function apply() {
  applying.value = true;
  const count = changeCount.value;
  const failed = await props.applyImport(target.value, plan.value, choices.value);
  applying.value = false;
  if (failed) {
    message.value = `${failed} change${failed === 1 ? '' : 's'} failed; see the error above.`;
    refreshPlan();
  } else {
    message.value = `Calendar updated: ${count} change${count === 1 ? '' : 's'} applied.`;
    pasted.value = '';
  }
}

function clear() {
  pasted.value = '';
  message.value = '';
}

const dayFmt = new Intl.DateTimeFormat([], { weekday: 'short', month: 'short', day: 'numeric' });
const timeFmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
const when = (start, end) => `${dayFmt.format(start)}, ${timeFmt.format(start)}–${timeFmt.format(end)}`;
// Commutes sit between their shifts' lines, so their date would just repeat.
const label = (e) =>
  e.uid.includes('-commute-')
    ? `Commute ${timeFmt.format(e.start)}–${timeFmt.format(e.end)}`
    : when(e.start, e.end);

function status(draft) {
  if (!plan.value) return '';
  if (choiceOrder(draft.uid).length) return choices.value[draft.uid];
  return 'same';
}
</script>

<template>
  <section class="mytime-panel">
    <h2>MyTime</h2>
    <a v-if="MYTIME_URL" class="mytime-link" :href="MYTIME_URL" target="_blank" rel="noopener noreferrer">Open my MyTime schedule ↗</a>
    <div class="mytime-bookmarklet">
      <a
        class="nav-btn"
        :href="MYTIME_BOOKMARKLET_HREF"
        title="Drag to your bookmarks bar"
        @click.prevent="showBookmarkletHelp = !showBookmarkletHelp"
      >
        ⤓ Load &amp; copy schedule
      </a>
      <p class="status-line">
        Drag this to your bookmarks bar, then click the bookmark on your MyTime schedule. It loads every week and copies
        the schedule.
      </p>
      <p v-if="showBookmarkletHelp" class="status-line">
        It only works as a bookmark on the MyTime page, not clicked here. Can't drag it? Create a bookmark by hand and
        copy this link's address into its URL.
      </p>
    </div>

    <label class="field">
      <span>Paste schedule</span>
      <textarea
        v-model="pasted"
        rows="6"
        placeholder="Copy your schedule from MyTime (Ctrl+A, Ctrl+C) and paste it here"
        spellcheck="false"
      />
    </label>

    <template v-if="pasted">
      <p v-if="!drafts.length" class="status-line">No shifts found in the pasted text.</p>
      <template v-else>
        <label class="field">
          <span>Add to calendar</span>
          <select v-model="target">
            <option v-for="c in writable" :key="c.url" :value="c.url">{{ c.name }}</option>
          </select>
        </label>

        <label class="checkbox-option" :title="`A ${COMMUTE_MINUTES}-minute Commute event before and after each shift`">
          <input v-model="commute" type="checkbox" :disabled="applying" />
          Add commutes ({{ COMMUTE_MINUTES }} min each way)
        </label>

        <ul class="mytime-shifts">
          <li
            v-for="d in drafts"
            :key="d.uid"
            :class="[`mytime-shift-${status(d)}`, { 'mytime-commute': d.shiftUid }]"
          >
            <span>{{ label(d) }}</span>
            <button
              v-if="choiceOrder(d.uid).length"
              type="button"
              class="mytime-badge mytime-choice"
              :title="choiceTitle(d.uid)"
              :disabled="applying"
              @click="cycleChoice(d.uid)"
            >
              {{ choices[d.uid] }}
            </button>
            <span v-else-if="status(d) && status(d) !== 'same'" class="mytime-badge">{{ status(d) }}</span>
          </li>
          <li
            v-for="r in plan?.remove ?? []"
            :key="r.occurrence.uid"
            class="mytime-shift-removed"
            :class="{ 'mytime-commute': r.occurrence.uid.includes('-commute-') }"
          >
            <span>{{ label(r.occurrence) }}</span>
            <span class="mytime-badge">remove</span>
          </li>
        </ul>
      </template>
    </template>

    <p v-if="planning" class="status-line">Checking calendar…</p>
    <p v-else-if="plan && !changeCount" class="status-line">
      {{ plan.create.length || plan.update.length ? 'Every change is set to ignore.' : 'Calendar already matches this schedule.' }}
    </p>
    <p v-if="message" class="status-line">{{ message }}</p>

    <div v-if="pasted" class="mytime-actions">
      <button
        v-if="plan && changeCount"
        type="button"
        class="primary-btn"
        :disabled="applying"
        @click="apply"
      >
        {{ applying ? 'Updating…' : `Apply ${changeCount} change${changeCount === 1 ? '' : 's'}` }}
      </button>
      <button type="button" class="nav-btn" :disabled="applying" @click="clear">Clear</button>
    </div>
  </section>
</template>
