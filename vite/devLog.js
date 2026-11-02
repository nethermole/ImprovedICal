/**
 * Dev-time log file. The app runs in the browser, where its console isn't
 * visible to tooling, so it POSTs log entries to `/__log` on the Vite
 * dev/preview server, which appends them to `logs/app.log` (gitignored via
 * *.log). The CalDAV proxy writes its request lines to the same file.
 *
 * Never log credentials or request bodies: entries are short event
 * descriptions plus small JSON details.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const ENDPOINT = '/__log';
const MAX_BODY = 64 * 1024;

/** Returns `log(source, message, data?)`, appending one line per call to `file`. */
export function createLogger(file) {
  let ready = false;
  return function log(source, message, data) {
    const line =
      `${new Date().toISOString()} [${source}] ${message}` +
      (data === undefined ? '' : ` ${JSON.stringify(data)}`) +
      '\n';
    try {
      if (!ready) {
        mkdirSync(dirname(file), { recursive: true });
        ready = true;
      }
      appendFileSync(file, line);
    } catch {
      // logging must never break the server
    }
  };
}

function createLogMiddleware(log) {
  return function devLog(req, res, next) {
    if (req.url !== ENDPOINT || req.method !== 'POST') return next();
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => {
      try {
        const { message, data } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        log('app', String(message), data);
      } catch {
        log('app', 'unreadable log entry');
      }
      res.statusCode = 204;
      res.end();
    });
  };
}

export default function devLog({ log }) {
  const middleware = createLogMiddleware(log);
  return {
    name: 'dev-log',
    configureServer(server) {
      if (process.env.VITEST) return; // vitest spins up a Vite server too
      log('server', '=== dev server started ===');
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      log('server', '=== preview server started ===');
      server.middlewares.use(middleware);
    },
  };
}
