# Calendar

A single-page Vue 3 web client for a CalDAV calendar account (iCloud by default), with 2-way sync. The CalDAV server is the only state; there is no app backend or database.

## Features

- **Month view** with every calendar on the account, each toggled on or off. Events are drawn as tall as their duration on a shared time axis per week.
- **2-way sync:** changes from other devices show up within a minute, or as soon as the window gets focus. Edits are saved straight to the server. If an event was changed elsewhere in the meantime, the app reports a conflict instead of overwriting it.
- **Create, edit and delete events**, including all-day events. Recurring events are expanded in the browser. Alarms, attendees and other fields the editor doesn't show are kept when you edit an event.
- **Appointment finder:** finds free stretches of a given length within daily hours across a date range, checked against the calendars you have shown.
- **Commutes:** adds a "Commute" event of a set length before and after any event you click.
- **MyTime shift import:** a bookmarklet copies your schedule from the MyTime (UKG) page. Paste it into the app to create, update or remove shift events on a calendar, with optional commutes around each shift.
- **Settings** (hide past weeks, hide sidebar panels, tint days with no work events) are saved per account in the browser.

## Running the app

```
npm install
npm run dev
```

Open the printed Vite URL and sign in with:

- **CalDAV server:** `https://caldav.icloud.com` for iCloud (prefilled)
- **Username:** your Apple ID email
- **Password:** an **app-specific password**. iCloud rejects your normal Apple ID password over CalDAV. Create one at [appleid.apple.com](https://appleid.apple.com) → Sign-In and Security → App-Specific Passwords.

By default your login lasts only for the browser tab. Checking "Remember me" stores it in `localStorage` on that device.

## Why it needs a server

CalDAV servers don't send CORS headers, so a browser page can't call them directly. The Vite dev and preview servers, and the production server, mount a small stateless proxy at `/dav/<host>/<path>` that forwards requests to the calendar server. It only forwards to allowlisted hosts, which default to `*.icloud.com`. To use another CalDAV provider, set:

```
DAV_ALLOWED_HOSTS="*.icloud.com,caldav.fastmail.com" npm run dev
```

Because of this, putting the files from `npm run build` on a plain static host will **not** work without an equivalent proxy.

## Configuration

Copy `.env.example` to `.env.local` and fill in what you need:

| Variable | Purpose |
| --- | --- |
| `VITE_MYTIME_URL` | Link to your MyTime schedule page in the MyTime panel. Read at build time; leave unset to hide the link. |
| `DAV_ALLOWED_HOSTS` | Comma-separated hosts the proxy may forward to. Default `*.icloud.com`. |
| `LOG_SECRET` | Keys the anonymous per-user IDs in server logs. Set a long random value in production and keep it. |
| `LOG_RETENTION_DAYS` | Days of logs to keep. Default 14. |
| `TRUST_PROXY` | `1` behind a reverse proxy (uses `X-Forwarded-For`), `cloudflare` behind Cloudflare (uses `CF-Connecting-IP`), so rate limits apply to the real client IP. |

## Commands

```
npm run dev       # dev server with the proxy
npm run build     # production build into dist/
npm run preview   # serve the production build (the proxy is mounted here too)
npm test          # run the test suite once
npm start         # production server on dist/ (needs LOG_SECRET)
```

## Production

`server/index.js` is a small Node server, using only built-in modules, that serves `dist/`, the CalDAV proxy, the browser log endpoint and a `/healthz` check, with strict security headers. The proxy rate-limits each client and caps how many upstream calls run at once, and it never caches responses.

The included deployment runs it on a single-node k3s cluster behind a Cloudflare Tunnel, so no ports are opened on the home network. `Dockerfile` builds the image, `deploy/k8s/` holds the manifests, and `deploy.sh` tests, builds and deploys. It reads the node and public URL from `.env.deploy` (see `.env.example`). Setup and rollback steps are in `DeploySteps.md`, and after-deploy checks are in `DeploymentVerification.md`.

## Privacy

The server stores no calendar data. Your login stays in your browser and is passed through to the calendar server on each request. Server logs record request timing and app events under an anonymous ID derived from your username. They never include passwords, and production builds log only counts and IDs, not calendar names or event details. Logs are deleted after `LOG_RETENTION_DAYS`.

## Current limitations

- **Recurring events:** you can edit the series' title, location and notes, but not its times. Delete removes the whole series.
- **Moving events:** an existing event can't be moved to another calendar.
- **Views:** month view only.

See `CLAUDE.md` for architecture details.
