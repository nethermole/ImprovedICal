/**
 * Settings remembered on this device, kept separately for each account, so
 * people sharing a browser each keep their own setup and never see each
 * other's calendar URLs. Everything for one account is one localStorage entry,
 * `calendar-settings-v1:<id>`, where `id` is a hash of the server URL and
 * lowercased username (so the email isn't in the key).
 *
 * `accountSetting(name, fallback)` returns a ref, shared by everyone asking for
 * the same name. It holds the signed-in account's value (`fallback` when the
 * account has none, or nobody is signed in) and saves changes to that account.
 * `setSettingsAccount` is called on sign-in and sign-out (see useCalendar.js).
 *
 * Settings from before this split were stored under one global key each. The
 * first account to sign in without saved settings takes those over, and the
 * old keys are removed.
 */
import { ref, watch } from 'vue';

const PREFIX = 'calendar-settings-v1:';

const flag = (v) => v === '1';
const LEGACY = {
  hidden: ['calendar-hidden-v1', (v) => JSON.parse(v)],
  shiftCalendar: ['calendar-mytime-target-v1', (v) => v],
  mytimeCommute: ['calendar-mytime-commute-v1', flag],
  commuteMinutes: ['calendar-commute-minutes-v1', Number],
  hidePast: ['calendar-hide-past-v1', flag],
  showCalendars: ['calendar-show-calendars-v1', flag],
  showMyTime: ['calendar-show-mytime-v1', flag],
  showFinder: ['calendar-show-finder-v1', flag],
  showJobHours: ['calendar-show-job-hours-v1', flag],
  showCommutes: ['calendar-show-commutes-v1', flag],
  tintOffDays: ['calendar-tint-off-days-v1', flag],
};

/** 53-bit string hash (cyrb53), as hex. Not for security: it only keeps emails out of keys. */
export function hashString(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

export function settingsAccountId(serverUrl, username) {
  return hashString(`${serverUrl}|${String(username).trim().toLowerCase()}`);
}

let key = null; // storage key of the signed-in account, or null
let values = {}; // that account's saved settings
const settings = new Map(); // name → { ref, fallback }
let loading = false;

function takeLegacy() {
  const taken = {};
  for (const [name, [legacyKey, parse]] of Object.entries(LEGACY)) {
    const raw = localStorage.getItem(legacyKey);
    if (raw === null) continue;
    try {
      taken[name] = parse(raw);
    } catch {
      // unreadable — drop it
    }
  }
  if (Object.keys(taken).length) {
    for (const [legacyKey] of Object.values(LEGACY)) localStorage.removeItem(legacyKey);
  }
  return taken;
}

function load() {
  values = {};
  if (!key) return;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      values = JSON.parse(raw);
    } else {
      values = takeLegacy();
      if (Object.keys(values).length) localStorage.setItem(key, JSON.stringify(values));
    }
  } catch {
    // storage blocked or unreadable — start from defaults
  }
}

function save() {
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // storage unavailable — settings last for this page load only
  }
}

function current(name, fallback) {
  return Object.hasOwn(values, name) ? values[name] : fallback;
}

/** Switches every setting to this account's values; pass no username to sign out. */
export function setSettingsAccount(serverUrl, username) {
  const next = username ? PREFIX + settingsAccountId(serverUrl, username) : null;
  if (next === key) return;
  key = next;
  load();
  loading = true;
  for (const [name, s] of settings) s.ref.value = current(name, s.fallback);
  loading = false;
}

/** The ref for setting `name` (JSON-serializable values only). */
export function accountSetting(name, fallback) {
  if (!settings.has(name)) {
    const r = ref(current(name, fallback));
    settings.set(name, { ref: r, fallback });
    watch(
      r,
      (value) => {
        if (loading || !key) return;
        values[name] = value;
        save();
      },
      { flush: 'sync', deep: true }
    );
  }
  return settings.get(name).ref;
}

/** For tests: forget the account and every setting ref. */
export function resetSettingsForTests() {
  key = null;
  values = {};
  settings.clear();
}
