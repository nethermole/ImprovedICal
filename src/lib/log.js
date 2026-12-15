/**
 * App log: each entry goes to the browser console and to the server, which
 * appends it to the signed-in user's daily log file (see vite/appLog.js).
 *
 * - `log(message, data, prodData = data)`: always sent. Production builds
 *   send `prodData` instead of `data`, so pass a reduced version (counts, IDs)
 *   whenever `data` holds calendar names, event titles or times.
 * - `logDev(message, data)`: sent only by the dev server; console-only in
 *   production. Use it for routine, chatty or detailed entries.
 *
 * Never pass credentials or full iCalendar text here.
 */
let user = null;

/** Tags later entries with this username (null after sign-out). The server hashes it. */
export function setLogUser(username) {
  user = username || null;
}

function send(message, data) {
  try {
    fetch('/__log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, data, user }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // no fetch (tests) — console only
  }
}

export function log(message, data, prodData = data) {
  console.info(`[calendar] ${message}`, data ?? '');
  send(message, import.meta.env.PROD ? prodData : data);
}

export function logDev(message, data) {
  console.info(`[calendar] ${message}`, data ?? '');
  if (!import.meta.env.PROD) send(message, data);
}

/** Short local date-time for log lines, e.g. "2026-10-11 14:30". */
export function logTime(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

/** Logs uncaught errors and unhandled promise rejections. */
export function logUncaughtErrors() {
  window.addEventListener('error', (e) => log('uncaught error', { message: e.message, at: `${e.filename}:${e.lineno}` }));
  window.addEventListener('unhandledrejection', (e) =>
    log('unhandled rejection', { message: String(e.reason?.message ?? e.reason) })
  );
}
