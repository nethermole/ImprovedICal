/**
 * Server-side app log, split by user and by day: `logs/YYYY-MM-DD/<userId>.log`
 * (UTC dates). The browser POSTs entries to `/__log` (see src/lib/log.js), and
 * the CalDAV proxy writes its request lines to the same per-user file.
 *
 * - `userId` is the first 16 hex characters of HMAC-SHA256(secret, lowercased
 *   username), computed here. Neither the username nor any other text from the
 *   client ever appears in a path. To find someone's log, run `userIdFor` on
 *   their email (e.g. `node -e` with the same LOG_SECRET).
 * - Entries without a user go to `anonymous.log`.
 * - Usernames sent to `/__log` are not verified, so anyone can write under
 *   any name. The caps below bound the damage, so a flood can neither fill
 *   the disk nor stop logging:
 *   - each user's file stops at `maxFileBytes` a day;
 *   - at most `maxUserFilesPerDay` user files start each day; entries for
 *     further users go to `anonymous.log` (itself capped);
 *   - past `maxTotalBytes`, the oldest day folders are deleted to make room.
 *     One day can hold at most (maxUserFilesPerDay + 1) × maxFileBytes
 *     (about 201 MB by default), under the 500 MB total, so today always fits;
 *   - `/__log` has a per-IP rate limit.
 * - Day folders older than `retentionDays` are deleted at startup and daily.
 *
 * Never log credentials or iCalendar bodies.
 */
import { createHmac } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ENDPOINT = '/__log';
const MAX_BODY = 64 * 1024;
const DAY_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export const ANONYMOUS = 'anonymous';
export const DEV_SECRET = 'insecure-dev-log-secret';

/** First 16 hex characters of HMAC-SHA256(secret, lowercased username). */
export function userIdFor(username, secret) {
  return createHmac('sha256', secret).update(String(username).trim().toLowerCase()).digest('hex').slice(0, 16);
}

/** Username from a Basic `Authorization` header, or null. The header itself is never logged. */
export function usernameFromAuthHeader(header) {
  const match = /^Basic\s+(\S+)$/i.exec(header ?? '');
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon > 0 ? decoded.slice(0, colon) : null;
}

function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(path) : statSync(path).size;
  }
  return total;
}

/**
 * Returns `log(source, message, data?, username?)`, plus `log.prune()` and
 * `log.userIdFor(username)`.
 */
export function createLogStore({
  dir,
  secret = DEV_SECRET,
  maxFileBytes = 1024 * 1024,
  maxTotalBytes = 500 * 1024 * 1024,
  maxUserFilesPerDay = 200,
  retentionDays = 14,
  now = () => new Date(),
  warn = (msg) => console.warn(`[app-log] ${msg}`),
}) {
  let total = null; // bytes in `dir`, computed lazily
  const fileSizes = new Map(); // path → bytes, for files written today
  const capped = new Set(); // paths that hit their cap and got the notice line
  const dayUsers = new Map(); // day → Set of user IDs with a file that day
  let totalCapWarned = false;
  let userCapWarnedDay = null;

  function usersOn(day, dayDir) {
    if (!dayUsers.has(day)) {
      let ids = [];
      try {
        ids = readdirSync(dayDir).map((f) => f.replace(/\.log$/, ''));
      } catch {
        // no folder yet
      }
      dayUsers.set(day, new Set(ids.filter((id) => id !== ANONYMOUS)));
    }
    return dayUsers.get(day);
  }

  function forgetCaches() {
    total = null;
    fileSizes.clear();
    capped.clear();
    dayUsers.clear();
  }

  /** Deletes the oldest day folders (never `today`) until `bytes` more fit. Returns whether they do. */
  function makeRoom(bytes, today) {
    if (currentTotal() + bytes <= maxTotalBytes) return true;
    let days = [];
    try {
      days = readdirSync(dir).filter((n) => DAY_DIR_RE.test(n) && n !== today).sort();
    } catch {
      // folder doesn't exist yet
    }
    for (const day of days) {
      rmSync(join(dir, day), { recursive: true, force: true });
      forgetCaches();
      warn(`log folder reached ${maxTotalBytes} bytes; deleted the oldest day, ${day}`);
      if (currentTotal() + bytes <= maxTotalBytes) return true;
    }
    return false;
  }

  function currentTotal() {
    if (total === null) {
      try {
        total = dirSize(dir);
      } catch {
        total = 0; // folder doesn't exist yet
      }
    }
    return total;
  }

  function sizeOf(path) {
    if (!fileSizes.has(path)) {
      let size = 0;
      try {
        size = statSync(path).size;
      } catch {
        // new file
      }
      fileSizes.set(path, size);
    }
    return fileSizes.get(path);
  }

  function append(path, line) {
    const bytes = Buffer.byteLength(line);
    appendFileSync(path, line);
    fileSizes.set(path, sizeOf(path) + bytes);
    total = currentTotal() + bytes;
  }

  function log(source, message, data, username) {
    const time = now();
    const line =
      `${time.toISOString()} [${source}] ${message}` +
      (data === undefined ? '' : ` ${JSON.stringify(data)}`) +
      '\n';
    try {
      const day = time.toISOString().slice(0, 10);
      const dayDir = join(dir, day);
      let id = username ? userIdFor(username, secret) : ANONYMOUS;
      if (id !== ANONYMOUS) {
        const users = usersOn(day, dayDir);
        if (!users.has(id)) {
          if (users.size >= maxUserFilesPerDay) {
            if (userCapWarnedDay !== day) warn(`over ${maxUserFilesPerDay} user logs today; new users go to anonymous.log`);
            userCapWarnedDay = day;
            id = ANONYMOUS;
          } else {
            users.add(id);
          }
        }
      }
      const path = join(dayDir, `${id}.log`);
      if (capped.has(path)) return;
      if (!makeRoom(Buffer.byteLength(line) + 200, day)) {
        if (!totalCapWarned) warn(`today's logs alone exceed ${maxTotalBytes} bytes; dropping entries`);
        totalCapWarned = true;
        return;
      }
      mkdirSync(dayDir, { recursive: true });
      if (sizeOf(path) + Buffer.byteLength(line) > maxFileBytes) {
        capped.add(path);
        append(path, `${time.toISOString()} [server] daily cap of ${maxFileBytes} bytes reached; dropping further entries\n`);
        return;
      }
      append(path, line);
    } catch {
      // logging must never break the server
    }
  }

  /** Deletes day folders older than `retentionDays`. */
  log.prune = () => {
    const cutoff = new Date(+now() - retentionDays * DAY_MS).toISOString().slice(0, 10);
    try {
      for (const name of readdirSync(dir)) {
        if (DAY_DIR_RE.test(name) && name < cutoff) rmSync(join(dir, name), { recursive: true, force: true });
      }
    } catch {
      // folder doesn't exist yet
    }
    forgetCaches();
    totalCapWarned = false;
  };

  log.userIdFor = (username) => userIdFor(username, secret);

  if (secret === DEV_SECRET) warn('LOG_SECRET is not set; user IDs use an insecure default secret');
  return log;
}

/**
 * Fixed-window rate limiter: `allow(key)` is false past `limit` calls per
 * window. `allow.firstRefusal(key)` is true right after the call that first
 * went over, so callers can log a refusal once per window, not per request.
 */
export function createRateLimiter({ limit, windowMs = 60_000, now = () => Date.now() }) {
  const windows = new Map(); // key → { start, count }
  function allow(key) {
    const t = now();
    if (windows.size > 10_000) {
      for (const [k, w] of windows) if (t - w.start >= windowMs) windows.delete(k);
    }
    let w = windows.get(key);
    if (!w || t - w.start >= windowMs) {
      w = { start: t, count: 0 };
      windows.set(key, w);
    }
    w.count += 1;
    return w.count <= limit;
  }
  allow.firstRefusal = (key) => windows.get(key)?.count === limit + 1;
  return allow;
}

/**
 * The client's IP. `trustProxy`: falsy = the socket address; 'cloudflare' =
 * the CF-Connecting-IP header (set by Cloudflare, behind a tunnel); anything
 * else truthy = the first X-Forwarded-For entry. Only trust a header when
 * nothing but that proxy can reach the server.
 */
export function clientIp(req, trustProxy) {
  if (trustProxy === 'cloudflare' && req.headers['cf-connecting-ip']) {
    return String(req.headers['cf-connecting-ip']).trim();
  }
  const forwarded = trustProxy && trustProxy !== 'cloudflare' && req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.socket?.remoteAddress ?? 'unknown';
}

/** Middleware for POST /__log: `{ message, data?, user? }` JSON, one line per entry. */
export function createLogMiddleware(log, { perMinute = 120, trustProxy = false, now } = {}) {
  const allow = createRateLimiter({ limit: perMinute, now });
  return function appLog(req, res, next) {
    if (req.url !== ENDPOINT || req.method !== 'POST') return next();
    if (!allow(clientIp(req, trustProxy))) {
      req.resume();
      res.statusCode = 429;
      res.end();
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => {
      try {
        const { message, data, user } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        log('app', String(message), data, typeof user === 'string' && user ? user : null);
      } catch {
        log('app', 'unreadable log entry');
      }
      res.statusCode = 204;
      res.end();
    });
  };
}

/** Vite plugin: mounts /__log on the dev and preview servers and prunes old logs daily. */
export default function appLog({ log, perMinute, trustProxy }) {
  const middleware = createLogMiddleware(log, { perMinute, trustProxy });
  function start(label) {
    log.prune();
    setInterval(log.prune, DAY_MS).unref();
    log('server', `=== ${label} server started ===`);
  }
  return {
    name: 'app-log',
    configureServer(server) {
      if (process.env.VITEST) return; // vitest spins up a Vite server too
      start('dev');
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      start('preview');
      server.middlewares.use(middleware);
    },
  };
}
