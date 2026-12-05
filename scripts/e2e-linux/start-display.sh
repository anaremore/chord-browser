# Sourced by in-container.sh, and by scripts/test/e2e-linux.test.ts: starts what E2E's display needs, or ends the run.

# The exit code of a run that tested nothing, as its display never started (run.mjs' NOTHING_TESTED_EXIT): not Playwright's 1.
NOTHING_TESTED_EXIT=4

# start_display <name> <command that says whether it's ready> <command that starts it>...
# A busy machine has taken over 10 s (#844): it gets 60, and is started once more before the run gives up.
start_display() {
  name="$1" ready="$2"
  shift 2
  limit="${CHORD_E2E_DISPLAY_SECONDS:-60}"
  for try in 1 2; do
    "$@" &
    started_pid=$!
    tenths=0
    why="it runs, and never said it was ready"
    while [ "$tenths" -lt $((limit * 10)) ]; do
      if eval "$ready"; then return 0; fi
      # One that has ended is a zombie till it's waited for.
      case "$(cut -d ' ' -f 3 "/proc/$started_pid/stat" 2>/dev/null)" in
        Z | '')
          code=0
          wait "$started_pid" || code=$?
          why="it ended with $code"
          break
          ;;
      esac
      sleep 0.1
      tenths=$((tenths + 1))
    done
    echo "[e2e-linux] $name didn't start, try $try of 2 ($((tenths / 10)) s of $limit): $why" >&2
    case "$why" in *runs*) { kill "$started_pid" && wait "$started_pid"; } 2>/dev/null || true ;; esac
  done
  echo "[e2e-linux] Nothing was tested: $name didn't start" >&2
  exit "$NOTHING_TESTED_EXIT"
}
