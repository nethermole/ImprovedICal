/**
 * Low-level WebDAV plumbing: issuing requests through the dev-server proxy
 * (see vite/davProxy.js) and parsing 207 Multi-Status responses.
 *
 * Every URL handled by callers is a real absolute https URL. Only
 * `davRequest` maps it onto the proxy's `/dav/<host>/<path>` scheme, so hrefs
 * from server responses can be resolved with plain `new URL(href, base)`.
 */

export const NS = {
  DAV: 'DAV:',
  CALDAV: 'urn:ietf:params:xml:ns:caldav',
  CS: 'http://calendarserver.org/ns/',
  APPLE: 'http://apple.com/ns/ical/',
};

export class DavError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'DavError';
    this.status = status;
  }
}

export function toProxyUrl(absUrl) {
  const u = new URL(absUrl);
  return `/dav/${u.host}${u.pathname}${u.search}`;
}

export function basicAuth(username, password) {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

/**
 * Issues one request and returns the Response. Throws DavError for any
 * non-2xx status (207 counts as success), carrying the status so callers can
 * special-case e.g. 412 Precondition Failed (an ETag conflict).
 */
export async function davRequest(url, { method = 'GET', auth, depth, body, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (auth) finalHeaders.Authorization = auth;
  if (depth !== undefined) finalHeaders.Depth = String(depth);
  if (body && !finalHeaders['Content-Type']) {
    finalHeaders['Content-Type'] = 'application/xml; charset=utf-8';
  }

  const res = await fetch(toProxyUrl(url), { method, headers: finalHeaders, body });
  if (!res.ok) {
    const messages = {
      401: 'Authentication failed — check your username and app-specific password.',
      403: 'Access denied.',
      404: 'Not found on the server.',
      412: 'The item changed on the server since it was loaded.',
    };
    const detail = messages[res.status] ?? (await res.text()).slice(0, 200);
    throw new DavError(`${method} ${new URL(url).pathname} failed (${res.status}): ${detail}`, res.status);
  }
  return res;
}

function successfulProps(responseEl) {
  const props = [];
  for (const propstat of responseEl.getElementsByTagNameNS(NS.DAV, 'propstat')) {
    const status = propstat.getElementsByTagNameNS(NS.DAV, 'status')[0]?.textContent ?? '';
    if (!/\s2\d\d\s/.test(` ${status} `)) continue;
    const prop = propstat.getElementsByTagNameNS(NS.DAV, 'prop')[0];
    if (prop) props.push(prop);
  }
  return props;
}

/**
 * Parses a Multi-Status body into `[{ href, prop(ns, name) }]`, where `href`
 * is resolved to an absolute URL against `baseUrl` and `prop` returns the
 * first matching property element from a 2xx propstat (or null).
 */
export function parseMultistatus(xmlText, baseUrl) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) {
    throw new DavError('Server returned malformed XML');
  }
  return Array.from(doc.getElementsByTagNameNS(NS.DAV, 'response')).map((responseEl) => {
    const rawHref = responseEl.getElementsByTagNameNS(NS.DAV, 'href')[0]?.textContent.trim() ?? '';
    const props = successfulProps(responseEl);
    return {
      href: new URL(rawHref, baseUrl).href,
      prop(ns, name) {
        for (const p of props) {
          const el = p.getElementsByTagNameNS(ns, name)[0];
          if (el) return el;
        }
        return null;
      },
    };
  });
}

/** Text of the first `<D:href>` inside a property element, resolved absolutely. */
export function hrefIn(propEl, baseUrl) {
  const href = propEl?.getElementsByTagNameNS(NS.DAV, 'href')[0]?.textContent.trim();
  return href ? new URL(href, baseUrl).href : null;
}

export async function propfind(url, { auth, depth = 0, body }) {
  const res = await davRequest(url, { method: 'PROPFIND', auth, depth, body });
  return parseMultistatus(await res.text(), url);
}

export async function report(url, { auth, depth = 1, body }) {
  const res = await davRequest(url, { method: 'REPORT', auth, depth, body });
  return parseMultistatus(await res.text(), url);
}
