#!/usr/bin/env bash
# The container half of scripts/e2e-linux/run.mjs: runs in the chord-e2e-runner
# image (scripts/e2e-linux/Dockerfile) with a copy of the checkout in /work, as
# the unprivileged user chord. Not meant to run on your own machine.
#
# Installs, builds and runs the desktop E2E suite the way CI's Linux jobs do
# (.github/workflows/ci.yml): the display setup below is CI's, line for line.
# Arguments go to Playwright. CHORD_E2E_DISPLAY is x11 (Xvfb with openbox, the
# default) or wayland (headless Weston). CHORD_E2E_SCREEN, when set, is Xvfb's
# screen instead of xvfb-run's 1280x1024x24 (the screenshots, at 2×, need more).
set -euo pipefail

display="${CHORD_E2E_DISPLAY:-x11}"
# Seconds are counted from when run.mjs started, like its own.
started="${CHORD_E2E_STARTED:-$(date +%s)}"
step() { echo "[e2e-linux] $1 ($(($(date +%s) - started)) s)"; }

cd /work
# Chord Player's E2E test packages the player on castLabs ECS: keep ECS's checked zip in the Electron volume too.
export CHORD_ECS_CACHE="$HOME/.cache/electron/chord-ecs"
# And E2E's pinned spelling dictionary (apps/desktop/test/dictionaries.ts).
export CHORD_DICTIONARY_CACHE="$HOME/.cache/electron/chord-dictionaries"
step "pnpm install (store and Electron download cached in volumes)"
# The store is a volume and /work isn't, so pnpm copies packages out of it rather than linking them.
pnpm install --frozen-lockfile --prefer-offline --store-dir "$HOME/.cache/pnpm-store" --package-import-method copy
# --forms (run.mjs): the password detector's forms suite, in Playwright's own headless Chromium. No Electron, so no
# build, and no window, so no display server. Its chromium-headless-shell, the build this lockfile's Playwright wants,
# is kept in the Electron volume: downloaded once per Playwright version, as CI's corpus jobs cache it (#558).
if [ "${CHORD_E2E_SUITE:-e2e}" = forms ]; then
  export PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/electron/ms-playwright"
  step "Playwright's headless Chromium (kept in the Electron volume)"
  pnpm --filter @chord/desktop exec playwright install --only-shell chromium
  # run.mjs narrows a --slow run's CPUs when it sees this line (TESTS_START).
  step "E2E on the forms suite"
  exec pnpm --filter @chord/desktop test:forms "$@"
fi
# The last few builds are kept in the Electron volume, by a hash of what they're built from (CHORD_E2E_BUILD_KEY,
# from run.mjs: the tree without its tests, docs and CI). A run that changed only tests reuses the build.
builds="$HOME/.cache/electron/chord-builds"
key="${CHORD_E2E_BUILD_KEY:-}"
if [ -n "$key" ] && [ -f "$builds/$key.tar" ]; then
  step "pnpm build: skipped, nothing it's built from changed (the build kept as $key)"
  tar -xf "$builds/$key.tar" -C /work
else
  step "pnpm build"
  pnpm build
  if [ -n "$key" ]; then
    mkdir -p "$builds"
    # Written aside, then moved: a run that stops halfway leaves no half a build to reuse.
    tar -cf "$builds/$key.tar.part" -C /work apps/desktop/out && mv "$builds/$key.tar.part" "$builds/$key.tar"
    # The newest 5 stay (each about the size of apps/desktop/out).
    ls -1t "$builds"/*.tar | tail -n +6 | xargs -r rm -f
  fi
fi
step "E2E on $display"

case "$display" in
  x11)
    # CI's "E2E (X11, Xvfb with openbox)" step.
    xvfb=(xvfb-run -a)
    if [ -n "${CHORD_E2E_SCREEN:-}" ]; then xvfb+=(-s "-screen 0 $CHORD_E2E_SCREEN"); fi
    exec "${xvfb[@]}" sh -c '
      ready="$(mktemp -u)"
      openbox --startup "touch $ready" &
      for i in $(seq 1 100); do [ -e "$ready" ] && break; sleep 0.1; done
      [ -e "$ready" ] || { echo "openbox did not start"; exit 1; }
      pnpm --filter @chord/desktop test:e2e "$@"
    ' sh "$@"
    ;;
  wayland)
    # CI's "E2E (Wayland, headless Weston)" step.
    export XDG_RUNTIME_DIR="$(mktemp -d)"
    chmod 700 "$XDG_RUNTIME_DIR"
    weston --backend=headless --socket=wayland-chord --idle-time=0 &
    for i in $(seq 1 50); do [ -S "$XDG_RUNTIME_DIR/wayland-chord" ] && break; sleep 0.1; done
    [ -S "$XDG_RUNTIME_DIR/wayland-chord" ] || { echo "weston did not start"; exit 1; }
    unset DISPLAY
    export WAYLAND_DISPLAY=wayland-chord XDG_SESSION_TYPE=wayland
    pnpm --filter @chord/desktop test:e2e "$@"
    ;;
  *)
    echo "CHORD_E2E_DISPLAY must be x11 or wayland, not $display" >&2
    exit 2
    ;;
esac
