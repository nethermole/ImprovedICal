# Deploy steps

How to deploy the calendar app to a single-node k3s cluster at home, in namespace `calendar`, public through a Cloudflare Tunnel. Background is in the Deployment section of CLAUDE.md.

## Before the first deploy

You need:
- Docker Desktop running on this PC.
- Passwordless ssh to the node: `ssh <user>@<node-ip>` must work with your key.
- `.env.deploy` in the repo (gitignored), with `DEPLOY_NODE=<user>@<node-ip>` and `CALENDAR_URL=https://<your hostname>`. See `.env.example`.
- Your sudo password on the node, for the image import.
- `.env.local` with `VITE_MYTIME_URL`, if you want the MyTime schedule link (see `.env.example`).

### 1. Create the tunnel in Cloudflare

1. In the Cloudflare dashboard, open **Zero Trust > Networks > Tunnels**.
2. Click **Create a tunnel**, choose **Cloudflared**, and name it (e.g. `calendar`).
3. On the install page, copy the **token**: the long string after `--token` in any of the install commands. You don't need to run the install commands; the cluster runs cloudflared.
4. Add a route of type **Published application** (older dashboards call it a "public hostname"; the other route types are for private networks and don't apply):
   - Subdomain and domain: your choice, e.g. `calendar.<your domain>`. Leave the path empty.
   - Service type: **HTTP**
   - URL: `calendar.calendar.svc.cluster.local:80`
5. Save. Cloudflare creates the DNS record itself.

The tunnel shows as down until the first deploy starts cloudflared.

### 2. Keep bots and floods at Cloudflare

The app limits abuse itself (see "Built-in limits" below). This rule stops floods before they reach the node at all. It's free.

**A rate-limiting rule: blocks any one IP that floods the proxy.** The free plan includes one rule.
1. In the domain's dashboard (not Zero Trust): **Security > WAF > Rate limiting rules > Create rule.**
2. If incoming requests match: the free plan only offers the **URI Path** field (no Hostname), so the rule matches by path alone. In the form fields:
   - URI Path *starts with* `/dav/`
   - **Or**
   - URI Path *equals* `/__log`

   The builder produces this expression (confirmed on the free plan):
   ```
   (starts_with(http.request.uri.path, "/dav/")) or (http.request.uri.path eq "/__log")
   ```
   Without a hostname condition, the rule applies to every hostname in the domain. That's fine: nothing else uses these paths. It counts the proxy and the log endpoint, not the page itself (`/`, `/assets/...`).
3. Same characteristics: **IP**. When rate exceeds: **100 requests per 10 seconds**.
4. Action: **Block**, for the free plan's duration (10 seconds).
5. Deploy.

For scale: a real user's page load is about 10 requests, background sync 1–2 a minute, and a large MyTime import about 100 writes made one at a time over several seconds. That's well under 100 in 10 seconds.

### Built-in limits

These hold even if the Cloudflare settings are changed. They're in the app and manifests, so there's nothing to set up:
- **Proxy:** 300 requests a minute per visitor IP, then 429. At most 20 iCloud calls in flight at once, then 503. Request bodies are capped at 5 MB, and iCloud calls time out after 30 s.
- **Logs:** 120 POSTs a minute per IP. Each user's file stops at 1 MB a day, and at most 200 user files start each day; later users go to `anonymous.log`. Past 500 MB in total, the oldest days are deleted first. Logs are kept 14 days.
- **Pod:** 500m CPU and 256 Mi memory for the app, 250m and 128 Mi for cloudflared, so a flood can't starve the game API on the same node. Only cloudflared can connect to the app.
- **Crawlers:** `robots.txt` disallows everything, and every response carries `X-Robots-Tag: noindex, nofollow`.

## Deploy

From a **Git Bash terminal** (not through Claude: the sudo prompt needs a real terminal), in the repo:

```
./deploy.sh
```

What it does, and where it asks you for something:
1. Checks Docker, ssh to the node, and kubectl there.
2. Runs `npm test` and `npm run build`. Set `SKIP_TESTS=1` to skip the tests.
3. Builds the image `calendar:<date>-<time>-<commit>` (with `-dirty` if there are uncommitted changes), copies it to the node and imports it. **Asks for your sudo password on the node.**
4. Creates the namespace, and the secrets if they're missing:
   - `calendar-log`: a new random `LOG_SECRET`, generated for you.
   - `cloudflared-token`: **asks you to paste the tunnel token** from step 1 (input hidden). Only on the first deploy.
5. Applies `deploy/k8s/` with this build's tag and waits for both pods.
6. Checks `/healthz` inside the pod and through the tunnel at `CALENDAR_URL`.

It ends with `==> Deployed calendar:<tag>`. Any failure stops it with a message saying what to look at.

**Wrong tunnel token?** If cloudflared logs `Provided Tunnel token is not valid` (see `kubectl -n calendar logs deploy/cloudflared`), run `REPLACE_TUNNEL_TOKEN=1 ./deploy.sh` and paste it again. The script refuses tokens that don't look valid: real ones start with `eyJ` and are a couple hundred characters long.

Settings: `DEPLOY_NODE` and `CALENDAR_URL` come from `.env.deploy`; the same names in the environment override it.

## After the first deploy

1. Work through the "After the first deploy" list in `DeploymentVerification.md`.
2. Back up the two secrets with the node's other secrets. They exist only in the cluster:
   ```
   kubectl -n calendar get secret calendar-log cloudflared-token -o yaml
   ```
   Losing `calendar-log` only means old logs can't be matched to users. A lost tunnel token can be fetched again from the dashboard.
3. Tick the last box of item 4 in `preDeploy.md`.

## Later deploys

The same command. The secrets already exist, so it only asks for the sudo password. The new pod starts before the old one stops, so there's no downtime.

## Useful commands (on the node)

Run these on the node (`ssh <user>@<node-ip>`), or from the PC as `ssh -t <user>@<node-ip> '<command>'`. This PC's kubectl isn't set up for the home cluster.

```
kubectl -n calendar get pods
kubectl -n calendar logs deploy/calendar          # server output
kubectl -n calendar logs deploy/cloudflared       # tunnel connection
kubectl -n calendar exec deploy/calendar -- find /data/logs -type f
```

**Roll back:** older images stay on the node until k3s cleans them up. List them with `sudo k3s ctr images ls | grep calendar`. Then point the Deployment at one:
```
kubectl -n calendar set image deploy/calendar calendar=docker.io/library/calendar:<older tag>
```

**Remove everything:** `kubectl delete namespace calendar` deletes the app, the tunnel connector, the secrets and the logs volume. Then delete the tunnel in the Cloudflare dashboard.
