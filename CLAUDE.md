# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Vue 3 single-page web client for a CalDAV calendar account (iCloud by default), with 2-way sync. The CalDAV server is the only state: there's no app backend and no database. The only things kept in the browser are the login (sessionStorage, or localStorage if "Remember me" is checked) and UI settings. Settings are kept per account: `src/lib/settings.js` stores one localStorage entry per account, keyed by a hash of server URL + username. `accountSetting(name, fallback)` gives a shared ref that switches when `setSettingsAccount` runs at sign-in and sign-out. New settings must go through it, never straight to localStorage. The first account to sign in after the switch took over the old global keys.

Styling follows `../mtgCollectionCataloger`: `src/theme.css` is copied from it unchanged, and `src/index.css` reuses its control patterns (outline buttons, canvas panels, `.settings-menu`, `.status-line`).

## Commands

```
npm run dev       # Vite dev server, with the CalDAV proxy mounted
npm run build     # production build
npm run preview   # serve the build; the proxy is mounted here too
npm test          # vitest run (src/**/*.test.js, vite/**/*.test.js, server/**/*.test.js)
npm start         # production server (server/index.js) on dist/; needs LOG_SECRET
./deploy.sh       # build, test, and deploy to the home k3s node (see Deployment)
npx vitest run src/lib/icalEvents.test.js   # one test file
npx vitest run -t "name"                    # tests whose name matches
```

Tests run in jsdom with vitest globals on (config is in `vite.config.js`, not a separate vitest config). There's no linter or formatter. `devDocs/caldav-interface.md` holds CalDAV protocol notes.

## The CORS proxy (`vite/davProxy.js`)

CalDAV servers, iCloud included, send no CORS headers, so the browser can't call them directly. A Vite plugin mounts a stateless forwarding middleware at `/dav/<host[:port]>/<path>` → `https://<host>/<path>` on both the dev and preview servers. Only hosts on the allowlist are forwarded: `DAV_ALLOWED_HOSTS` env var, comma-separated, default `*.icloud.com`. It's needed because iCloud hands out absolute URLs on per-account partition hosts (`pNN-caldav.icloud.com`) during discovery.

Consequence: a plain static deploy of `dist/` will **not** work. In production, `server/index.js` mounts the same middleware (see Deployment). The proxy caps request bodies at 5 MB, times out upstream calls after 30 s, and marks every response `Cache-Control: no-store` so no shared cache can hand one user's calendar to another. It allows 300 requests a minute per client IP (429 after that, logged once per IP per minute) and 20 upstream calls in flight at once (503 after that), so a flood can't use this server to hammer iCloud from one IP or exhaust the pod.

## Deployment

Production is one Node server (`server/index.js`: Node built-ins only) that serves `dist/`, `/dav/`, `/__log` and `/healthz`, with strict security headers (CSP `default-src 'self'`). It runs in namespace `calendar` on a single-node k3s cluster at home. The repo is public: the node's address, the public hostname and anything else about the home network go only in gitignored files (`.env.deploy` for `deploy.sh`, `CLAUDE.local.md` for notes), never in committed files.
- `Dockerfile`: `node:24-alpine` plus the server and a `dist/` built beforehand (so `VITE_MYTIME_URL` from `.env.local` is baked in). `.dockerignore` is an allowlist.
- `deploy/k8s/`: the app Deployment (non-root, read-only root filesystem, logs on a `local-path` PVC at `/data/logs`), a `cloudflared` Deployment for a remotely managed Cloudflare Tunnel (hostname configured in the Cloudflare dashboard, pointing at `calendar.calendar.svc.cluster.local:80`), and NetworkPolicies letting only cloudflared reach the app. There's no Ingress and no router port forward. `TRUST_PROXY=cloudflare` makes the log rate limit use `CF-Connecting-IP`.
- `deploy.sh`: tests, builds, imports the image on the node (`sudo k3s ctr images import`, so it asks for the sudo password; no registry), creates missing secrets (`calendar-log` generated, `cloudflared-token` pasted), applies with the build's tag, and checks health. The user runs it; Claude can only do read-only `kubectl` over ssh and must not use sudo there.
- Abuse protection: the app's own limits (above), CPU and memory limits on both pods, `public/robots.txt` plus an `X-Robots-Tag: noindex` header, and, set up in the Cloudflare dashboard, one WAF rate-limiting rule.
- Step-by-step instructions (tunnel setup, Cloudflare protections, running `deploy.sh`, rollback) are in `DeploySteps.md`; after-deploy checks are in `DeploymentVerification.md`.

## Logs (`logs/YYYY-MM-DD/<userId>.log`)

`vite/appLog.js` writes one file per user per UTC day under `logs/` (gitignored), on the dev and preview servers. Production uses the same module.
- `userId` is the first 16 hex characters of `HMAC-SHA256(LOG_SECRET, lowercased username)`, computed on the server. Entries without a user go to `anonymous.log`. To find a user's log, call `userIdFor(email, LOG_SECRET)`. Without `LOG_SECRET`, an insecure default secret is used, with a warning.
- `[dav]` lines come from the proxy: method, target, status and timing for each request. They go to the user's file (username read from the Basic auth header, which itself is never logged) only when the upstream reply isn't a 401.
- `[app]` lines are POSTed by the browser to `/__log` via `src/lib/log.js`, with the username set by `setLogUser`. After each start, `server/index.js` logs one `client IP check` line saying whether the proxy's client-IP header arrived (never the IP). That username is unverified, so `/__log` is rate-limited per IP (`TRUST_PROXY=1` reads X-Forwarded-For). Each user file is capped at 1 MB a day. At most 200 user files start per day; later users go to `anonymous.log`. Past 500 MB in total, the oldest day folders are deleted to make room (one day can't exceed about 201 MB, so today always fits). Day folders older than `LOG_RETENTION_DAYS` (default 14) are deleted at startup and daily.
- `log(message, data, prodData)` is always sent, but production builds send `prodData` (counts, IDs) in place of `data`. Pass a reduced version whenever `data` names calendars, event titles or times. `logDev` is sent only from dev builds.

Check these files to debug a run the user did in their browser. Never log credentials or full iCalendar bodies. The bookmarklet can't reach the server, so it appends a `[MyTime bookmarklet vN] …` summary line to the copied text, and the app logs that line when it's pasted.

## Architecture

- `src/lib/davClient.js`: request helper (maps absolute URLs to the proxy only at fetch time), Basic auth, and 207 Multi-Status parsing. Callers always work with real absolute URLs.
- `src/lib/caldav.js`: discovery (principal → calendar-home-set, falling back to `/.well-known/caldav`), `listCalendars` (with `getctag`/`sync-token`, Apple color, write privilege), `fetchEventResources` (calendar-query REPORT with a time-range), and `putEvent`/`deleteEvent`. Creates send `If-None-Match: *` and updates/deletes send `If-Match: <etag>`, so a concurrent change surfaces as a 412 and is never silently overwritten.
- `src/lib/icalEvents.js`: ical.js wrapper. `expandResource` turns a stored resource into occurrences, expanding RRULEs client-side with RECURRENCE-ID overrides applied and VTIMEZONEs registered. `buildEventIcs`/`updateEventIcs` write events. Updates edit the parsed component in place, so alarms, attendees and X- props survive. New and edited times are written in the browser's IANA zone (`TZID=…`) with a VTIMEZONE generated from the browser's own offset changes (`buildVtimezone`), never as UTC, which calendar apps display as GMT. Occurrences carry `utc: true` when stored as UTC, and the MyTime import rewrites such events. Internal date convention: `end` is exclusive, and all-day events use local midnights.
- `src/composables/useCalendar.js`: all app state plus the sync loop. Fetches the visible 6-week grid range for every calendar, then polls `listCalendars` every 60s and on window focus, re-fetching only calendars whose ctag changed. After every write it re-fetches that calendar.
- Components: `LoginForm`, `AccountMenu` (gear panel), `CalendarList` (visibility toggles), `MonthView` (grid; `src/lib/monthLayout.js` puts each week row on a shared time axis, with events as tall as their duration), `EventEditor` (modal), `MyTimePanel` (MyTime shift import), `AppointmentPanel` (appointment finder: `src/lib/appointmentFinder.js` finds free stretches of at least a given duration within a daily availability window across a date range, against the shown calendars, fetched via `fetchOccurrences` since the range can leave the visible month; the range defaults to today through the last event on the Job calendar; hovering an opening's book button marks it on the month view, a checkbox marks all of them, and other events fade while any are marked), and `CommutePanel` (enter a commute length, press "Pick an event", then click an event on the month view: `addCommutes` in `useCalendar.js` writes a "Commute" event of that length directly before and after it, on the same calendar; MonthView's `picking` prop outlines hovered events in white and turns chip clicks into `pick-event`). The settings panel can hide past weeks and any of the sidebar panels, including the calendar list. Hiding the list only hides the panel: calendars already toggled off stay hidden. It can also tint days with no Job calendar events (commutes don't count) light blue, via MonthView's `offDayCalendar` prop, up to the last Job event day (App.vue looks it up up to a year ahead, beyond the shown weeks).

## MyTime shift import

MyTime (UKG) has no API, so shifts arrive by copy-paste. `src/lib/mytimeBookmarklet.js` is a bookmarklet that runs *on the MyTime page*: it presses the bottom "Load more" (any element with exactly that visible text) until two presses in a row add no shifts, then copies the page text. `src/lib/mytimeSchedule.js` parses that text (format documented at the top of the file, and in the test fixture) into shifts and event drafts with UIDs `mytime-YYYY-MM-DD-N`. `planShiftImport`/`applyShiftImport` in `useCalendar.js` match those UIDs against the target calendar: they create, update, or delete `mytime-` events. Deletion only touches events whose start falls inside the date range the paste covers. The panel's "Add commutes" checkbox (an account setting) adds a 35-minute "Commute" draft before and after each shift (`mytime-…-N-commute-to` / `-commute-from`), so they sync like shifts: added for already-imported shifts, and removed if the box is later unchecked. The panel's link to the schedule page comes from `VITE_MYTIME_URL` in `.env.local` (gitignored; see `.env.example`) and is hidden when unset, so the employer-specific URL stays out of the repo.

## Known POC limits

- Recurring events: the editor changes the whole series' title/location/notes; times are read-only, and delete removes the whole series. There's no per-instance editing yet.
- An existing event can't be moved to a different calendar.
- Month view only.
- Not yet verified end-to-end against a real iCloud account. Unit tests cover parsing and ICS generation, and the proxy was smoke-tested against caldav.icloud.com (unauthenticated → 401).
