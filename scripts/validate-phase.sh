#!/usr/bin/env bash
# Reviewer-owned phase validator for docs/specs/gallery-android. Do not edit.
# Usage: scripts/validate-phase.sh P1|P2|P3|P4|P5|P6|W2
set -uo pipefail
cd "$(dirname "$0")/.."
phase="${1:?usage: validate-phase.sh P1..P6}"
export CHROMIUM_PATH="${CHROMIUM_PATH:-$(ls -d ~/.cache/ms-playwright/chromium-1254/chrome-linux*/chrome 2>/dev/null | head -1)}"
export RC_E2E_PORT="${RC_E2E_PORT:-4192}"
log_dir="test-results/validate-$phase"
mkdir -p "$log_dir"
declare -a results=()
fail=0
step() {
  local name="$1"
  shift
  local log="$log_dir/$(echo "$name" | tr ' /' '__').log"
  local start=$SECONDS
  if "$@" >"$log" 2>&1; then
    results+=("PASS  $name ($((SECONDS - start))s)")
  else
    results+=("FAIL  $name ($((SECONDS - start))s) -> $log")
    fail=1
  fi
}
web_core() {
  step "typecheck" npm run -s typecheck
  step "lint" npm run -s lint
  step "unit tests" npm test
  step "web build" npm run -s build
}
android_core() {
  step "android unit tests" bash -c 'cd apps/android && ./gradlew -q testDebugUnitTest'
  step "android lint" bash -c 'cd apps/android && ./gradlew -q lintDebug'
  step "android debug apk" bash -c 'cd apps/android && ./gradlew -q assembleDebug'
}
e2e() { step "e2e: $1" npx playwright test "${@:2}" --reporter=line; }

case "$phase" in
  P1)
    web_core
    e2e "gallery" tests/e2e/gallery.spec.ts
    e2e "image, clipboard, attachment flows" tests/e2e/mobile.spec.ts -g "image|clipboard|attachment|screenshot"
    e2e "workbench shell" tests/e2e/workbench-shell.spec.ts
    ;;
  W2)
    web_core
    e2e "panels" tests/e2e/panels.spec.ts
    e2e "workbench shell" tests/e2e/workbench-shell.spec.ts
    e2e "gallery" tests/e2e/gallery.spec.ts tests/e2e/gallery-lazy.spec.ts
    e2e "terminal, composer, image, clipboard flows" tests/e2e/mobile.spec.ts -g "terminal|Terminal|Workbench|composer|image|clipboard|attachment|screenshot"
    ;;
  P2 | P3 | P4 | P5)
    web_core
    android_core
    ;;
  P6)
    web_core
    android_core
    step "android release-shaped build" bash -c 'cd apps/android && ./gradlew -q assembleRelease -x lintVitalRelease || ./gradlew -q bundleRelease'
    ;;
  *)
    echo "unknown phase $phase" >&2
    exit 2
    ;;
esac

echo "== validate-phase $phase @ $(git rev-parse --short HEAD) $(date -u +%FT%TZ)"
printf '%s\n' "${results[@]}"
[ "$fail" = 0 ] && echo "RESULT: PASS" || echo "RESULT: FAIL"
exit "$fail"
