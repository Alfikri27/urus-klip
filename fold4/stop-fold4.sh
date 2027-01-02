#!/data/data/com.termux/files/usr/bin/bash
set -u
export HOME=/data/data/com.termux/files/home
export PREFIX=/data/data/com.termux/files/usr
export PATH="$PREFIX/bin:$PATH"
for f in "$HOME/srv/pids/"*.pid; do
  [ -f "$f" ] || continue
  kill "$(cat "$f")" 2>/dev/null || true
  rm -f "$f"
done
pkill -f "urus-potong/worker/server.mjs" 2>/dev/null || true
pkill -f "urus-klip/worker/server.mjs" 2>/dev/null || true
termux-wake-unlock >/dev/null 2>&1 || true
echo "Semua worker Fold 4 dihentikan."
