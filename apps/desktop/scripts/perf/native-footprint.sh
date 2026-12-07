#!/usr/bin/env bash
# Samples phys_footprint for the EditFiles process and WebKit WebContent processes once a second.
# Usage: bash scripts/perf/native-footprint.sh <seconds> [out.csv]
# Env:   EF_PROCESS=<name>          process name to match (default EditFiles, case-insensitive)
#        EF_WEBCONTENT_PIDS="1 2"   count only these WebContent pids (default: all of them)
set -u

if [ "$(uname -s)" != "Darwin" ] || ! command -v footprint >/dev/null 2>&1; then
  echo "native-footprint needs macOS and the footprint tool." >&2
  exit 2
fi

seconds="${1:-60}"
case "$seconds" in
  '' | *[!0-9]*) echo "usage: native-footprint.sh <seconds> [out.csv]" >&2; exit 2 ;;
esac
name="${EF_PROCESS:-EditFiles}"
out="${2:-$(dirname "$(mktemp -u)")/editfiles-footprint-$(date +%Y%m%d-%H%M%S).csv}"

footprint_bytes() {
  # Prints "<current> <peak>" in bytes for one pid, or nothing if it is gone.
  footprint -p "$1" --format bytes --noCategories 2>/dev/null | awk '
    /phys_footprint:/ { cur = $2 }
    /phys_footprint_peak:/ { peak = $2 }
    END { if (cur != "") print cur, (peak == "" ? cur : peak) }'
}

app_pids() { pgrep -ix "$name" 2>/dev/null; }
web_pids() {
  if [ -n "${EF_WEBCONTENT_PIDS:-}" ]; then
    echo "$EF_WEBCONTENT_PIDS" | tr ' ' '\n'
  else
    pgrep -f 'com\.apple\.WebKit\.WebContent' 2>/dev/null
  fi
}

if [ -z "$(app_pids)" ]; then
  echo "No process named $name is running. Start the app, then run this again." >&2
  echo "(Set EF_PROCESS to the process name if it differs, for example a dev build.)" >&2
  exit 1
fi

if [ -z "${EF_WEBCONTENT_PIDS:-}" ]; then
  echo "Counting every WebKit WebContent process. Quit Safari and other WebKit apps for a clean number," >&2
  echo "or set EF_WEBCONTENT_PIDS to the pids that belong to EditFiles." >&2
fi

echo "t_seconds,app_bytes,webcontent_bytes,total_bytes,app_pids,webcontent_pids" > "$out"

peak_app=0 peak_web=0 peak_total=0 kernel_peak_app=0 kernel_peak_web=0
samples=0

for ((i = 0; i < seconds; i++)); do
  started=$SECONDS
  app=0 web=0 napp=0 nweb=0
  for pid in $(app_pids); do
    read -r cur peak < <(footprint_bytes "$pid") || true
    [ -n "${cur:-}" ] || continue
    app=$((app + cur)); napp=$((napp + 1))
    [ "$peak" -gt "$kernel_peak_app" ] && kernel_peak_app=$peak
    cur=""
  done
  for pid in $(web_pids); do
    read -r cur peak < <(footprint_bytes "$pid") || true
    [ -n "${cur:-}" ] || continue
    web=$((web + cur)); nweb=$((nweb + 1))
    [ "$peak" -gt "$kernel_peak_web" ] && kernel_peak_web=$peak
    cur=""
  done
  total=$((app + web))
  if [ "$napp" -eq 0 ]; then
    echo "The $name process exited. Stopping." >&2
    break
  fi
  echo "$i,$app,$web,$total,$napp,$nweb" >> "$out"
  [ "$app" -gt "$peak_app" ] && peak_app=$app
  [ "$web" -gt "$peak_web" ] && peak_web=$web
  [ "$total" -gt "$peak_total" ] && peak_total=$total
  samples=$((samples + 1))
  elapsed=$((SECONDS - started))
  [ "$elapsed" -lt 1 ] && sleep 1
done

mb() { awk -v b="$1" 'BEGIN { printf "%.1f", b / 1048576 }'; }
echo "peak_phys_footprint_mb,app=$(mb $peak_app),webcontent=$(mb $peak_web),total=$(mb $peak_total),samples=$samples" >> "$out"
echo "Peak (sampled): app $(mb $peak_app) MB, WebContent $(mb $peak_web) MB, combined $(mb $peak_total) MB over $samples samples."
echo "Peak (kernel, per process): app $(mb $kernel_peak_app) MB, WebContent $(mb $kernel_peak_web) MB."
echo "$out"
