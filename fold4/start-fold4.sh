#!/data/data/com.termux/files/usr/bin/bash
set -u
export HOME=/data/data/com.termux/files/home
export PREFIX=/data/data/com.termux/files/usr
export PATH="$PREFIX/bin:$PATH"
export TMPDIR="$PREFIX/tmp"
mkdir -p "$TMPDIR" "$HOME/srv/logs" "$HOME/srv/pids"

export URUS_RUNTIME="Fold4-Termux-android-arm64"
export URUS_HOST_LABEL="Galaxy-Z-Fold4"
export URUS_KLIP_PYTHON="$PREFIX/bin/python3"
export URUS_POTONG_COOKIES="$HOME/srv/urus-potong/secrets/youtube-cookies.txt"

termux-wake-lock >/dev/null 2>&1 || true

start_loop() {
  local name="$1"
  local workdir="$2"
  local script="$3"
  local pidfile="$HOME/srv/pids/$name.loop.pid"
  local logfile="$HOME/srv/logs/$name.log"
  if [ -f "$pidfile" ] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
    echo "[$name] sudah berjalan (loop PID $(cat "$pidfile"))"
    return 0
  fi
  nohup "$PREFIX/bin/bash" -c '
    export HOME=/data/data/com.termux/files/home
    export PREFIX=/data/data/com.termux/files/usr
    export PATH="$PREFIX/bin:$PATH"
    export TMPDIR="$PREFIX/tmp"
    export URUS_RUNTIME="Fold4-Termux-android-arm64"
    export URUS_HOST_LABEL="Galaxy-Z-Fold4"
    export URUS_KLIP_PYTHON="$PREFIX/bin/python3"
    export URUS_POTONG_COOKIES="$HOME/srv/urus-potong/secrets/youtube-cookies.txt"
    cd "'"$workdir"'" || exit 1
    while true; do
      echo "[$(date -Iseconds)] START '"$name"'" >> "'"$logfile"'"
      node "'"$script"'" >> "'"$logfile"'" 2>&1
      code=$?
      echo "[$(date -Iseconds)] EXIT '"$name"' code=$code; restart in 2s" >> "'"$logfile"'"
      sleep 2
    done
  ' >/dev/null 2>&1 &
  echo $! > "$pidfile"
  echo "[$name] dimulai (loop PID $!)"
}

start_loop "urus-potong" "$HOME/srv/urus-potong/worker" "$HOME/srv/urus-potong/worker/server.mjs"
start_loop "urus-klip" "$HOME/srv/urus-klip/worker" "$HOME/srv/urus-klip/worker/server.mjs"

UPD_PID="$HOME/srv/pids/auto-update.pid"
if [ ! -f "$UPD_PID" ] || ! kill -0 "$(cat "$UPD_PID")" 2>/dev/null; then
  nohup "$PREFIX/bin/bash" "$HOME/srv/urus-klip/fold4/auto-update.sh" >> "$HOME/srv/logs/auto-update.log" 2>&1 &
  echo $! > "$UPD_PID"
  echo "[auto-update] dimulai (PID $!)"
else
  echo "[auto-update] sudah berjalan (PID $(cat "$UPD_PID"))"
fi

# Hasil tidak dikirim balik ke PC.
pkill -f fold4/kirim-hasil.mjs >/dev/null 2>&1 || true

BERSIH_PID="$HOME/srv/pids/bersih.pid"
if [ ! -f "$BERSIH_PID" ] || ! kill -0 "$(cat "$BERSIH_PID")" 2>/dev/null; then
  nohup "$PREFIX/bin/node" "$HOME/srv/urus-klip/fold4/bersih.mjs" >> "$HOME/srv/logs/bersih.log" 2>&1 &
  echo $! > "$BERSIH_PID"
  echo "[bersih] dimulai (PID $!)"
fi

UNGGAh_PID="$HOME/srv/pids/unggah-web.pid"
if [ ! -f "$UNGGAh_PID" ] || ! kill -0 "$(cat "$UNGGAh_PID")" 2>/dev/null; then
  nohup "$PREFIX/bin/node" "$HOME/srv/urus-klip/fold4/unggah-web.mjs" >> "$HOME/srv/logs/unggah-web.log" 2>&1 &
  echo $! > "$UNGGAh_PID"
  echo "[unggah-web] dimulai"
fi
