# Calendar Interface Layer: CalDAV, not REST

## Short answer

It's **CalDAV** (RFC 4791). CalDAV extends **WebDAV** (RFC 4918), and WebDAV extends **HTTP**. It looks like REST in places but isn't REST.

Three standards are often lumped together under "iCalendar":

| Term | What it is | Role here |
|---|---|---|
| **iCalendar** (RFC 5545) | A *text data format* (`BEGIN:VCALENDAR … END:VCALENDAR`) | The body of every event, like JSON in a REST API |
| **CalDAV** (RFC 4791) | The *protocol* for reading and writing calendars over HTTP | How the app talks to the server |
| **iCloud Calendar** | A *server* that speaks CalDAV | The default server, at `https://caldav.icloud.com` |

## How it compares to REST

**Ways it resembles REST:**
- Every event is a resource with its own URL (`…/calendars/<cal-id>/<uid>.ics`).
- Single events use the standard verbs: `GET`, `PUT` to create or replace, and `DELETE`.
- It relies on HTTP semantics: status codes, `ETag`s, and the conditional headers `If-Match` and `If-None-Match`.
- The server holds no session state; every request carries Basic auth.

**Ways it differs from REST:**
- **Extra HTTP methods.** `PROPFIND` reads metadata ("properties") about a resource or collection, and `REPORT` runs queries. Neither is part of plain HTTP.
- **XML request bodies.** Queries are XML documents sent *in the request body*, for example "give me the VEVENTs between these two times". A REST API would use query-string parameters.
- **Multi-status responses.** One `PROPFIND` or `REPORT` returns HTTP `207 Multi-Status`: a single XML document with a separate status for each resource it describes.
- **Two payload formats.** Metadata and queries are XML, while event content is iCalendar text. There's no JSON anywhere.
- **The `Depth` header.** It controls whether a request applies to the resource only (`0`) or also to its direct children (`1`).

**Best description:** a *resource-oriented HTTP protocol with WebDAV query extensions*. Single-event writes are REST-like, while discovery and queries work more like RPC over HTTP with XML.

## The app's layers

```
Vue components (MonthView, EventEditor, …)
        │  occurrences / drafts (plain JS objects, JS Dates)
        ▼
src/composables/useCalendar.js     app state + sync loop
        │
        ├── src/lib/icalEvents.js  iCalendar text  ⇄  JS occurrences   (ical.js)
        │
        ▼
src/lib/caldav.js                  CalDAV operations (XML bodies, headers)
        │
        ▼
src/lib/davClient.js               HTTP + 207 Multi-Status parsing (DOMParser)
        │  fetch('/dav/<host>/<path>')
        ▼
vite/davProxy.js                   stateless CORS workaround in the Vite server
        │  https://<host>/<path>
        ▼
CalDAV server (iCloud)
```

## Every request the app makes

| Purpose | Method | Target | Depth | Body / headers | Response |
|---|---|---|---|---|---|
| Find the user's principal | `PROPFIND` | server root, falling back to `/.well-known/caldav` | 0 | XML asking for `current-user-principal` | 207, with an href to the principal |
| Find the calendar home | `PROPFIND` | principal URL | 0 | XML asking for `calendar-home-set` | 207, with an href to the home collection |
| List calendars | `PROPFIND` | calendar home | 1 | XML asking for `resourcetype`, `displayname`, `calendar-color`, `getctag`/`sync-token`, privileges, supported components | 207, one `<response>` per calendar |
| Fetch events in a range | `REPORT` (`calendar-query`) | calendar URL | 1 | XML filter: `VCALENDAR > VEVENT` with a `time-range` | 207, the `getetag` and full iCalendar text for each event |
| Create an event | `PUT` | `<calendar>/<new-uid>.ics` | — | iCalendar text; `If-None-Match: *` | 201, with a new `ETag` |
| Update an event | `PUT` | the event's URL | — | iCalendar text; `If-Match: <etag>` | 204, or **412** if someone else changed it first |
| Delete an event | `DELETE` | the event's URL | — | `If-Match: <etag>` | 204, or **412** |

## How 2-way sync works

- **Detecting changes:** each calendar has a **ctag**, a change tag that changes whenever anything in that calendar changes. The app reads the ctags with the same "list calendars" `PROPFIND`, every 60 seconds and whenever the window regains focus, then re-runs the range `REPORT` only for calendars whose ctag changed.
- **Avoiding lost updates:** every event has an **ETag**, a version marker. Writes send the ETag the app last saw. If the event changed on the server in the meantime, the server answers `412 Precondition Failed`. The app then shows a message and reloads the event instead of overwriting the other change.
- **Possible upgrade:** CalDAV also supports `sync-collection` reports (RFC 6578), which return only the events that changed since a given `sync-token`. That's more efficient than re-fetching a whole range, and it's the natural next step if the app adds a local cache.

## Why there's a proxy

CalDAV servers don't send CORS headers, and browsers block cross-origin `PROPFIND`/`REPORT` without them. `vite/davProxy.js` forwards `/dav/<host>/<path>` to `https://<host>/<path>`, but only for allowlisted hosts (`*.icloud.com` by default). It isn't a backend: it stores nothing, and every request still carries the user's own credentials straight to the calendar server.
