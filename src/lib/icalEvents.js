/**
 * iCalendar (RFC 5545) handling on top of ical.js: expanding a stored
 * resource into concrete occurrences for display, and producing the text to
 * PUT back when creating or editing an event.
 *
 * Date convention used throughout the app: an event's `start`/`end` are JS
 * Dates with `end` exclusive. For all-day events both are local midnights, so
 * a single-day all-day event on Mar 3 is { start: Mar 3 00:00, end: Mar 4 00:00 }.
 */
import ICAL from 'ical.js';

// Hard stop on recurrence expansion, so a malformed or unbounded rule (e.g.
// FREQ=SECONDLY) can't hang the tab.
const MAX_ITERATIONS = 5000;

function registerTimezones(vcalendar) {
  for (const vtz of vcalendar.getAllSubcomponents('vtimezone')) {
    const tzid = vtz.getFirstPropertyValue('tzid');
    if (tzid && !ICAL.TimezoneService.has(tzid)) ICAL.TimezoneService.register(vtz);
  }
}

function parseCalendar(ics) {
  const vcalendar = new ICAL.Component(ICAL.parse(ics));
  registerTimezones(vcalendar);
  return vcalendar;
}

function findMaster(vcalendar) {
  const vevents = vcalendar.getAllSubcomponents('vevent');
  return vevents.find((v) => !v.hasProperty('recurrence-id')) ?? vevents[0] ?? null;
}

function occurrence(resource, item, startTime, endTime, recurring, recurrenceId) {
  const start = startTime.toJSDate();
  // An event with neither DTEND nor DURATION lasts zero time (timed) or one
  // day (all-day) per RFC 5545 §3.6.1.
  let end = endTime ? endTime.toJSDate() : new Date(start);
  if (startTime.isDate && end <= start) end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);

  return {
    key: `${resource.url}#${recurrenceId ?? ''}`,
    resourceUrl: resource.url,
    calendarUrl: resource.calendarUrl,
    uid: item.uid,
    summary: item.summary || '(No title)',
    location: item.location || '',
    description: item.description || '',
    start,
    end,
    allDay: startTime.isDate,
    // Stored as UTC; calendar apps show these in GMT.
    utc: !startTime.isDate && startTime.zone === ICAL.Timezone.utcTimezone,
    recurring,
  };
}

/**
 * Concrete occurrences of one stored resource that overlap [rangeStart,
 * rangeEnd). Recurring events are expanded with their overridden instances
 * (RECURRENCE-ID components) applied.
 */
export function expandResource(resource, rangeStart, rangeEnd) {
  const vcalendar = parseCalendar(resource.ics);
  const vevents = vcalendar.getAllSubcomponents('vevent');
  const masterComp = findMaster(vcalendar);
  if (!masterComp) return [];

  const master = new ICAL.Event(masterComp);
  const overlaps = (s, e) => s < rangeEnd && (e > rangeStart || (+e === +s && s >= rangeStart));

  if (!master.isRecurring()) {
    const occ = occurrence(resource, master, master.startDate, master.endDate, false, null);
    return overlaps(occ.start, occ.end) ? [occ] : [];
  }

  for (const comp of vevents) {
    if (comp !== masterComp && comp.hasProperty('recurrence-id')) {
      master.relateException(new ICAL.Event(comp));
    }
  }

  const results = [];
  const iterator = master.iterator();
  for (let i = 0, next; i < MAX_ITERATIONS && (next = iterator.next()); i++) {
    const details = master.getOccurrenceDetails(next);
    const occ = occurrence(
      resource,
      details.item,
      details.startDate,
      details.endDate,
      true,
      details.recurrenceId.toString()
    );
    if (occ.start >= rangeEnd) break;
    if (overlaps(occ.start, occ.end)) results.push(occ);
  }
  return results;
}

/** The browser's IANA time zone (e.g. "America/New_York"), or null. */
export function localTimezoneId() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** The browser zone's UTC offset in minutes at instant `ms`. */
const offsetAt = (ms) => -new Date(ms).getTimezoneOffset();

/** Each change of the local UTC offset in [fromMs, toMs): { at, from, to }. */
function offsetChanges(fromMs, toMs) {
  const changes = [];
  for (let t = fromMs; t < toMs; t += DAY_MS) {
    const next = Math.min(t + DAY_MS, toMs);
    if (offsetAt(t) === offsetAt(next)) continue;
    // Binary search, in whole minutes, for the first instant on the new offset.
    let lo = t / MINUTE_MS;
    let hi = next / MINUTE_MS;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (offsetAt(mid * MINUTE_MS) === offsetAt(lo * MINUTE_MS)) lo = mid;
      else hi = mid;
    }
    changes.push({ at: hi * MINUTE_MS, from: offsetAt(lo * MINUTE_MS), to: offsetAt(hi * MINUTE_MS) });
  }
  return changes;
}

/** ICAL.Time with `date`'s UTC fields as a floating (zoneless) wall-clock time. */
function wallClock(date) {
  return ICAL.Time.fromData({
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  });
}

/**
 * A VTIMEZONE for the browser's zone, labelled `tzid`, built from the offset
 * changes the browser reports in `year`. Each change becomes a yearly rule on
 * the same nth (or last) weekday of its month, which is how DST rules are
 * written nearly everywhere. A zone with no changes gets one fixed offset.
 */
export function buildVtimezone(tzid, year) {
  const vtz = new ICAL.Component('vtimezone');
  vtz.addPropertyWithValue('tzid', tzid);
  const changes = offsetChanges(Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1));

  const addRule = (type, local, from, to, rrule) => {
    const rule = new ICAL.Component(type);
    rule.addPropertyWithValue('dtstart', local);
    rule.addPropertyWithValue('tzoffsetfrom', ICAL.UtcOffset.fromSeconds(from * 60));
    rule.addPropertyWithValue('tzoffsetto', ICAL.UtcOffset.fromSeconds(to * 60));
    if (rrule) rule.addPropertyWithValue('rrule', ICAL.Recur.fromString(rrule));
    vtz.addSubcomponent(rule);
  };

  if (!changes.length) {
    const offset = offsetAt(Date.UTC(year, 0, 1));
    addRule('standard', wallClock(new Date(Date.UTC(1970, 0, 1))), offset, offset, null);
    return vtz;
  }
  for (const { at, from, to } of changes) {
    // DTSTART is the wall-clock time the change happens at, on the old offset.
    const local = new Date(at + from * MINUTE_MS);
    const day = local.getUTCDate();
    const daysInMonth = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
    const nth = day + 7 > daysInMonth ? -1 : Math.ceil(day / 7);
    const weekday = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][local.getUTCDay()];
    addRule(
      to > from ? 'daylight' : 'standard',
      wallClock(local),
      from,
      to,
      `FREQ=YEARLY;BYMONTH=${local.getUTCMonth() + 1};BYDAY=${nth}${weekday}`,
    );
  }
  return vtz;
}

/** Adds a VTIMEZONE for `tzid` to `vcalendar` unless it already has one. */
function ensureVtimezone(vcalendar, tzid, year) {
  const has = vcalendar.getAllSubcomponents('vtimezone').some((v) => v.getFirstPropertyValue('tzid') === tzid);
  if (!has) vcalendar.addSubcomponent(buildVtimezone(tzid, year));
}

function toIcalTime(date, allDay, tzid) {
  if (allDay) {
    return ICAL.Time.fromData({
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      isDate: true,
    });
  }
  // Without a known zone, fall back to UTC (clients show such events as GMT).
  if (!tzid) return ICAL.Time.fromJSDate(date, true);
  return ICAL.Time.fromData({
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    second: date.getSeconds(),
  });
}

function nowUtc() {
  return ICAL.Time.fromJSDate(new Date(), true);
}

// Remove-then-add (rather than updatePropertyWithValue) so stale parameters
// such as an old TZID don't survive onto the new value.
function replaceProperty(comp, name, value) {
  comp.removeAllProperties(name);
  if (value !== undefined && value !== null && value !== '') comp.addPropertyWithValue(name, value);
}

function applyFields(vevent, { summary, location, description }) {
  replaceProperty(vevent, 'summary', summary);
  replaceProperty(vevent, 'location', location);
  replaceProperty(vevent, 'description', description);
}

/**
 * Writes DTSTART/DTEND. Timed events are written in the browser's time zone
 * (TZID plus a matching VTIMEZONE in `vcalendar`), so calendar apps show them
 * in local time rather than GMT.
 */
function applyTimes(vcalendar, vevent, { start, end, allDay }, tzid = localTimezoneId()) {
  vevent.removeAllProperties('duration');
  const zone = allDay ? null : tzid;
  if (zone) ensureVtimezone(vcalendar, zone, start.getFullYear());
  for (const [name, date] of [['dtstart', start], ['dtend', end]]) {
    replaceProperty(vevent, name, toIcalTime(date, allDay, zone));
    if (zone) vevent.getFirstProperty(name).setParameter('tzid', zone);
  }
}

export function newUid() {
  return crypto.randomUUID().toUpperCase();
}

/** iCalendar text for a brand-new single (non-recurring) event. */
export function buildEventIcs(uid, draft) {
  const vcalendar = new ICAL.Component(['vcalendar', [], []]);
  vcalendar.addPropertyWithValue('prodid', '-//calendar-poc//EN');
  vcalendar.addPropertyWithValue('version', '2.0');

  const vevent = new ICAL.Component('vevent');
  vevent.addPropertyWithValue('uid', uid);
  vevent.addPropertyWithValue('dtstamp', nowUtc());
  vevent.addPropertyWithValue('created', nowUtc());
  vevent.addPropertyWithValue('last-modified', nowUtc());
  vevent.addPropertyWithValue('sequence', 0);
  applyFields(vevent, draft);
  applyTimes(vcalendar, vevent, draft);
  vcalendar.addSubcomponent(vevent);

  return vcalendar.toString();
}

/**
 * Applies a draft's changes onto an existing resource's iCalendar text,
 * preserving everything the app doesn't edit (alarms, attendees, unknown
 * X- properties, …). For a recurring event, only the series' title/location/
 * notes are changed — rewriting DTSTART on the master would shift the whole
 * series, so times are left alone.
 */
export function updateEventIcs(ics, draft) {
  const vcalendar = parseCalendar(ics);
  const master = findMaster(vcalendar);
  if (!master) throw new Error('Resource contains no VEVENT');

  applyFields(master, draft);
  if (!new ICAL.Event(master).isRecurring()) applyTimes(vcalendar, master, draft);

  master.updatePropertyWithValue('dtstamp', nowUtc());
  master.updatePropertyWithValue('last-modified', nowUtc());
  master.updatePropertyWithValue('sequence', (master.getFirstPropertyValue('sequence') || 0) + 1);

  return vcalendar.toString();
}
