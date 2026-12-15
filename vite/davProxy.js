/**
 * A tiny CalDAV forwarding proxy mounted inside the Vite dev/preview server.
 *
 * Why this exists: CalDAV servers (iCloud included) don't send CORS headers,
 * so a browser page can't talk to them directly. This isn't an app backend —
 * it holds no state and stores nothing — it just re-issues the browser's
 * request server-side and pipes the response back.
 *
 * URL scheme: `/dav/<host[:port]>/<path>` → `https://<host[:port]>/<path>`.
 * The client (src/lib/davClient.js) keeps real absolute URLs internally and
 * only maps them onto this scheme at fetch time, because iCloud hands out
 * absolute URLs on per-account partition hosts (e.g. p68-caldav.icloud.com)
 * during discovery — a single fixed proxy target wouldn't cover them.
 *
 * Only hosts matching `allowedHosts` are forwarded, so this can't be used as
 * an open proxy to arbitrary sites.
 */

import { usernameFromAuthHeader } from './appLog.js';

const PREFIX = '/dav/';

// Request headers worth forwarding. Everything else (cookies, origin,
// referer, browser fetch metadata) is dropped.
const FORWARD_REQUEST_HEADERS = [
  'authorization',
  'content-type',
  'depth',
  'if-match',
  'if-none-match',
  'prefer',
  'brief',
];

// Response headers worth passing back. content-encoding/length are dropped
// because Node's fetch has already decompressed the body.
const FORWARD_RESPONSE_HEADERS = ['content-type', 'etag', 'dav', 'location', 'www-authenticate'];

function hostAllowed(host, allowedHosts) {
  const bareHost = host.replace(/:\d+$/, '').toLowerCase();
  return allowedHosts.some((pattern) =>
    pattern.startsWith('*.')
      ? bareHost === pattern.slice(2) || bareHost.endsWith(pattern.slice(1))
      : bareHost === pattern
  );
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(chunks.length ? Buffer.concat(chunks) : undefined));
    req.on('error', reject);
  });
}

// Rewrite an absolute https Location back onto the /dav/ scheme so a
// redirect stays inside the proxy (fetch follows it transparently).
function rewriteLocation(location, upstreamUrl) {
  const abs = new URL(location, upstreamUrl);
  return `${PREFIX}${abs.host}${abs.pathname}${abs.search}`;
}

// `log(source, message, data?, username?)` (see appLog.js) gets one line per
// request: method, target, status and timing, never headers or bodies. The
// line goes to the user's log only when the server accepted their login (not
// a 401), so a made-up username can't put lines in someone else's log.
export function createDavProxyMiddleware({ allowedHosts, log = () => {} }) {
  return async function davProxy(req, res, next) {
    if (!req.url.startsWith(PREFIX)) return next();

    const rest = req.url.slice(PREFIX.length);
    const slash = rest.indexOf('/');
    const host = slash === -1 ? rest : rest.slice(0, slash);
    const path = slash === -1 ? '/' : rest.slice(slash);
    const started = Date.now();
    const username = usernameFromAuthHeader(req.headers.authorization);
    const done = (status, extra = '', verified = false) =>
      log(
        'dav',
        `${req.method} ${host}${path} → ${status} (${Date.now() - started}ms)${extra}`,
        undefined,
        verified ? username : null
      );

    if (!host || !hostAllowed(host, allowedHosts)) {
      done(403, ' host not allowed');
      res.statusCode = 403;
      res.end(`dav proxy: host "${host}" is not in the allowlist (${allowedHosts.join(', ')})`);
      return;
    }

    const upstreamUrl = `https://${host}${path}`;
    const headers = {};
    for (const name of FORWARD_REQUEST_HEADERS) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }

    try {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
      const upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
      });

      res.statusCode = upstream.status;
      for (const name of FORWARD_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (!value) continue;
        res.setHeader(name, name === 'location' ? rewriteLocation(value, upstreamUrl) : value);
      }
      // Never let the browser pop its own Basic-auth dialog; the app shows
      // its own login error instead.
      if (upstream.status === 401) res.removeHeader('www-authenticate');

      res.end(Buffer.from(await upstream.arrayBuffer()));
      done(upstream.status, '', upstream.status !== 401);
    } catch (err) {
      done(502, ` ${err.message}`);
      res.statusCode = 502;
      res.end(`dav proxy: upstream request failed: ${err.message}`);
    }
  };
}

export default function davProxy(options = {}) {
  const allowedHosts = options.allowedHosts ?? ['*.icloud.com'];
  const middleware = createDavProxyMiddleware({ allowedHosts, log: options.log });
  return {
    name: 'dav-proxy',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
