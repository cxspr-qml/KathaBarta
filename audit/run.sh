#!/usr/bin/env sh
# Re-run the cross-device audit against the docker compose app.
#
#   docker compose up -d --build     # from the repo root
#   ./audit/run.sh                   # all checks
#   ./audit/run.sh matrix            # one script (matrix | safari-private | stop-latency | slow-3g)
#
# Runs inside Microsoft's Playwright image (Chromium, WebKit, Firefox) and
# shares the app container's network, so localhost:8080 is the app and
# counts as a secure context. Output lands in audit/out/.
set -e
CONTAINER="${KB_CONTAINER:-kathabarta}"
SCRIPTS="${1:-matrix safari-private stop-latency slow-3g contact-sheets}"
cd "$(dirname "$0")"
mkdir -p out
docker run --rm --network "container:$CONTAINER" --ipc=host \
  -v "$PWD":/work -w /work mcr.microsoft.com/playwright:v1.63.0-noble \
  sh -c "npm install --silent --no-audit --no-fund >/dev/null 2>&1 && for s in $SCRIPTS; do echo \"--- \$s\"; node \$s.mjs; done"
