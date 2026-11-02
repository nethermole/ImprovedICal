/**
 * App log: each entry goes to the browser console and, when running under the
 * Vite dev/preview server, to logs/app.log (see vite/devLog.js). In any other
 * deployment the POST just fails quietly.
 *
 * Never pass credentials or full iCalendar text here.
 */
export function log(message, data) {
  console.info(`[calendar] ${message}`, data ?? '');
  try {
    fetch('/__log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, data }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // no fetch (tests) — console only
  }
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
