# Deployment verification

Checks to run after the app is deployed and in use.

All `kubectl` commands here run **on the node**: this PC's kubectl isn't set up for the home cluster. From the PC, wrap them in ssh, adding `-t` for interactive ones:
```
ssh -t <user>@<node-ip> 'kubectl -n calendar get pods'
```

## All users share one outbound IP to iCloud

- [ ] Checked after first real use
- [ ] Re-checked as the number of users grows

Every user's CalDAV traffic leaves from the proxy server's IP address, so iCloud sees all users as one client. If iCloud rate-limits or flags that IP, every user is affected at once. This is fine at small scale, but worth watching.

**How to check:** look for 429 (Too Many Requests) and 503 (Service Unavailable) responses in the proxy's `[dav]` lines, across all users' logs:

```
kubectl -n calendar exec deploy/calendar -- grep -rE "→ (429|503) " /data/logs
```

**If they show up:**
- Raise the sync poll interval (`POLL_MS` in `src/composables/useCalendar.js`, 60 s now). Each signed-in tab sends one PROPFIND per interval, plus re-fetches of changed calendars.
- Check whether one user or tab is causing most of the traffic (per-user files make this visible).
- At larger scale, spread outbound traffic across more than one IP. Or offer a desktop wrapper (Tauri), where CORS doesn't apply and each user reaches iCloud from their own IP.

## After the first deploy

Things only a real browser and a real account can confirm.

- [x] **The app loads with no Content-Security-Policy errors** in the browser console. The server sends a strict CSP (`default-src 'self'`); anything it blocks shows up there as a red "Refused to …" line.
- [x] **Sign-in works through the tunnel**, calendars load, and an edit saves (a CalDAV PUT through `/dav/`).
- [x] **The MyTime schedule link shows** (needs `VITE_MYTIME_URL` in `.env.local` on the machine that ran `deploy.sh`).
- [x] **Logs land per user** on the volume:
  ```
  kubectl -n calendar exec deploy/calendar -- find /data/logs -type f
  ```
  Expect today's folder with `anonymous.log` and one 16-hex-character file per signed-in user.
- [x] **The rate limit sees real visitor IPs**, not cloudflared's pod IP. After each start, the first proxy or log request writes one `client IP check` line. It must say `cf-connecting-ip present`:
  ```
  kubectl -n calendar exec deploy/calendar -- grep -rh "client IP check" /data/logs
  ```
  `MISSING` means every visitor shares one limit (and a few people signing in at once would see 429s).
- [x] **Only cloudflared can reach the app** (the NetworkPolicy works). From a throwaway pod, this should fail with `Connection refused` (k3s rejects blocked connections rather than dropping them) or a timeout. It prints `ok` if the policy isn't enforced:
  ```
  kubectl -n calendar run np-test --rm -it --image=busybox --restart=Never -- wget -qO- -T 5 http://calendar/healthz
  ```
- [x] **Proxy responses aren't cached by Cloudflare:** `curl -sI https://<host>/dav/caldav.icloud.com/` shows `cache-control: no-store`, and no `cf-cache-status: HIT`.
- [x] **The WAF rate-limiting rule is deployed** (Security > WAF > Rate limiting rules). Its events show up under Security > Events.
- [x] **Crawlers are told to stay out:** `https://<host>/robots.txt` is `Disallow: /`.

## Abuse and load (check now and then)

- [ ] **Refused proxy requests.** `rate limit:` lines in the logs mean one client went over 300 requests a minute:
  ```
  kubectl -n calendar exec deploy/calendar -- grep -r "rate limit:" /data/logs
  ```
  From a real user, raise the limit (`DEFAULT_PER_MINUTE` in `vite/davProxy.js`). From a stranger, it's abuse the limit is already refusing.
- [ ] **Log cap warnings** in the server output (`log folder reached`, `user logs today`):
  ```
  kubectl -n calendar logs deploy/calendar | grep app-log
  ```
  Either one means someone is flooding `/__log`.
- [ ] **Pod restarts:** `kubectl -n calendar get pods`. Restarts with reason `OOMKilled` (see `describe pod`) mean memory ran out under load.
