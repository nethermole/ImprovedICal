#!/usr/bin/env bash
# Builds the calendar app and deploys it to the home k3s node, every step:
#   1. checks: docker, ssh to the node, kubectl there
#   2. npm test and npm run build (VITE_MYTIME_URL comes from .env.local)
#   3. docker build, docker save, copy the image to the node, import it into
#      k3s's containerd (asks for your sudo password on the node)
#   4. creates the secrets if missing: calendar-log (generated) and
#      cloudflared-token (asks you to paste the tunnel token)
#   5. kubectl apply -k with this build's tag, waits for the rollout
#   6. health check inside the pod, and through the public URL
#
# Usage: ./deploy.sh
# Settings come from .env.deploy (gitignored; see .env.example), or the environment:
#        DEPLOY_NODE   ssh target for the k3s node, e.g. user@192.168.1.10 (required)
#        CALENDAR_URL  public URL to check at the end, e.g. https://calendar.example.com (required)
#        SKIP_TESTS=1  skip npm test
#        REPLACE_TUNNEL_TOKEN=1  ask for the tunnel token again and replace the saved one
# Run it from a real terminal (Git Bash): the sudo prompt needs one.
set -euo pipefail

NS=calendar
REPO="$(cd "$(dirname "$0")" && pwd)"
cd "$REPO"

# Machine-specific settings stay out of the (public) repo, in .env.deploy.
# Values already in the environment win.
if [ -f .env.deploy ]; then
  while IFS="=" read -r key value || [ -n "$key" ]; do
    case "$key" in DEPLOY_NODE|CALENDAR_URL) ;; *) continue ;; esac
    value="${value%$'\r'}"; value="${value#\"}"; value="${value%\"}"
    [ -n "${!key:-}" ] || export "$key=$value"
  done < .env.deploy
fi
: "${DEPLOY_NODE:?set DEPLOY_NODE in .env.deploy (see .env.example), e.g. DEPLOY_NODE=user@192.168.1.10}"
: "${CALENDAR_URL:?set CALENDAR_URL in .env.deploy (see .env.example), e.g. CALENDAR_URL=https://calendar.example.com}"
NODE="$DEPLOY_NODE"
CALENDAR_URL="${CALENDAR_URL%/}"

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\033[31mdeploy: %s\033[0m\n' "$*" >&2; exit 1; }
remote() { ssh -o BatchMode=yes "$NODE" "export KUBECONFIG=~/.kube/config; $*"; }

# ---- 1. checks ------------------------------------------------------------
step "Checking tools and the node ($NODE)"
command -v docker >/dev/null || fail "docker is not installed"
docker info >/dev/null 2>&1 || fail "docker is not running"
remote true || fail "can't ssh to $NODE without a password (needs your ssh key)"
remote 'kubectl get nodes >/dev/null' || fail "kubectl on $NODE can't reach the cluster"
[ -f .env.local ] || echo "note: no .env.local, so the MyTime schedule link will be hidden"

# Tag: date, time and commit, marked dirty when there are uncommitted changes.
TAG="$(date +%Y%m%d-%H%M)-$(git rev-parse --short HEAD)"
[ -z "$(git status --porcelain)" ] || TAG="$TAG-dirty"
IMAGE="calendar:$TAG"
echo "image: $IMAGE"

# ---- 2. test and build ----------------------------------------------------
step "Testing and building the app"
[ -d node_modules ] || npm ci
if [ "${SKIP_TESTS:-}" != 1 ]; then npm test; fi
npm run build

# ---- 3. image -------------------------------------------------------------
step "Building and importing $IMAGE"
docker build -t "$IMAGE" .
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
TAR="calendar-$TAG.tar"
docker save -o "$WORK/$TAR" "$IMAGE"
scp -q -o BatchMode=yes "$WORK/$TAR" "$NODE:~/$TAR"
echo "Importing on the node (sudo will ask for your password there):"
ssh -t "$NODE" "sudo k3s ctr images import ~/$TAR; status=\$?; rm -f ~/$TAR; exit \$status" \
  || fail "image import failed"

# ---- 4. namespace and secrets ---------------------------------------------
step "Namespace and secrets"
remote "kubectl apply -f -" < deploy/k8s/00-namespace.yaml

if remote "kubectl -n $NS get secret calendar-log >/dev/null 2>&1"; then
  echo "calendar-log: exists"
else
  # Sent over ssh stdin, so it never appears in a command line on either side.
  openssl rand -hex 32 | tr -d "\n" | remote "kubectl -n $NS create secret generic calendar-log --from-file=LOG_SECRET=/dev/stdin >/dev/null"
  echo "calendar-log: created with a new random LOG_SECRET."
  echo "  It lives only in the cluster. Back it up with the other secrets; losing it"
  echo "  only means old logs can no longer be matched to users."
fi

if [ "${REPLACE_TUNNEL_TOKEN:-}" != 1 ] && remote "kubectl -n $NS get secret cloudflared-token >/dev/null 2>&1"; then
  echo "cloudflared-token: exists (REPLACE_TUNNEL_TOKEN=1 to replace it)"
else
  cat <<'EOF'
cloudflared-token: enter the tunnel token. In the Cloudflare dashboard:
  Zero Trust > Networks > Tunnels > your tunnel. Copy the token from the install command
  (the long string after --token, starting with eyJ).
  Route type "Published application": Service type HTTP, URL calendar.calendar.svc.cluster.local:80
EOF
  read -rsp "Paste the tunnel token (input hidden): " TUNNEL_TOKEN
  echo
  TUNNEL_TOKEN="$(printf '%s' "$TUNNEL_TOKEN" | tr -d '[:space:]')"
  # Tokens are base64 JSON: they start with eyJ and run to a couple hundred characters.
  case "$TUNNEL_TOKEN" in
    eyJ*) [ "${#TUNNEL_TOKEN}" -ge 100 ] || fail "that token is only ${#TUNNEL_TOKEN} characters; copy the whole string after --token. Nothing was saved." ;;
    *) fail "that doesn't look like a tunnel token (it should start with eyJ). Nothing was saved." ;;
  esac
  # create --dry-run | apply: creates the secret, or replaces an existing one.
  printf '%s' "$TUNNEL_TOKEN" | remote "kubectl -n $NS create secret generic cloudflared-token --from-file=token=/dev/stdin --dry-run=client -o yaml | kubectl apply -f - >/dev/null"
  unset TUNNEL_TOKEN
  echo "cloudflared-token: saved"
  # A running cloudflared reads the token only when it starts.
  remote "kubectl -n $NS rollout restart deploy/cloudflared >/dev/null 2>&1" || true
fi

# ---- 5. apply -------------------------------------------------------------
step "Applying manifests"
mkdir -p "$WORK/k8s"
cp deploy/k8s/*.yaml "$WORK/k8s/"
sed -i "s/^    newTag: .*/    newTag: $TAG/" "$WORK/k8s/kustomization.yaml"
grep -q "newTag: $TAG" "$WORK/k8s/kustomization.yaml" || fail "couldn't set the tag in kustomization.yaml"
REMOTE_DIR="calendar-deploy-$TAG"
scp -q -r -o BatchMode=yes "$WORK/k8s" "$NODE:~/$REMOTE_DIR"
remote "kubectl apply -k ~/$REMOTE_DIR; status=\$?; rm -rf ~/$REMOTE_DIR; exit \$status" || fail "kubectl apply failed"

step "Waiting for the rollout"
remote "kubectl -n $NS rollout status deploy/calendar --timeout=180s" \
  || fail "calendar didn't become ready; see: kubectl -n $NS describe pod -l app=calendar; kubectl -n $NS logs deploy/calendar"
remote "kubectl -n $NS rollout status deploy/cloudflared --timeout=120s" \
  || fail "cloudflared didn't become ready; see: kubectl -n $NS logs deploy/cloudflared"

# ---- 6. checks ------------------------------------------------------------
step "Health checks"
remote "kubectl -n $NS exec deploy/calendar -- wget -qO- http://127.0.0.1:8080/healthz" | grep -q ok \
  || fail "the pod's /healthz didn't answer ok"
echo "pod: healthy"
# cloudflared may need a few seconds to connect after a restart.
for attempt in 1 2 3 4 5 6; do
  if curl -fsS --max-time 10 "$CALENDAR_URL/healthz" 2>/dev/null | grep -q ok; then
    echo "public: $CALENDAR_URL is up"
    break
  fi
  [ "$attempt" = 6 ] && fail "$CALENDAR_URL/healthz didn't answer ok (is the tunnel's Published application route set up? see: kubectl -n $NS logs deploy/cloudflared)"
  sleep 5
done

step "Deployed $IMAGE at $CALENDAR_URL"
