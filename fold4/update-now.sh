#!/data/data/com.termux/files/usr/bin/bash
set -u
export HOME=/data/data/com.termux/files/home
export PREFIX=/data/data/com.termux/files/usr
export PATH="$PREFIX/bin:$PATH"

update_repo() {
  local name="$1"
  local dir="$2"
  local proc_pattern="$3"
  if [ ! -d "$dir/.git" ]; then
    echo "[$name] bukan repo git: $dir"
    return 1
  fi
  local before after remote
  before="$(git -C "$dir" rev-parse HEAD 2>/dev/null || echo none)"
  git -C "$dir" fetch origin main --quiet || { echo "[$name] git fetch gagal"; return 1; }
  remote="$(git -C "$dir" rev-parse origin/main 2>/dev/null || echo none)"
  if [ "$before" = "$remote" ] && [ "${FORCE_RESTART:-0}" != "1" ]; then
    echo "[$name] sudah terbaru ($before)"
    return 0
  fi
  if [ "$before" != "$remote" ]; then
    git -C "$dir" pull --ff-only origin main || { echo "[$name] git pull gagal"; return 1; }
  fi
  after="$(git -C "$dir" rev-parse HEAD 2>/dev/null || echo none)"
  echo "[$name] diperbarui: $before -> $after; restart worker..."
  pkill -f "$proc_pattern" 2>/dev/null || true
  sleep 2
  return 0
}

update_repo "urus-potong" "$HOME/srv/urus-potong" "urus-potong/worker/server.mjs"
update_repo "urus-klip" "$HOME/srv/urus-klip" "urus-klip/worker/server.mjs"
