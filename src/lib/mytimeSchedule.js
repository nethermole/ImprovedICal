/**
 * Parses text copied from the MyTime (UKG) "My schedule" page into
 * shifts, and turns shifts into event drafts with stable UIDs so importing the
 * same schedule twice updates events instead of duplicating them.
 *
 * The copied text looks like this (blank lines dropped):
 *
 *   October 2026                 ← month header; gives the year
 *   Sun / Mon / … / 27 / 28 / …  ← month grid; ignored (never followed by shifts)
 *   Load more
 *   Sat / 10                     ← day entry: weekday line, then day-of-month line
 *   9:30 AM-6:30 PM [9.00]       ← shift, with hours in brackets
 *   October 11 - 17              ← week heading
 *   Sun / 11 / Today
 *   2:30 PM-6:30 PM [4.00]       ← the same shift can be listed twice; deduped
 *   0000/00/00000/Department/Job Title   ← job for the shift above
 *   Mon / 26
 *   8:00 AM-5:00 PM [9.00]       ← a shift with a break: the whole span, then
 *   8:00 AM-12:00 PM [4.00] / job / 12:00 PM-1:00 PM [1.00] / Break / 1:00 PM-5:00 PM [4.00] / job
 *                                  its segments; all merged into one shift
 *   Sat / 24 / Open shifts are available
 *   November 01 - 07             ← later weeks may be listed with no shifts
 *   Thu / 26 / Thanksgiving Day  ← holidays appear as day entries with no shift
 *
 * Times are taken as local time in the browser's time zone.
 */

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const MONTH_YEAR_RE = /^([A-Za-z]+)\s+(\d{4})$/;
const WEEK_RE = /^([A-Za-z]+)\s+(\d{1,2})\s*-\s*(?:([A-Za-z]+)\s+)?(\d{1,2})$/;
const WEEKDAY_RE = /^(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/i;
const DAY_NUM_RE = /^\d{1,2}$/;
const SHIFT_RE = /^(\d{1,2}):(\d{2})\s*([AP]M)\s*-\s*(\d{1,2}):(\d{2})\s*([AP]M)(?:\s*\[(\d+(?:\.\d+)?)\])?$/i;
const JOB_RE = /^\d+(?:\/[^/]+){2,}$/;

export const SHIFT_UID_PREFIX = 'mytime-';

/** localStorage key for the calendar shifts were last imported into. */
export const SHIFT_CALENDAR_KEY = 'calendar-mytime-target-v1';

/**
 * The calendar shifts go into: `remembered` (a URL) if it's among `writable`,
 * else one that looks like a work calendar, else the first.
 */
export function pickShiftCalendar(writable, remembered) {
  if (writable.some((c) => c.url === remembered)) return remembered;
  return (writable.find((c) => /work|job/i.test(c.name)) ?? writable[0])?.url ?? '';
}

/** The remembered shift calendar URL, or '' when none or storage is blocked. */
export function rememberedShiftCalendar() {
  try {
    return localStorage.getItem(SHIFT_CALENDAR_KEY) ?? '';
  } catch {
    return '';
  }
}

const DAY_MS = 86_400_000;

function monthIndex(name) {
  const lower = name.toLowerCase();
  return lower.length >= 3 ? MONTHS.findIndex((m) => m.startsWith(lower)) : -1;
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** The date with day-of-month `day` falling on `weekday` that's nearest `anchor`, or null. */
function resolveDay(weekday, day, anchor) {
  let best = null;
  for (let offset = -1; offset <= 1; offset++) {
    const d = new Date(anchor.getFullYear(), anchor.getMonth() + offset, day);
    if (d.getDate() !== day || d.getDay() !== weekday) continue;
    if (!best || Math.abs(d - anchor) < Math.abs(best - anchor)) best = d;
  }
  return best && Math.abs(best - anchor) < 45 * DAY_MS ? best : null;
}

/** The date for `month`/`day` in whichever year puts it nearest `anchor`. */
function nearestYear(month, day, anchor) {
  const candidates = [-1, 0, 1].map((o) => new Date(anchor.getFullYear() + o, month, day));
  return candidates.reduce((a, b) => (Math.abs(b - anchor) < Math.abs(a - anchor) ? b : a));
}

function at(day, hour12, minute, meridiem) {
  const hour = (hour12 % 12) + (meridiem.toUpperCase() === 'PM' ? 12 : 0);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
}

/**
 * Sorts shifts and merges same-day ones that overlap or touch. A shift with a
 * lunch or break is listed as the whole span and then as its segments
 * (8:00 AM-5:00 PM, then 8-12, 12-1 "Break", 1-5), and is one stretch of work.
 * The merged shift keeps the hours of a listed shift covering the whole span,
 * else the span's length, and the first job listed.
 */
function mergeSegments(shifts) {
  const sorted = [...shifts].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const s of sorted) {
    const prev = merged[merged.length - 1];
    if (!prev || +prev.day !== +s.day || s.start > prev.end) {
      merged.push({ ...s, covered: true });
      continue;
    }
    if (s.end > prev.end) {
      prev.end = s.end;
      prev.covered = false;
    }
    prev.job ??= s.job;
  }
  return merged.map(({ covered, ...s }) =>
    covered ? s : { ...s, hours: ((s.end - s.start) / 3_600_000).toFixed(2) },
  );
}

/**
 * Returns { shifts, range }. Each shift is { day, start, end, hours, job };
 * `range` is { start, end } (end exclusive), the stretch of days the paste
 * covers — every shift on those days is listed, so an imported shift in the
 * range that's missing from the paste has been removed from the schedule.
 * `range` is null when no shifts were found.
 */
export function parseSchedule(text, now = new Date()) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let anchor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let current = null; // date of the day entry shifts are being read for
  let lastShift = null;
  const shifts = [];
  const weeks = []; // { start, end } per week heading, end exclusive

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const monthYear = line.match(MONTH_YEAR_RE);
    if (monthYear && monthIndex(monthYear[1]) >= 0) {
      anchor = new Date(Number(monthYear[2]), monthIndex(monthYear[1]), 1);
      current = null;
      continue;
    }

    const week = line.match(WEEK_RE);
    if (week && monthIndex(week[1]) >= 0) {
      const start = nearestYear(monthIndex(week[1]), Number(week[2]), anchor);
      const endMonth = week[3] ? monthIndex(week[3]) : start.getMonth() + (Number(week[4]) < start.getDate() ? 1 : 0);
      const end = new Date(start.getFullYear() + (endMonth < start.getMonth() ? 1 : 0), endMonth, Number(week[4]));
      weeks.push({ start, end: addDays(end, 1) });
      anchor = start;
      current = null;
      continue;
    }

    if (WEEKDAY_RE.test(line) && DAY_NUM_RE.test(lines[i + 1] ?? '')) {
      const weekday = WEEKDAYS.indexOf(line.slice(0, 3).toLowerCase());
      const day = resolveDay(weekday, Number(lines[i + 1]), anchor);
      i += 1;
      current = day;
      lastShift = null;
      if (day) anchor = day;
      continue;
    }

    const shift = line.match(SHIFT_RE);
    if (shift && current) {
      const start = at(current, Number(shift[1]), Number(shift[2]), shift[3]);
      let end = at(current, Number(shift[4]), Number(shift[5]), shift[6]);
      if (end <= start) end = at(addDays(current, 1), Number(shift[4]), Number(shift[5]), shift[6]); // overnight
      const duplicate = shifts.find((s) => +s.start === +start && +s.end === +end);
      lastShift = duplicate ?? { day: current, start, end, hours: shift[7] ?? null, job: null };
      if (!duplicate) shifts.push(lastShift);
      continue;
    }

    if (JOB_RE.test(line) && lastShift) {
      lastShift.job = line;
    }
  }

  if (!shifts.length) return { shifts, range: null };

  // The range runs from the week of the first shift through the week of the
  // last. Later weeks listed without shifts are usually just not published
  // yet, so they're left out rather than treated as days off. The first shift
  // may come before any week heading (the list starts mid-week); then the
  // range starts on its day.
  shifts.splice(0, shifts.length, ...mergeSegments(shifts));
  const weekOf = (day) => weeks.find((w) => day >= w.start && day < w.end);
  const first = shifts[0].day;
  const last = shifts[shifts.length - 1].day;
  return {
    shifts,
    range: { start: weekOf(first)?.start ?? first, end: weekOf(last)?.end ?? addDays(last, 1) },
  };
}

const pad = (n) => String(n).padStart(2, '0');

function ymd(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 12-hour hh:mm, e.g. "09:30" for 9:30 AM and "06:30" for 6:30 PM. */
function hhmm(date) {
  return `${pad(date.getHours() % 12 || 12)}:${pad(date.getMinutes())}`;
}

/** Length of the "Commute" events put before and after each shift. */
export const COMMUTE_MINUTES = 35;

/** localStorage key for the "add commutes" checkbox. */
export const COMMUTE_KEY = 'calendar-mytime-commute-v1';

/** True for a commute: a MyTime commute leg, or any event titled "Commute". */
export function isCommute(occurrence) {
  return occurrence.uid?.includes('-commute-') || /^commute$/i.test(occurrence.summary?.trim() ?? '');
}

/**
 * Event drafts for a parsed schedule, each with a UID derived from the shift's
 * date and its order within that day (`mytime-2026-10-11-1`). With `commute`,
 * each shift is preceded and followed by a COMMUTE_MINUTES "Commute" draft
 * (`mytime-2026-10-11-1-commute-to` / `-commute-from`) whose `shiftUid`
 * names the shift.
 */
export function shiftDrafts(shifts, { commute = false } = {}) {
  const perDay = new Map();
  const commuteMs = COMMUTE_MINUTES * 60_000;
  return shifts.flatMap((s) => {
    const key = ymd(s.day);
    const n = (perDay.get(key) ?? 0) + 1;
    perDay.set(key, n);
    const uid = `${SHIFT_UID_PREFIX}${key}-${n}`;
    const shift = {
      uid,
      summary: `Job ${hhmm(s.start)}-${hhmm(s.end)}`,
      description: [s.hours && `Hours: ${s.hours}`, s.job, 'Imported from MyTime'].filter(Boolean).join('\n'),
      location: '',
      allDay: false,
      start: s.start,
      end: s.end,
    };
    if (!commute) return [shift];
    const leg = (dir, start) => ({
      uid: `${uid}-commute-${dir}`,
      shiftUid: uid,
      summary: 'Commute',
      description: `${dir === 'to' ? 'To' : 'From'} work\nImported from MyTime`,
      location: '',
      allDay: false,
      start,
      end: new Date(+start + commuteMs),
    });
    return [leg('to', new Date(+s.start - commuteMs)), shift, leg('from', s.end)];
  });
}
