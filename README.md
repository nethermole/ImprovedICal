# Calendar

A single-page Vue 3 web client for a CalDAV calendar account (iCloud by default), with 2-way sync. The CalDAV server is the only state; there is no app backend or database.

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

## Why it has to run through Vite

CalDAV servers don't send CORS headers, so a browser page can't call them directly. The Vite dev and preview servers mount a small stateless proxy at `/dav/<host>/<path>` that forwards requests to the calendar server. It only forwards to allowlisted hosts, which default to `*.icloud.com`. To use another CalDAV provider, set:

```
DAV_ALLOWED_HOSTS="*.icloud.com,caldav.fastmail.com" npm run dev
```

Because of this, putting the files from `npm run build` on a plain static host will **not** work without an equivalent proxy.

## Other commands

```
npm run build     # production build
npm run preview   # serve the production build (the proxy is mounted here too)
npm test          # run the test suite once
```

## Current limitations

- **Recurring events:** you can edit the series' title, location and notes, but not its times. Delete removes the whole series.
- **Moving events:** an existing event can't be moved to another calendar.
- **Views:** month view only.

See `CLAUDE.md` for architecture details.
