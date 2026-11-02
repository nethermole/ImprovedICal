/**
 * Appointment finder: for each day in a date range, finds the stretches
 * within a fixed time of day (say 9:00–17:00) that are free and long enough
 * for an appointment of a given length. An end time at or before the start
 * time means the window runs past midnight into the next day. All-day events
 * (holidays, birthdays, days off) don't count as busy; any timed event that
 * overlaps the window does.
 */
import { addDays, fromInputs, startOfDay, toDateInput } from './dates.js';

/** Longest range searched, so a typo in the year can't fetch a decade. */
export const MAX_DAYS = 366;

const MINUTE_MS = 60_000;
const QUARTER_HOUR_MS = 15 * MINUTE_MS;

/** Length of the daily window from `startTime` to `endTime`, in minutes. */
export function windowMinutes(startTime, endTime) {
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  const length = eh * 60 + em - (sh * 60 + sm);
  return length > 0 ? length : length + 24 * 60;
}

/**
 * `from`/`to` are inclusive `YYYY-MM-DD` dates, `startTime`/`endTime` are
 * `HH:MM` and `minutes` is the appointment length. Returns one
 * `{ start, end, openings, conflicts }` per day, in order: the day's window,
 * the free stretches in it at least `minutes` long (`{ start, end,
 * latestStart }`, see gaps()), and the timed
 * occurrences overlapping the window.
 *
 * Nothing is suggested before `now`: a window already under way starts at
 * `now` rounded up to the next quarter hour, and days whose window has
 * already ended are left out.
 */
export function findOpenings({ from, to, startTime, endTime, minutes }, occurrences, now = new Date()) {
  const timed = occurrences.filter((o) => !o.allDay);
  const earliest = new Date(Math.ceil(now / QUARTER_HOUR_MS) * QUARTER_HOUR_MS);
  const out = [];
  const last = fromInputs(to);
  for (let day = fromInputs(from); day <= last && out.length < MAX_DAYS; day = addDays(day, 1)) {
    const date = toDateInput(day);
    let start = fromInputs(date, startTime);
    let end = fromInputs(date, endTime);
    if (end <= start) end = addDays(end, 1);
    if (end <= now) continue;
    if (start < earliest) start = earliest;
    const conflicts = timed.filter((o) => o.start < end && o.end > start).sort((a, b) => a.start - b.start);
    out.push({ start, end, openings: gaps(start, end, conflicts, minutes * MINUTE_MS), conflicts });
  }
  return out;
}

/**
 * Free stretches of [start, end) between `busy` (sorted by start) at least
 * `length` ms long, each with `latestStart`: the last time an appointment of
 * that length can begin and still be over when the stretch ends.
 */
function gaps(start, end, busy, length) {
  const out = [];
  let cursor = start;
  for (const o of [...busy, { start: end, end }]) {
    const gapEnd = o.start < end ? o.start : end;
    if (gapEnd - cursor >= length) out.push({ start: cursor, end: gapEnd, latestStart: new Date(gapEnd - length) });
    if (o.end > cursor) cursor = o.end;
  }
  return out;
}

/** The day the last of `occurrences` starts, or null when there are none. */
export function lastDay(occurrences) {
  if (!occurrences.length) return null;
  return startOfDay(new Date(Math.max(...occurrences.map((o) => +o.start))));
}
