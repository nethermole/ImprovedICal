/**
 * All app state: the signed-in account, its calendars, the event resources
 * fetched for the visible month, and the sync loop. The CalDAV server is the
 * only source of truth — nothing here is persisted except the login (and
 * per-account UI settings, such as which calendars are hidden; see
 * settings.js).
 *
 * Sync model:
 * - Reads: every calendar's resources for the visible grid range are fetched
 *   on sign-in and on month change, and re-fetched for any calendar whose
 *   ctag changed (polled every POLL_MS, plus whenever the tab regains focus).
 * - Writes: PUT/DELETE with If-Match/If-None-Match, then re-fetch that
 *   calendar. A 412 means someone else changed the event first; we surface
 *   that and reload rather than overwrite.
 */
import { computed, onScopeDispose, reactive, ref, watch } from 'vue';
import { basicAuth, DavError } from '../lib/davClient.js';
import { deleteEvent, discover, fetchEventResources, listCalendars, putEvent } from '../lib/caldav.js';
import { buildEventIcs, expandResource, newUid, updateEventIcs } from '../lib/icalEvents.js';
import { monthGrid, startOfMonth } from '../lib/dates.js';
import { COMMUTE_MINUTES, SHIFT_UID_PREFIX } from '../lib/mytimeSchedule.js';
import { log, logDev, logTime, setLogUser } from '../lib/log.js';
import { accountSetting, setSettingsAccount } from '../lib/settings.js';

const ACCOUNT_KEY = 'calendar-account-v1';
const POLL_MS = 60_000;

export const DEFAULT_SERVER = 'https://caldav.icloud.com';

function readStored(key) {
  for (const storage of [sessionStorage, localStorage]) {
    try {
      const raw = storage.getItem(key);
      if (raw) return JSON.parse(raw);
    } catch {
      // unreadable/blocked storage — treat as absent
    }
  }
  return null;
}

export function useCalendar() {
  const status = ref('signedOut'); // 'signedOut' | 'connecting' | 'ready'
  const account = ref(null); // { serverUrl, username, homeUrl }
  const calendars = ref([]);
  const resourcesByCalendar = reactive({}); // calendarUrl -> [{ url, etag, ics, calendarUrl }]
  // URLs of calendars toggled off, remembered per account (see settings.js).
  const hiddenList = accountSetting('hidden', []);
  const hidden = computed(() => new Set(hiddenList.value));
  const month = ref(startOfMonth(new Date()));
  const syncing = ref(false);
  const lastSynced = ref(null);
  const error = ref('');

  let auth = null;
  let pollTimer = null;

  const grid = computed(() => monthGrid(month.value));

  const occurrences = computed(() => {
    const { start, end } = grid.value;
    const out = [];
    for (const cal of calendars.value) {
      if (hidden.value.has(cal.url)) continue;
      for (const resource of resourcesByCalendar[cal.url] ?? []) {
        try {
          out.push(...expandResource(resource, start, end));
        } catch (err) {
          console.warn('Skipping unparseable event', resource.url, err);
        }
      }
    }
    return out.sort((a, b) => b.allDay - a.allDay || a.start - b.start);
  });

  function setError(err) {
    error.value = err instanceof Error ? err.message : String(err);
    log('error shown', { message: error.value, status: err?.status });
  }

  // Bumped whenever any calendar's events are re-fetched, so panels holding
  // their own search results know to refresh them.
  const changes = ref(0);

  async function fetchCalendar(cal) {
    const { start, end } = grid.value;
    const resources = await fetchEventResources(cal.url, start, end, auth);
    resourcesByCalendar[cal.url] = resources.map((r) => ({ ...r, calendarUrl: cal.url }));
    changes.value += 1;
  }

  /**
   * Occurrences in [start, end) for the given calendars, fetched straight from
   * the server since the range may lie outside the visible month.
   */
  async function fetchOccurrences(calendarUrls, start, end) {
    const lists = await Promise.all(
      calendarUrls.map(async (calendarUrl) => {
        const resources = await fetchEventResources(calendarUrl, start, end, auth);
        return resources.flatMap((r) => {
          try {
            return expandResource({ ...r, calendarUrl }, start, end);
          } catch (err) {
            console.warn('Skipping unparseable event', r.url, err);
            return [];
          }
        });
      })
    );
    return lists.flat();
  }

  async function fetchAll() {
    await Promise.all(calendars.value.map(fetchCalendar));
  }

  /** Re-lists calendars and re-fetches only those whose ctag moved. */
  async function sync({ full = false } = {}) {
    if (status.value !== 'ready' || syncing.value) return;
    syncing.value = true;
    try {
      const previous = new Map(calendars.value.map((c) => [c.url, c.ctag]));
      const latest = await listCalendars(account.value.homeUrl, auth);
      calendars.value = latest;
      const changed = full
        ? latest
        : latest.filter((c) => !previous.has(c.url) || !c.ctag || previous.get(c.url) !== c.ctag);
      await Promise.all(changed.map(fetchCalendar));
      if (changed.length) logDev('sync: re-fetched changed calendars', { calendars: changed.map((c) => c.name), full });
      for (const url of Object.keys(resourcesByCalendar)) {
        if (!latest.some((c) => c.url === url)) delete resourcesByCalendar[url];
      }
      lastSynced.value = new Date();
      error.value = '';
    } catch (err) {
      setError(err);
    } finally {
      syncing.value = false;
    }
  }

  function onFocus() {
    sync();
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => sync(), POLL_MS);
    window.addEventListener('focus', onFocus);
  }

  function stopPolling() {
    clearInterval(pollTimer);
    window.removeEventListener('focus', onFocus);
  }

  // Without this, every hot reload in dev leaves the old instance polling.
  onScopeDispose(stopPolling);

  /** Deletes the saved login from both storages. */
  function forgetStoredLogin() {
    for (const storage of [sessionStorage, localStorage]) {
      try {
        storage.removeItem(ACCOUNT_KEY);
      } catch {
        // ignore
      }
    }
  }

  // Whether this tab's login came from "Remember me" (localStorage), so a
  // sign-out in another tab, which removes it, signs this tab out too.
  let remembered = false;
  function onStorage(e) {
    if (e.key === ACCOUNT_KEY && e.newValue === null && remembered && status.value !== 'signedOut') {
      log('signed out in another tab');
      signOut();
    }
  }
  window.addEventListener('storage', onStorage);
  onScopeDispose(() => window.removeEventListener('storage', onStorage));

  async function signIn({ serverUrl, username, password, remember }) {
    status.value = 'connecting';
    error.value = '';
    auth = basicAuth(username, password);
    // Tagged before the outcome is known, so a failed sign-in can be found too.
    setLogUser(username);
    setSettingsAccount(serverUrl, username);
    log('sign-in started', { serverUrl });
    try {
      const { homeUrl } = await discover(serverUrl, auth);
      account.value = { serverUrl, username, homeUrl };
      calendars.value = await listCalendars(homeUrl, auth);
      await fetchAll();
      lastSynced.value = new Date();
      status.value = 'ready';
      const events = Object.values(resourcesByCalendar).reduce((n, list) => n + list.length, 0);
      log(
        'signed in',
        { calendars: calendars.value.map((c) => `${c.name}${c.readOnly ? ' (read-only)' : ''}`), events },
        { calendars: calendars.value.length, readOnly: calendars.value.filter((c) => c.readOnly).length, events }
      );

      // The app-specific password has to be kept to talk to the server at
      // all; by default only for this tab (sessionStorage), and in
      // localStorage only when the user explicitly asks to be remembered.
      // Only one saved login at a time, so an older remembered one (perhaps
      // someone else's) never outlives this sign-in.
      const stored = JSON.stringify({ serverUrl, username, password });
      forgetStoredLogin();
      try {
        (remember ? localStorage : sessionStorage).setItem(ACCOUNT_KEY, stored);
        remembered = remember;
      } catch {
        // storage unavailable — stays signed in for this page load only
      }
      startPolling();
    } catch (err) {
      auth = null;
      status.value = 'signedOut';
      // A saved password the server now rejects is useless; don't keep it.
      // Other failures (network, server down) keep it for the next try.
      const saved = readStored(ACCOUNT_KEY);
      if (
        err?.status === 401 &&
        saved?.username === username &&
        saved?.serverUrl === serverUrl
      ) {
        forgetStoredLogin();
        log('sign-in failed: removed rejected saved login');
      }
      log('sign-in failed');
      setError(err);
      setLogUser(null);
      setSettingsAccount(null);
    }
  }

  function signOut() {
    stopPolling();
    forgetStoredLogin();
    remembered = false;
    log('signed out');
    setLogUser(null);
    setSettingsAccount(null);
    auth = null;
    account.value = null;
    calendars.value = [];
    for (const url of Object.keys(resourcesByCalendar)) delete resourcesByCalendar[url];
    status.value = 'signedOut';
  }

  function resume() {
    const stored = readStored(ACCOUNT_KEY);
    if (stored) {
      const remember = (() => {
        try {
          return Boolean(localStorage.getItem(ACCOUNT_KEY));
        } catch {
          return false;
        }
      })();
      signIn({ ...stored, remember });
    }
  }

  function toggleCalendar(url) {
    const next = new Set(hidden.value);
    if (next.has(url)) next.delete(url);
    else next.add(url);
    hiddenList.value = [...next];
  }

  watch(month, async () => {
    if (status.value !== 'ready') return;
    syncing.value = true;
    try {
      await fetchAll();
    } catch (err) {
      setError(err);
    } finally {
      syncing.value = false;
    }
  });

  function findResource(url) {
    for (const list of Object.values(resourcesByCalendar)) {
      const found = list.find((r) => r.url === url);
      if (found) return found;
    }
    return null;
  }

  // Runs a write, then re-fetches the affected calendar so the view reflects
  // exactly what the server now holds. Returns true on success.
  async function write(calendarUrl, operation) {
    const cal = calendars.value.find((c) => c.url === calendarUrl);
    try {
      await operation();
      error.value = '';
      return true;
    } catch (err) {
      if (err instanceof DavError && err.status === 412) {
        error.value = 'That event was changed elsewhere since it loaded — showing the latest version. Re-apply your edit if still needed.';
      } else {
        setError(err);
      }
      return false;
    } finally {
      if (cal) await fetchCalendar(cal).catch(setError);
    }
  }

  /**
   * `draft` is { summary, location, description, allDay, start, end,
   * calendarUrl } plus `resourceUrl` when editing an existing event.
   */
  function saveEvent(draft) {
    if (draft.resourceUrl) {
      const resource = findResource(draft.resourceUrl);
      if (!resource) return Promise.resolve(false);
      return write(resource.calendarUrl, () =>
        putEvent(resource.url, updateEventIcs(resource.ics, draft), auth, resource.etag)
      );
    }
    const uid = newUid();
    const base = draft.calendarUrl.endsWith('/') ? draft.calendarUrl : `${draft.calendarUrl}/`;
    const url = new URL(`${uid}.ics`, base).href;
    return write(draft.calendarUrl, () => putEvent(url, buildEventIcs(uid, draft), auth, null));
  }

  function removeEvent(resourceUrl) {
    const resource = findResource(resourceUrl);
    if (!resource) return Promise.resolve(false);
    return write(resource.calendarUrl, () => deleteEvent(resource.url, auth, resource.etag));
  }

  /**
   * Adds a `minutes`-long "Commute" event right before and right after the
   * timed occurrence, on its calendar, with no gap either side. Returns true
   * when both were written.
   */
  async function addCommutes(occurrence, minutes) {
    const cal = calendars.value.find((c) => c.url === occurrence.calendarUrl);
    if (!cal || cal.readOnly) {
      error.value = "Can't add commutes to a read-only calendar.";
      return false;
    }
    const ms = minutes * 60_000;
    const base = cal.url.endsWith('/') ? cal.url : `${cal.url}/`;
    const legs = [
      { start: new Date(+occurrence.start - ms), end: occurrence.start },
      { start: occurrence.end, end: new Date(+occurrence.end + ms) },
    ];
    log(
      'commute: adding',
      { event: `${logTime(occurrence.start)}–${logTime(occurrence.end)}`, calendar: cal.name, minutes },
      { minutes }
    );
    return write(cal.url, async () => {
      for (const { start, end } of legs) {
        const uid = newUid();
        const draft = { summary: 'Commute', location: '', description: '', allDay: false, start, end };
        await putEvent(new URL(`${uid}.ics`, base).href, buildEventIcs(uid, draft), auth, null);
      }
    });
  }

  /**
   * Compares imported MyTime shift drafts (see mytimeSchedule.js) against what
   * `calendarUrl` holds in `range`, matching on UID. Returns { create, update,
   * remove, unchanged }:
   * - `create`: [{ draft, match }] for shifts not imported before. `match` is
   *   an event the user made themselves with exactly the same start and end
   *   (a non-recurring one, since deleting it must not take a series with it),
   *   which the user may choose to replace.
   * - `remove`: previously imported shifts in the range that are no longer on
   *   the schedule.
   */
  async function planShiftImport(calendarUrl, drafts, range) {
    // Commutes can start before the range (ahead of a shift just after
    // midnight) or after it (following an overnight shift), so look a little
    // wider; otherwise re-importing would try to create them again.
    const removeFrom = new Date(+range.start - COMMUTE_MINUTES * 60_000);
    const fetchEnd = new Date(+range.end + 86_400_000);
    const fetched = await fetchEventResources(calendarUrl, removeFrom, fetchEnd, auth);
    const existing = new Map();
    const manual = []; // { resource, occurrence } for single events the user made
    for (const r of fetched) {
      const occs = expandResource({ ...r, calendarUrl }, removeFrom, fetchEnd);
      const [occ] = occs;
      if (occ?.uid?.startsWith(SHIFT_UID_PREFIX)) {
        if (occ.start >= removeFrom) existing.set(occ.uid, { resource: r, occurrence: occ });
      } else if (occ && !occ.recurring && !occ.allDay) {
        manual.push({ resource: r, occurrence: occ });
      }
    }

    log(
      'shift import: checked calendar',
      {
        calendar: calendars.value.find((c) => c.url === calendarUrl)?.name,
        range: [logTime(range.start), logTime(range.end)],
        eventsInRange: fetched.length,
        previouslyImported: [...existing.keys()],
      },
      { eventsInRange: fetched.length, previouslyImported: existing.size }
    );

    const plan = { create: [], update: [], remove: [], unchanged: 0 };
    for (const draft of drafts) {
      const match = existing.get(draft.uid);
      existing.delete(draft.uid);
      if (!match) {
        const i = manual.findIndex(
          ({ occurrence: o }) => +o.start === +draft.start && +o.end === +draft.end
        );
        plan.create.push({ draft, match: i === -1 ? null : manual.splice(i, 1)[0] });
        continue;
      }
      const { occurrence: occ } = match;
      // Keep anything the user added to the event themselves, like a location.
      const merged = { ...draft, location: occ.location };
      // Events written in UTC by older versions get rewritten in local time.
      const same =
        !occ.utc &&
        +occ.start === +draft.start &&
        +occ.end === +draft.end &&
        occ.summary === draft.summary &&
        occ.description === draft.description;
      if (same) plan.unchanged += 1;
      else plan.update.push({ resource: match.resource, draft: merged, previous: occ });
    }
    // Only events starting in the pasted range can have left the schedule.
    plan.remove = [...existing.values()].filter(({ occurrence: o }) => o.start < range.end);
    log(
      'shift import: plan',
      {
        create: plan.create.map(({ draft, match }) =>
          match ? `${draft.uid} (same times as existing "${match.occurrence.summary}")` : draft.uid
        ),
        update: plan.update.map((u) => ({
          uid: u.draft.uid,
          was: `${logTime(u.previous.start)}–${logTime(u.previous.end)} ${u.previous.summary}${u.previous.utc ? ' (UTC)' : ''}`,
          now: `${logTime(u.draft.start)}–${logTime(u.draft.end)} ${u.draft.summary}`,
        })),
        remove: plan.remove.map((r) => r.occurrence.uid),
        unchanged: plan.unchanged,
      },
      {
        create: plan.create.length,
        matchingExisting: plan.create.filter((c) => c.match).length,
        update: plan.update.length,
        utcRewrites: plan.update.filter((u) => u.previous.utc).length,
        remove: plan.remove.length,
        unchanged: plan.unchanged,
      }
    );
    return plan;
  }

  /**
   * Applies a plan from planShiftImport. `choices` maps a create entry's UID
   * to 'new' (add the shift), 'replace' (add it, then delete the matching
   * event the user made) or 'ignore' (skip it), and an update entry's UID to
   * 'ignore' to leave that event alone. Returns the number of writes that
   * failed.
   */
  async function applyShiftImport(calendarUrl, plan, choices) {
    const base = calendarUrl.endsWith('/') ? calendarUrl : `${calendarUrl}/`;
    const createWrites = [];
    for (const { draft: d, match } of plan.create) {
      const choice = choices[d.uid];
      if (choice !== 'new' && choice !== 'replace') continue;
      const replacing = choice === 'replace' && match;
      createWrites.push({
        kind: 'create',
        what: `create ${d.uid}${replacing ? ` replacing "${match.occurrence.summary}"` : ''}`,
        run: async () => {
          await putEvent(new URL(`${d.uid}.ics`, base).href, buildEventIcs(d.uid, d), auth, null);
          // Only delete the old event once its replacement exists.
          if (replacing) await deleteEvent(match.resource.url, auth, match.resource.etag);
        },
      });
    }
    const writes = [
      ...createWrites,
      ...plan.update.filter(({ draft }) => choices[draft.uid] !== 'ignore').map(({ resource, draft }) => ({
        kind: 'update',
        what: `update ${draft.uid}`,
        run: () => putEvent(resource.url, updateEventIcs(resource.ics, draft), auth, resource.etag),
      })),
      ...plan.remove.map(({ resource, occurrence }) => ({
        kind: 'remove',
        what: `remove ${occurrence.uid}`,
        run: () => deleteEvent(resource.url, auth, resource.etag),
      })),
    ];
    const ignored = [...plan.create, ...plan.update]
      .filter(({ draft }) => choices[draft.uid] === 'ignore')
      .map(({ draft }) => draft.uid);
    log('shift import: applying', { writes: writes.length, ignored }, { writes: writes.length, ignored: ignored.length });
    let failed = 0;
    // One at a time, to stay well clear of server rate limits.
    for (const { kind, what, run } of writes) {
      try {
        await run();
        logDev(`shift import: ${what} ok`);
      } catch (err) {
        failed += 1;
        const reason = { status: err?.status, message: err?.message };
        log('shift import: write FAILED', { what, ...reason }, { kind, ...reason });
        setError(err);
      }
    }
    const cal = calendars.value.find((c) => c.url === calendarUrl);
    if (cal) await fetchCalendar(cal).catch(setError);
    if (!failed) error.value = '';
    log('shift import: done', { ok: writes.length - failed, failed });
    return failed;
  }

  return {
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
    fetchOccurrences,
    signIn,
    signOut,
    resume,
    sync,
    toggleCalendar,
    saveEvent,
    removeEvent,
    addCommutes,
    planShiftImport,
    applyShiftImport,
  };
}
