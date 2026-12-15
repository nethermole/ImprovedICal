# Pre-deploy checklist

## Is user data isolated?

Yes. The server stores nothing: each user's state is in their own browser, and the data is in their own iCloud account.

- **The proxy (`vite/davProxy.js`) remembers nothing between requests.** Each request carries that user's own `Authorization` header. The proxy passes it to iCloud and returns iCloud's answer. It doesn't cache responses, keep sessions, or forward cookies.
- **Logins and calendar data stay in the browser.** The login is in sessionStorage, or in localStorage with "Remember me". Events are held in memory in the page.
- **No accounts or profiles are kept anywhere.** iCloud is the only place data is stored, and each user signs in with their own app-specific password.

## Items to address

### 1. Harden the `/__log` logger for production

- [x] Done (`vite/appLog.js`; see the Logs section of CLAUDE.md)

**Problem.** `vite/devLog.js` wrote every user's log lines to one `logs/app.log` on the server. Those lines included calendar names, the sign-in server URL, event counts and import plans, including shift times and titles of events the import matched. They didn't include passwords or usernames. `/__log` also needs no authentication. Each POST is capped at 64 KB, but the number of requests isn't limited, so anyone could fill the disk.

**Keep logging; don't turn it off.** Production logs are how real users' bugs get debugged. The plan:

- **One file per user per day:** `logs/YYYY-MM-DD/<userId>.log`.
  - `userId` = first 16 hex characters of `HMAC-SHA256(LOG_SECRET, lowercased username)`, computed **on the server**. `LOG_SECRET` is an env var.
  - Never use the raw username or any other client-supplied text in a path. This keeps email addresses off disk and blocks path traversal (`../`).
  - Users who aren't signed in (page loaded, sign-in failed) go to `logs/YYYY-MM-DD/anonymous.log`.
  - To find a user's log when they report a bug, compute the same HMAC of their email.
- **The client sends the username with each log POST.** `src/lib/log.js` attaches the signed-in username. The server hashes it and discards it.
- **Proxy lines go to the same file.** For `/dav/*` requests, the server takes the username from the Basic auth header, hashes it, and writes `[dav]` lines to that user's file. The header itself is never logged.
- **Abuse limits on `/__log`:**
  - a rate limit per IP address (e.g. 60 lines a minute)
  - a size cap per user file per day (e.g. 1 MB) and on the whole `logs/` folder (e.g. 500 MB). Past a cap, new lines are dropped, and one "cap reached" line is written.
- **Retention:** day folders older than 14 days are deleted (checked at startup and once a day).
- **Less detail in production:**
  - calendar IDs and counts instead of calendar names
  - warnings, errors, sign-in results and import results only
  - full detail stays on the dev server
- **Tell users:** one line on the login screen, e.g. "Errors are logged for 14 days to help fix bugs."

Considered and rejected for now: a third-party error tracker (Sentry etc.). It sends user data to a third party, and own logs with these limits are enough at this scale.

### 2. Clear or separate per-account settings on a shared browser

- [x] Done: every setting is now per account (`src/lib/settings.js`). Only the login itself is stored outside it.

**Correction found while fixing it:** a stale shift-import target couldn't cause a failed import. Calendar URLs are unique to each account, and `pickShiftCalendar` already ignored a remembered URL that wasn't in the signed-in account's list. The real issues were shared preferences and the previous user's calendar URLs, which contain their iCloud account number, left in storage. Both are fixed now.

Several settings stay in localStorage after sign-out and aren't tied to an account:

- hidden calendars (`HIDDEN_KEY` in `useCalendar.js`)
- the last calendar shifts were imported into (`SHIFT_CALENDAR_KEY` in `mytimeSchedule.js`)
- the commute checkbox (`COMMUTE_KEY`)
- the commute length (`DURATION_KEY` in `CommutePanel.vue`)
- the panel and visibility settings in `App.vue`

If a second person signs in on the same browser, they get these settings. The shift-import target would point to a calendar URL from another account. That import would fail with an error rather than leak data, but it's still wrong.

**Fix:** key the account-specific settings by `serverUrl + username`, or clear them on sign-out. Display preferences can stay global.

### 3. Warn about "Remember me" on shared computers

- [x] Done:
  - Ticking "Remember me" shows a warning: the password is saved in this browser, readable by anyone using it, so don't use it on a shared or public computer.
  - Only one login is ever saved. A new sign-in replaces any older remembered one, in either storage.
  - A saved login that the server rejects (401) is deleted. Network failures keep it.
  - Signing out of a remembered login in one tab signs out its other tabs too.

"Remember me" stores the app-specific password in plain text in localStorage. On a shared computer, the next person to open the site is signed in as the previous user.

**Fix:** add a warning to the checkbox label, such as "Don't use on shared computers". Also make sure sign-out clears localStorage as well as sessionStorage.

### 4. Choose a production host for the proxy

- [x] Decided: home k3s node, namespace `calendar`, public through a Cloudflare Tunnel
- [x] Implemented: `server/index.js`, `Dockerfile`, `deploy/k8s/`, `deploy.sh` (see the Deployment section of CLAUDE.md)
- [x] First deploy run (2026-12-15)
- [x] `DeploymentVerification.md` after-deploy checks done (2026-12-15)

`vite preview` isn't meant to be a production server, and a static `dist/` deploy won't work because the browser can't call iCloud directly (no CORS headers). Options:

- **Edge or serverless function** (Cloudflare Workers, Netlify or Vercel functions): serves `dist/` statically and runs `/dav/*` as a function. The forwarding logic in `createDavProxyMiddleware` is small enough to port.
- **A small Node server in a container (chosen):** serves `dist/` and mounts the existing proxy and log middleware unchanged.
  - Mount `logs/` as a volume so logs survive container restarts.
  - Set `LOG_SECRET` (a long random value, kept stable) and, behind a reverse proxy, `TRUST_PROXY=1`.
- **A desktop wrapper** (Tauri or Electron): CORS doesn't apply, so no proxy is needed, but it isn't a web deploy.

Whichever host you choose, keep the host allowlist (`DAV_ALLOWED_HOSTS`), forward only the headers in `FORWARD_REQUEST_HEADERS`, serve over HTTPS, and include the hardened logger from item 1. On serverless hosts with no persistent disk, item 1's files need a storage backend such as the host's log stream or a bucket.

The shared outbound IP to iCloud (formerly item 4) moved to `DeploymentVerification.md`, as a check to run after deploying.
