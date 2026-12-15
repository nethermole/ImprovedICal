/**
 * Production server: serves the built app from dist/, the CalDAV proxy at
 * /dav/ and the app log at /__log (the same middleware the Vite dev server
 * mounts), and /healthz for Kubernetes probes. Node built-ins only, so the
 * image needs no node_modules.
 *
 * Environment:
 *   PORT                default 8080
 *   DIST_DIR            default <repo>/dist
 *   LOG_DIR             default <repo>/logs
 *   LOG_SECRET          required: keys the per-user log IDs (see vite/appLog.js)
 *   LOG_RETENTION_DAYS  default 14
 *   DAV_ALLOWED_HOSTS   default *.icloud.com
 *   TRUST_PROXY         'cloudflare' (CF-Connecting-IP), '1' (X-Forwarded-For), or unset
 */
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDavProxyMiddleware } from '../vite/davProxy.js';
import { createLogMiddleware, createLogStore } from '../vite/appLog.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DAY_MS = 86_400_000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// Sent with every response. The app only talks to its own origin (the proxy),
// so the policy can be strict. Vue sets inline style attributes, hence
// 'unsafe-inline' for styles only.
const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  // A private app: keep it out of search engines (public/robots.txt asks the same).
  'x-robots-tag': 'noindex, nofollow',
};

/** Static files from `distDir`, with index.html for any other GET (SPA fallback). */
export function createStaticMiddleware(distDir) {
  const root = resolve(distDir);
  return function serveStatic(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      res.statusCode = 400;
      res.end();
      return;
    }
    let file = normalize(join(root, pathname));
    if (file !== root && !file.startsWith(root + sep)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    let stat = null;
    try {
      stat = statSync(file);
      if (stat.isDirectory()) {
        file = join(file, 'index.html');
        stat = statSync(file);
      }
    } catch {
      stat = null;
    }
    // Missing hashed assets are real 404s; anything else is a client-side route.
    if (!stat) {
      if (pathname.startsWith('/assets/')) {
        res.statusCode = 404;
        res.end();
        return;
      }
      file = join(root, 'index.html');
      try {
        stat = statSync(file);
      } catch {
        res.statusCode = 503;
        res.end('dist/ is missing: run npm run build');
        return;
      }
    }
    res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
    res.setHeader('content-length', stat.size);
    // Hashed file names never change; index.html must always be re-checked.
    res.setHeader(
      'cache-control',
      file.startsWith(join(root, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache'
    );
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(file).pipe(res);
  };
}

/** Runs connect-style middlewares in order; 404 if none answers. */
export function createApp(middlewares) {
  return function handle(req, res) {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    let i = 0;
    const next = (err) => {
      if (err) {
        res.statusCode = 500;
        res.end();
        return;
      }
      const mw = middlewares[i++];
      if (!mw) {
        res.statusCode = 404;
        res.end();
        return;
      }
      try {
        const result = mw(req, res, next);
        if (result && typeof result.catch === 'function') result.catch(next);
      } catch (e) {
        next(e);
      }
    };
    next();
  };
}

/**
 * Logs once per start whether the header the rate limits key on arrives, so
 * "every visitor shares one limit" shows up in the log instead of as
 * mysterious 429s. Never logs the IP itself.
 */
export function createIpSourceCheck(log, trustProxy) {
  let checked = false;
  return function ipSourceCheck(req, res, next) {
    if (!checked && (req.url.startsWith('/dav/') || req.url === '/__log')) {
      checked = true;
      const header = trustProxy === 'cloudflare' ? 'cf-connecting-ip' : trustProxy ? 'x-forwarded-for' : null;
      if (!header) {
        log('server', 'client IP check: TRUST_PROXY unset; rate limits key on the connecting address');
      } else if (req.headers[header]) {
        log('server', `client IP check: ${header} present; rate limits are per visitor`);
      } else {
        log('server', `client IP check: ${header} MISSING; rate limits fall back to the connecting address, shared by every visitor behind the proxy`);
      }
    }
    next();
  };
}

function health(req, res, next) {
  if (req.url !== '/healthz') return next();
  res.setHeader('cache-control', 'no-store');
  res.end('ok');
}

function main() {
  const env = process.env;
  if (!env.LOG_SECRET) {
    console.error('LOG_SECRET is not set. Set a long random value (see .env.example) and keep it stable.');
    process.exit(1);
  }
  const allowedHosts = (env.DAV_ALLOWED_HOSTS || '*.icloud.com')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);
  const trustProxy = env.TRUST_PROXY || false;

  const log = createLogStore({
    dir: resolve(env.LOG_DIR || join(ROOT, 'logs')),
    secret: env.LOG_SECRET,
    retentionDays: Number(env.LOG_RETENTION_DAYS) || 14,
  });
  log.prune();
  setInterval(log.prune, DAY_MS).unref();

  const app = createApp([
    health,
    createIpSourceCheck(log, trustProxy),
    createLogMiddleware(log, { trustProxy }),
    createDavProxyMiddleware({ allowedHosts, log, trustProxy }),
    createStaticMiddleware(env.DIST_DIR || join(ROOT, 'dist')),
  ]);

  const port = Number(env.PORT) || 8080;
  const server = createServer(app);
  server.listen(port, () => {
    log('server', '=== production server started ===');
    console.log(`calendar: listening on ${port}, proxying to ${allowedHosts.join(', ')}`);
  });

  // Kubernetes sends SIGTERM before stopping the pod; finish open requests first.
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      console.log(`calendar: ${signal}, shutting down`);
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 10_000).unref();
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
