/**
 * CalDAV operations (RFC 4791) built on davClient.js: account discovery,
 * listing calendars, fetching event resources in a time range, and writing
 * / deleting them with ETag-conditional requests for safe 2-way sync.
 */
import { NS, DavError, davRequest, hrefIn, propfind, report } from './davClient.js';

const XML_HEAD = '<?xml version="1.0" encoding="utf-8"?>';

/**
 * Finds the user's calendar home: server URL → current-user-principal →
 * calendar-home-set. Falls back to /.well-known/caldav when the server root
 * doesn't answer the principal query.
 */
export async function discover(serverUrl, auth) {
  const principalBody = `${XML_HEAD}
<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`;

  async function findPrincipal(url) {
    const [res] = await propfind(url, { auth, depth: 0, body: principalBody });
    return hrefIn(res?.prop(NS.DAV, 'current-user-principal'), url);
  }

  let principalUrl;
  try {
    principalUrl = await findPrincipal(serverUrl);
  } catch (err) {
    if (err.status === 401) throw err;
  }
  if (!principalUrl) {
    principalUrl = await findPrincipal(new URL('/.well-known/caldav', serverUrl).href);
  }
  if (!principalUrl) throw new DavError('Server did not report a current-user-principal');

  const [principal] = await propfind(principalUrl, {
    auth,
    depth: 0,
    body: `${XML_HEAD}
<d:propfind xmlns:d="DAV:" xmlns:c="${NS.CALDAV}"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`,
  });
  const homeUrl = hrefIn(principal?.prop(NS.CALDAV, 'calendar-home-set'), principalUrl);
  if (!homeUrl) throw new DavError('Server did not report a calendar-home-set');

  return { principalUrl, homeUrl };
}

/**
 * Every event-capable calendar collection under the home set, with display
 * metadata and its change tag. `ctag` (CalendarServer getctag, falling back
 * to the standard sync-token) changes whenever anything in the calendar
 * does, which is what the sync loop polls on.
 */
export async function listCalendars(homeUrl, auth) {
  const responses = await propfind(homeUrl, {
    auth,
    depth: 1,
    body: `${XML_HEAD}
<d:propfind xmlns:d="DAV:" xmlns:c="${NS.CALDAV}" xmlns:cs="${NS.CS}" xmlns:a="${NS.APPLE}">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <a:calendar-color/>
    <a:calendar-order/>
    <c:supported-calendar-component-set/>
    <cs:getctag/>
    <d:sync-token/>
    <d:current-user-privilege-set/>
  </d:prop>
</d:propfind>`,
  });

  return responses
    .filter((r) => r.prop(NS.DAV, 'resourcetype')?.getElementsByTagNameNS(NS.CALDAV, 'calendar').length)
    .filter((r) => {
      const compSet = r.prop(NS.CALDAV, 'supported-calendar-component-set');
      if (!compSet) return true;
      return Array.from(compSet.getElementsByTagNameNS(NS.CALDAV, 'comp')).some(
        (c) => c.getAttribute('name') === 'VEVENT'
      );
    })
    .map((r) => {
      const privileges = r.prop(NS.DAV, 'current-user-privilege-set');
      const readOnly = privileges
        ? !privileges.getElementsByTagNameNS(NS.DAV, 'write').length &&
          !privileges.getElementsByTagNameNS(NS.DAV, 'all').length
        : false;
      return {
        url: r.href,
        name: r.prop(NS.DAV, 'displayname')?.textContent || 'Untitled',
        color: normalizeColor(r.prop(NS.APPLE, 'calendar-color')?.textContent),
        order: Number(r.prop(NS.APPLE, 'calendar-order')?.textContent) || 0,
        ctag:
          r.prop(NS.CS, 'getctag')?.textContent ?? r.prop(NS.DAV, 'sync-token')?.textContent ?? null,
        readOnly,
      };
    })
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

// Apple stores colors as #RRGGBBAA; CSS accepts that, but drop a fully
// opaque alpha so the value stays readable in devtools.
function normalizeColor(raw) {
  const color = raw?.trim();
  if (!color || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) return '#3366ff';
  return color.length === 9 && color.toLowerCase().endsWith('ff') ? color.slice(0, 7) : color;
}

function toCalDavUtc(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/**
 * All VEVENT resources in `calendarUrl` overlapping [start, end). Returns
 * raw iCalendar text per resource — recurrence expansion happens client-side
 * in icalEvents.js, since server-side <c:expand> support is uneven.
 */
export async function fetchEventResources(calendarUrl, start, end, auth) {
  const responses = await report(calendarUrl, {
    auth,
    depth: 1,
    body: `${XML_HEAD}
<c:calendar-query xmlns:d="DAV:" xmlns:c="${NS.CALDAV}">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${toCalDavUtc(start)}" end="${toCalDavUtc(end)}"/>
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`,
  });

  return responses
    .map((r) => ({
      url: r.href,
      etag: r.prop(NS.DAV, 'getetag')?.textContent ?? null,
      ics: r.prop(NS.CALDAV, 'calendar-data')?.textContent ?? null,
    }))
    .filter((r) => r.ics);
}

/**
 * Creates (no `etag`) or updates (with `etag`) one event resource. Creation
 * sends `If-None-Match: *` and updates send `If-Match`, so neither can
 * silently clobber a concurrent change made by another client — those come
 * back as a DavError with status 412. Returns the new ETag when the server
 * provides one (iCloud does; some servers don't, in which case the caller's
 * next fetch picks it up).
 */
export async function putEvent(url, ics, auth, etag) {
  const res = await davRequest(url, {
    method: 'PUT',
    auth,
    body: ics,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      ...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' }),
    },
  });
  return res.headers.get('etag');
}

export async function deleteEvent(url, auth, etag) {
  await davRequest(url, {
    method: 'DELETE',
    auth,
    headers: etag ? { 'If-Match': etag } : {},
  });
}
