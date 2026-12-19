#!/usr/bin/env bash
# Pull-the-plug test (macOS/Linux/WSL). See pull-the-plug.ps1 for the Windows version.
#   scripts/pull-the-plug.sh            # offline dry run, kills 12 s after the run starts
#   scripts/pull-the-plug.sh 240 real   # against the real target repo
set -euo pipefail
cd "$(dirname "$0")/.."
SECONDS_TO_WAIT="${1:-12}"
MODE="${2:-dry}"
mkdir -p runs

if [ "$MODE" = "real" ]; then CMD=(npx tsx src/night-shift.ts); else CMD=(npx tsx src/night-shift.ts --dry-run --hours 0.02); fi
BEFORE=$(ls -1 runs 2>/dev/null || true)

echo "==> starting: ${CMD[*]}"
"${CMD[@]}" & PID=$!

# Wait for the run folder to appear, then count down.
RUN_DIR=""
for _ in $(seq 1 180); do
  sleep 0.5
  for d in runs/*/; do
    name=$(basename "$d")
    if ! grep -qx "$name" <<<"$BEFORE" && [ -f "$d/state.json" ]; then RUN_DIR="$d"; break; fi
  done
  [ -n "$RUN_DIR" ] && break
done
[ -n "$RUN_DIR" ] || { echo "The night shift did not create a run folder within 90 s"; exit 1; }
RUN_ID=$(basename "$RUN_DIR")
echo "==> run $RUN_ID started; pulling the plug in ${SECONDS_TO_WAIT}s"
sleep "$SECONDS_TO_WAIT"

echo "==> pulling the plug on PID $PID (SIGKILL to the whole group, no graceful shutdown)"
pkill -9 -P "$PID" 2>/dev/null || true
kill -9 "$PID" 2>/dev/null || true
sleep 2

echo "==> state at the moment of the kill:"
node -e "const s=require('./$RUN_DIR/state.json'); for (const i of s.issues) console.log('   ', i.key.padEnd(14), i.status.padEnd(12), 'attempts='+i.attempts)"
find "$RUN_DIR/issues" -name checkpoint.json 2>/dev/null | while read -r f; do
  node -e "const c=require('./$f').checkpoint; console.log('    checkpoint', '$f'.split('/').slice(-2,-1)[0]+':', 'superstep', c.superstep, '('+c.phase+')', 'done=['+c.completedNodeIds+'] next=['+c.nextNodeIds+']')"
done

echo "==> restarting with --resume $RUN_ID"
if [ "$MODE" = "real" ]; then npx tsx src/night-shift.ts --resume "$RUN_ID"; else npx tsx src/night-shift.ts --resume "$RUN_ID" --dry-run; fi

echo "==> evidence in the log (resume lines):"
grep -E "run.resumed|issue.resumed|already|run.signal" "$RUN_DIR/night-shift.log" || true
