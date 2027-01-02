#!/data/data/com.termux/files/usr/bin/bash
set -u
export HOME=/data/data/com.termux/files/home
export PREFIX=/data/data/com.termux/files/usr
export PATH="$PREFIX/bin:$PATH"

INTERVAL="${AUTO_UPDATE_INTERVAL_SEC:-300}"
echo "[$(date -Iseconds)] auto-update aktif (interval=${INTERVAL}s)"

is_busy() {
  local p_busy
  p_busy="$(curl -fsS --max-time 3 http://127.0.0.1:3890/health 2>/dev/null | grep -o '"activeJobs":[0-9]*' | cut -d: -f2)"
  if [ "${p_busy:-0}" -gt 0 ] 2>/dev/null; then return 0; fi
  if pgrep -f "engine/clipper.py" >/dev/null 2>&1; then return 0; fi
  return 1
}

while true; do
  sleep "$INTERVAL"
  if is_busy; then
    echo "[$(date -Iseconds)] skip auto-update: sedang ada proses edit aktif"
    continue
  fi
  "$PREFIX/bin/bash" "$HOME/srv/urus-klip/fold4/update-now.sh"
done
