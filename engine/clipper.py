#!/usr/bin/env python3
"""
Urus Klip — Engine AI Video Clipper
Mendukung:
- Input: Link YouTube (yt-dlp + cookie otomatis), Link Google Drive (gdown), Upload Lokal
- Analisis: Transkripsi faster-whisper (word timestamps) + Deteksi Poin Penting + Fokus Topik
- Auto-Fokus Pembicara Aktif: OpenCV deteksi wajah + aktivitas gerak mulut/wajah + hysteresis + EMA smoothing
- Render: Durasi bebas, Judul/Hook Overlay, Subtitle ASS (kasual/tegas/minimal) bisa diedit, Ratio (9:16, 16:9, 1:1, 4:5), Kualitas (480p, 720p, 1080p)
"""

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass
import time
from pathlib import Path

import cv2
import numpy as np
from faster_whisper import WhisperModel

YTDLP_PATHS = [
    r"C:\kerja\urus-klip\bin\yt-dlp.exe",
    r"C:\kerja\urus-potong\bin\yt-dlp.exe",
    "yt-dlp",
]
YOUTUBE_COOKIES_PATH = r"C:\kerja\urus-potong\secrets\youtube-cookies.txt"

FIREFOX_YT_PROFILE = os.environ.get("URUS_YT_FIREFOX_PROFILE", r"C:\kerja\firefox-yt-profile")
YT_LOGIN_COOKIE_NAMES = ("SID", "__Secure-1PSID", "__Secure-3PSID", "LOGIN_INFO")


def firefox_profile_has_youtube_login(profile_dir: str = FIREFOX_YT_PROFILE) -> bool:
    """Cek apakah profil Firefox punya cookie login YouTube. Tidak pernah membaca/mencetak nilai cookie."""
    import sqlite3
    import tempfile

    db = os.path.join(profile_dir, "cookies.sqlite")
    if not os.path.isfile(db):
        return False
    tmp = tempfile.mkdtemp(prefix="urus-ff-ck-")
    try:
        # Salin db + wal/shm agar cookie terbaru (masih di WAL saat Firefox terbuka) ikut terbaca.
        for suffix in ("", "-wal", "-shm"):
            src = db + suffix
            if os.path.isfile(src):
                shutil.copyfile(src, os.path.join(tmp, "cookies.sqlite" + suffix))
        con = sqlite3.connect(os.path.join(tmp, "cookies.sqlite"))
        try:
            placeholders = ",".join("?" for _ in YT_LOGIN_COOKIE_NAMES)
            row = con.execute(
                "SELECT 1 FROM moz_cookies WHERE host LIKE '%youtube.com%' AND name IN (" + placeholders + ") LIMIT 1",
                YT_LOGIN_COOKIE_NAMES,
            ).fetchone()
            return row is not None
        finally:
            con.close()
    except Exception:
        return False
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def get_yt_cookie_args(job_dir) -> list:
    """Prioritas: profil Firefox khusus YouTube bila sudah login, lalu salinan temp cookies file."""
    mode = os.environ.get("URUS_YT_COOKIE_MODE", "").strip().lower()
    db = os.path.join(FIREFOX_YT_PROFILE, "cookies.sqlite")
    if mode != "file" and os.path.isfile(db) and (mode == "firefox" or firefox_profile_has_youtube_login()):
        log("Menggunakan cookies otomatis dari profil Firefox YouTube.")
        return ["--cookies-from-browser", "firefox:" + FIREFOX_YT_PROFILE]
    if os.path.isfile(YOUTUBE_COOKIES_PATH):
        tmp_cookie = str(Path(job_dir) / "_cookies_tmp.txt")
        shutil.copyfile(YOUTUBE_COOKIES_PATH, tmp_cookie)
        log("Menggunakan cookie YouTube lokal.")
        return ["--cookies", tmp_cookie]
    return []

HOOK_WORDS = {
    # Indonesian
    "penting", "kuncinya", "kunci", "rahasia", "tips", "cara", "jangan", "harus",
    "wajib", "kesalahan", "strategi", "fakta", "intinya", "poin", "pertama",
    "kedua", "ketiga", "modal", "untung", "cuan", "sukses", "kenapa", "gimana",
    "bagaimana", "mengapa", "ternyata", "padahal", "bahaya", "solusi", "langkah",
    "terbukti", "hasilnya", "perhatikan", "ingat", "fokus", "utama", "beda",
    # English
    "important", "secret", "mistake", "remember", "truth", "never", "always",
    "strategy", "actually", "because", "reason", "biggest", "number", "first",
    "second", "third", "key", "hack", "tip", "tips", "why", "how", "stop",
}

RATIO_DIMS = {
    "9:16": {"480p": (480, 854), "720p": (720, 1280), "1080p": (1080, 1920)},
    "16:9": {"480p": (854, 480), "720p": (1280, 720), "1080p": (1920, 1080)},
    "1:1":  {"480p": (480, 480), "720p": (720, 720), "1080p": (1080, 1080)},
    "4:5":  {"480p": (480, 600), "720p": (720, 900), "1080p": (1080, 1350)},
}


_PROGRESS_LAST = {"pct": -1}


def emit_progress(pct, stage: str):
    """Kirim progres real-time ke worker lewat stderr: PROGRESS|<pct>|<stage>."""
    try:
        pct = int(round(float(pct)))
    except Exception:
        pct = 0
    pct = max(0, min(100, pct))
    # Jangan pernah mundur dalam satu proses.
    if pct < _PROGRESS_LAST["pct"] and pct != 0:
        pct = _PROGRESS_LAST["pct"]
    _PROGRESS_LAST["pct"] = pct
    stage = re.sub(r"\s+", " ", str(stage)).replace("|", "/").strip()
    print(f"PROGRESS|{pct}|{stage}", file=sys.stderr, flush=True)


def _fmt_clock(sec: float) -> str:
    sec = max(0, int(sec or 0))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def run_stream_lines(cmd, timeout=900):
    """Jalankan proses dan baca stdout+stderr baris demi baris (real-time). Return (returncode, lines)."""
    import threading

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )
    lines = []
    timer = threading.Timer(timeout, proc.kill)
    timer.daemon = True
    timer.start()
    try:
        buf = ""
        while True:
            chunk = proc.stdout.read(1)
            if chunk == "":
                break
            if chunk in ("\r", "\n"):
                if buf.strip():
                    lines.append(buf)
                    yield_line = buf
                    buf = ""
                    _STREAM_CB[0](yield_line) if _STREAM_CB[0] else None
                continue
            buf += chunk
        if buf.strip():
            lines.append(buf)
            if _STREAM_CB[0]:
                _STREAM_CB[0](buf)
    finally:
        timer.cancel()
        rc = proc.wait()
    return rc, lines


_STREAM_CB = [None]


def log(msg: str):
    print(f"[urus-klip] {msg}", file=sys.stderr, flush=True)


def find_ytdlp() -> str:
    for p in YTDLP_PATHS:
        if os.path.isfile(p) or shutil.which(p):
            return p
    return "yt-dlp"


def run_cmd(cmd, cwd=None, timeout=900):
    proc = subprocess.run(
        cmd,
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    return proc


def ffprobe_info(video_path: str) -> dict:
    cmd = [
        "ffprobe", "-v", "error",
        "-show_format", "-show_streams",
        "-of", "json", str(video_path),
    ]
    proc = run_cmd(cmd, timeout=60)
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe gagal: {proc.stderr.strip()[:400]}")
    data = json.loads(proc.stdout)
    streams = data.get("streams", [])
    vstream = next((s for s in streams if s.get("codec_type") == "video"), None)
    astream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not vstream:
        raise RuntimeError("File tidak memiliki stream video yang valid.")
    fmt = data.get("format", {})
    duration = float(fmt.get("duration") or vstream.get("duration") or 0.0)
    width = int(vstream.get("width") or 0)
    height = int(vstream.get("height") or 0)
    fps_str = vstream.get("r_frame_rate") or "30/1"
    try:
        num, den = fps_str.split("/")
        fps = float(num) / max(1.0, float(den))
    except Exception:
        fps = 30.0
    size_bytes = int(fmt.get("size") or os.path.getsize(video_path))
    return {
        "duration": round(duration, 2),
        "width": width,
        "height": height,
        "fps": round(fps, 2),
        "hasAudio": astream is not None,
        "sizeBytes": size_bytes,
    }


def download_youtube(url: str, job_dir: Path, quality: str = "720p") -> tuple[Path, dict]:
    ytdlp = find_ytdlp()
    height_limit = {"480p": 480, "720p": 720, "1080p": 1080}.get(quality, 720)
    fmt = (
        f"bestvideo[height<={height_limit}][ext=mp4]+bestaudio[ext=m4a]/"
        f"bestvideo[height<={height_limit}]+bestaudio/"
        f"best[height<={height_limit}]/best"
    )
    out_tpl = str(job_dir / "source.%(ext)s")
    cookie_args = get_yt_cookie_args(job_dir)

    emit_progress(2, "Membaca info video YouTube...")
    # First fetch metadata cleanly
    meta_cmd = [ytdlp, "--js-runtimes", "node", "--remote-components", "ejs:github", "--sleep-requests", "1", "--no-playlist", "--dump-json", "--no-warnings", *cookie_args, url]
    meta_proc = run_cmd(meta_cmd, timeout=90)
    meta = {}
    if meta_proc.returncode == 0 and meta_proc.stdout.strip():
        try:
            first_line = meta_proc.stdout.strip().splitlines()[0]
            info = json.loads(first_line)
            meta = {
                "title": info.get("title") or "Video YouTube",
                "uploader": info.get("uploader") or info.get("channel") or "",
                "thumbnail": info.get("thumbnail") or "",
                "sourceUrl": url,
                "webpageUrl": info.get("webpage_url") or url,
                "duration": float(info.get("duration") or 0),
            }
            # Simpan info lengkap (termasuk daftar subtitle) agar pengambilan subtitle tidak perlu request ulang.
            try:
                (job_dir / "_yt_info.json").write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
            except Exception:
                pass
        except Exception:
            pass

    dl_state = {"stream": 0, "last_raw": -1.0, "last_emit": 0.0}

    def on_line(line: str):
        if line.startswith("[download] Destination:"):
            if dl_state["last_raw"] >= 0:
                dl_state["stream"] += 1
            dl_state["last_raw"] = -1.0
            return
        m = re.search(r"\[download\]\s+(\d+(?:\.\d+)?)%", line)
        if not m:
            return
        raw = float(m.group(1))
        dl_state["last_raw"] = max(dl_state["last_raw"], raw)
        now = time.time()
        if now - dl_state["last_emit"] < 0.4 and raw < 100:
            return
        dl_state["last_emit"] = now
        # Video lalu audio: stream pertama 0-85%, stream kedua 85-100% dari bagian unduh.
        if dl_state["stream"] == 0:
            frac = raw / 100.0 * 0.85
        else:
            frac = 0.85 + raw / 100.0 * 0.15
        mapped = 5 + frac * 40
        extra = ""
        sp = re.search(r"at\s+(\S+/s)", line)
        eta = re.search(r"ETA\s+([\d:]+)", line)
        if sp:
            extra += f" {sp.group(1)}"
        if eta:
            extra += f" ETA {eta.group(1)}"
        emit_progress(mapped, f"Mengunduh YouTube ({raw:.0f}%{extra})...")

    base = [
        ytdlp,
        "--js-runtimes", "node", "--remote-components", "ejs:github", "--sleep-requests", "1", "--no-playlist",
        "--concurrent-fragments", "8",
        "--newline",
        "--progress",
        "--merge-output-format", "mp4",
        "-f", fmt,
        "-o", out_tpl,
    ]
    log(f"Mengunduh YouTube ({quality})...")
    emit_progress(5, f"Mengunduh YouTube ({quality})...")
    _STREAM_CB[0] = on_line
    try:
        rc, lines = run_stream_lines([*base, *cookie_args, url], timeout=900)
        if rc != 0:
            # Fallback with android,web player_client
            log("Percobaan pertama gagal, mencoba fallback player_client=android,web...")
            dl_state.update({"stream": 0, "last_raw": -1.0})
            rc, lines = run_stream_lines(
                [*base, "--extractor-args", "youtube:player_client=android,web", *cookie_args, url], timeout=900
            )
            if rc != 0:
                # Fallback 3: sebagian trek audio DASH (mis. trek bahasa asli) ditolak YouTube (HTTP 403),
                # sedangkan format gabungan progresif (mis. 18) masih bisa. Ambil video terbaik yang sudah
                # terunduh (bila ada) + audio dari format progresif, lalu gabungkan tanpa encode ulang.
                log("Unduhan format terpisah gagal, mencoba format gabungan progresif...")
                emit_progress(39, "Mencoba format cadangan YouTube...")
                if _download_progressive_fallback(ytdlp, url, job_dir, cookie_args, height_limit):
                    rc = 0
            if rc != 0:
                err_tail = "\n".join(lines)[-500:]
                if "not a bot" in err_tail.lower() or "sign in to confirm" in err_tail.lower():
                    raise RuntimeError("Sesi login YouTube ditolak YouTube. Buka shortcut 'Firefox YouTube (Urus Potong & Klip)' di CPU Box lalu login ulang YouTube sekali, atau tempel cookies baru di panel Cookies YouTube.")
                raise RuntimeError(f"Gagal mengunduh video YouTube: {err_tail}")
    finally:
        _STREAM_CB[0] = None
    emit_progress(45, "Unduhan YouTube selesai.")

    mp4_path = job_dir / "source.mp4"
    if not mp4_path.is_file():
        # Look for any source.* video file
        candidates = [p for p in job_dir.glob("source.*") if p.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov"}]
        if not candidates:
            raise RuntimeError("File video YouTube hasil unduhan tidak ditemukan.")
        mp4_path = candidates[0]

    return mp4_path, meta


def _download_progressive_fallback(ytdlp: str, url: str, job_dir: Path, cookie_args: list, height_limit: int) -> bool:
    prog_tpl = str(job_dir / "progressive.%(ext)s")
    cmd = [
        ytdlp,
        "--js-runtimes", "node", "--remote-components", "ejs:github", "--sleep-requests", "1", "--no-playlist",
        "--concurrent-fragments", "8", "--newline", "--progress",
        "-f", "best[acodec!=none][vcodec!=none]/best[acodec!=none]/18",
        "-o", prog_tpl,
        *cookie_args,
        url,
    ]
    rc, _lines = run_stream_lines(cmd, timeout=900)
    prog = [p for p in job_dir.glob("progressive.*") if p.suffix.lower() in {".mp4", ".mkv", ".webm"} and p.stat().st_size > 10_000]
    if rc != 0 or not prog:
        return False
    prog_path = prog[0]
    try:
        prog_has_audio = ffprobe_info(str(prog_path))["hasAudio"]
    except Exception:
        prog_has_audio = False
    if not prog_has_audio:
        return False
    # Video terpisah yang sudah terunduh penuh (lebih tinggi dari progresif) -> gabungkan.
    partials = [
        p for p in job_dir.glob("source.f*.*")
        if p.suffix.lower() in {".mp4", ".mkv", ".webm"} and not p.name.endswith(".part")
    ]
    best_video = None
    best_h = 0
    for p in partials:
        try:
            info = ffprobe_info(str(p))
        except Exception:
            continue
        if info["height"] > best_h:
            best_h, best_video = info["height"], p
    out = job_dir / "source.mp4"
    if best_video is not None and best_video.suffix.lower() == ".mp4":
        emit_progress(43, f"Menggabungkan video {best_h}p dengan audio...")
        m = run_cmd([
            "ffmpeg", "-y", "-i", str(best_video), "-i", str(prog_path),
            "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", str(out),
        ], timeout=600)
        if m.returncode == 0 and out.is_file():
            best_video.unlink(missing_ok=True)
            prog_path.unlink(missing_ok=True)
            log(f"Video {best_h}p digabung dengan audio dari format cadangan.")
            return True
    # Pakai file progresif langsung.
    if prog_path.suffix.lower() == ".mp4":
        shutil.move(str(prog_path), str(out))
    else:
        m = run_cmd(["ffmpeg", "-y", "-i", str(prog_path), "-c", "copy", str(out)], timeout=600)
        if m.returncode != 0:
            return False
        prog_path.unlink(missing_ok=True)
    log("Memakai format gabungan progresif YouTube.")
    return out.is_file()


def download_gdrive(url: str, job_dir: Path) -> tuple[Path, dict]:
    import gdown

    out_path = job_dir / "source_gdrive.mp4"
    log("Mengunduh video dari Google Drive...")
    try:
        res = gdown.download(url=url, output=str(out_path), quiet=False, fuzzy=True)
    except Exception as e:
        raise RuntimeError(
            f"Gagal mengunduh dari Google Drive. Pastikan link sudah diatur 'Siapa saja yang memiliki link dapat melihat' (Public). Detail: {e}"
        )

    if not res or not out_path.is_file() or out_path.stat().st_size < 10_000:
        raise RuntimeError(
            "Link Google Drive tidak bisa diunduh (kemungkinan file masih private atau bukan file video). Atur izin berbagi Drive ke 'Siapa saja yang memiliki link'."
        )

    # Check if HTML error page was downloaded instead of video
    with open(out_path, "rb") as f:
        head = f.read(256)
    if b"<html" in head.lower() or b"<!doctype html" in head.lower():
        out_path.unlink(missing_ok=True)
        raise RuntimeError(
            "Google Drive mengembalikan halaman login/izin (file masih private). Ubah izin file Drive menjadi publik ('Anyone with the link')."
        )

    final_path = job_dir / "source.mp4"
    # Probe; if valid video rename/keep
    try:
        ffprobe_info(str(out_path))
    except Exception:
        out_path.unlink(missing_ok=True)
        raise RuntimeError("File dari Google Drive bukan video yang valid atau korup.")
    shutil.move(str(out_path), str(final_path))
    return final_path, {"title": "Video Google Drive", "sourceUrl": url}


def _clean_caption_text(t: str) -> str:
    import html

    t = re.sub(r"<[^>]+>", "", t or "")
    t = html.unescape(t)
    t = t.replace("\u200b", "").replace("\xa0", " ")
    return re.sub(r"\s+", " ", t).strip()


def _parse_json3(path: Path) -> list:
    data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    words = []
    plain_events = []
    for ev in data.get("events", []) or []:
        segs = ev.get("segs")
        if not segs:
            continue
        t0 = float(ev.get("tStartMs") or 0)
        dur = float(ev.get("dDurationMs") or 0)
        if ev.get("aAppend"):
            continue  # baris '\n' pemisah rolling caption
        has_offsets = any("tOffsetMs" in s for s in segs[1:])
        if has_offsets or len(segs) > 1:
            for s in segs:
                txt = _clean_caption_text(s.get("utf8", ""))
                if not txt:
                    continue
                st = (t0 + float(s.get("tOffsetMs") or 0)) / 1000.0
                words.append({"start": st, "text": txt})
        else:
            txt = _clean_caption_text("".join(s.get("utf8", "") for s in segs))
            if txt:
                plain_events.append({"start": t0 / 1000.0, "end": (t0 + dur) / 1000.0, "text": txt})
    if words:
        words.sort(key=lambda w: w["start"])
        out_words = []
        for i, w in enumerate(words):
            nxt = words[i + 1]["start"] if i + 1 < len(words) else w["start"] + 1.5
            end = min(nxt, w["start"] + 3.0) if nxt > w["start"] else w["start"] + 0.3
            out_words.append({"start": round(w["start"], 2), "end": round(max(end, w["start"] + 0.1), 2), "word": w["text"]})
        return _group_words_into_segments(out_words)
    return _dedupe_rolling_segments(plain_events)


def _group_words_into_segments(words: list, max_words: int = 12, max_dur: float = 6.0) -> list:
    segs = []
    buf = []
    for w in words:
        if buf and (w["start"] - buf[-1]["end"] > 1.5):
            segs.append(buf)
            buf = []
        buf.append(w)
        if len(buf) >= max_words or re.search(r"[.!?]$", w["word"]) or (buf[-1]["end"] - buf[0]["start"]) >= max_dur:
            segs.append(buf)
            buf = []
    if buf:
        segs.append(buf)
    out = []
    for i, b in enumerate(segs):
        text = " ".join(x["word"] for x in b).strip()
        if not text:
            continue
        out.append({
            "id": len(out) + 1,
            "start": b[0]["start"],
            "end": max(b[0]["start"] + 0.3, b[-1]["end"]),
            "text": text,
            "words": b,
        })
    return out


def _dedupe_rolling_segments(items: list) -> list:
    """Bersihkan auto-caption bergulir: buang baris yang hanya mengulang baris sebelumnya."""
    cleaned = []
    for it in items:
        text = it["text"]
        if not text:
            continue
        if cleaned:
            prev = cleaned[-1]
            if text == prev["text"]:
                prev["end"] = max(prev["end"], it["end"])
                continue
            if prev["text"].endswith(text) or text in prev["text"]:
                continue
        cleaned.append(dict(it))
    # Rolling caption: baris baru = baris lama + tambahan; potong bagian yang sudah muncul.
    out = []
    prev_text = ""
    for it in cleaned:
        text = it["text"]
        if prev_text and text.startswith(prev_text + " "):
            text = text[len(prev_text):].strip()
        prev_text = it["text"]
        if text:
            out.append({**it, "text": text})
    segs = []
    for it in out:
        parts = it["text"].split()
        st, en = it["start"], max(it["end"], it["start"] + 0.3)
        step = (en - st) / max(1, len(parts))
        words = [{"start": round(st + i * step, 2), "end": round(st + (i + 1) * step, 2), "word": p} for i, p in enumerate(parts)]
        segs.append({"id": len(segs) + 1, "start": round(st, 2), "end": round(en, 2), "text": it["text"], "words": words})
    return segs


def _vtt_time(s: str) -> float:
    s = s.strip().replace(",", ".")
    parts = s.split(":")
    parts = [float(x) for x in parts]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    return parts[0]


def _parse_vtt_srt(path: Path) -> list:
    txt = path.read_text(encoding="utf-8", errors="replace")
    items = []
    blocks = re.split(r"\n\s*\n", txt.replace("\r\n", "\n"))
    for b in blocks:
        lines = [l for l in b.split("\n")]
        idx = next((i for i, l in enumerate(lines) if "-->" in l), None)
        if idx is None:
            continue
        m = re.match(r"\s*([\d:.,]+)\s*-->\s*([\d:.,]+)", lines[idx])
        if not m:
            continue
        raw = " ".join(lines[idx + 1:])
        text = _clean_caption_text(raw)
        if text:
            items.append({"start": _vtt_time(m.group(1)), "end": _vtt_time(m.group(2)), "text": text})
    return _dedupe_rolling_segments(items)


def _subtitle_lang_rank(name: str, language: str) -> tuple:
    # name contoh: sub.id.json3, sub.id-orig.vtt
    parts = name.split(".")
    lang = parts[1] if len(parts) >= 3 else ""
    ext = parts[-1]
    prefs = ["id", "id-orig", "en", "en-orig"]
    if language and language != "auto":
        prefs = [language, language + "-orig"] + [p for p in prefs if not p.startswith(language)]
    lr = prefs.index(lang) if lang in prefs else (len(prefs) if not lang.endswith("-orig") else len(prefs) + 1)
    er = {"json3": 0, "vtt": 1, "srt": 2}.get(ext, 3)
    return (lr, er)


def fetch_youtube_subtitles(url: str, job_dir: Path, cookie_args: list, language: str = "auto"):
    """Ambil subtitle/auto-caption YouTube tanpa mengunduh video. Return dict transcript atau None."""
    ytdlp = find_ytdlp()
    subs_dir = job_dir / "subs"
    subs_dir.mkdir(parents=True, exist_ok=True)
    emit_progress(46, "Mengambil subtitle YouTube...")
    cmd = [
        ytdlp,
        "--js-runtimes", "node", "--remote-components", "ejs:github",
        "--skip-download", "--write-sub", "--write-auto-sub",
        "--sub-langs", "id,id-orig,en,en-orig,.*",
        "--sub-format", "json3/vtt/srt",
        "--no-playlist", "--sleep-requests", "1", "--no-warnings",
        "-o", str(subs_dir / "sub.%(ext)s"),
    ]
    info_path = job_dir / "_yt_info.json"
    cmd += list(cookie_args)
    if info_path.is_file():
        cmd += ["--load-info-json", str(info_path)]
    else:
        cmd += [url]
    try:
        proc = run_cmd(cmd, timeout=180)
    except Exception as e:
        log(f"Subtitle YouTube gagal diambil ({e}); pakai Whisper.")
        return None
    files = [p for p in subs_dir.iterdir() if p.suffix.lower() in {".json3", ".vtt", ".srt"} and p.stat().st_size > 0]
    if not files:
        tail = ((proc.stderr or "") + (proc.stdout or ""))[-200:]
        log("Video tidak punya subtitle YouTube yang bisa dipakai; pakai Whisper.")
        return None
    files.sort(key=lambda p: _subtitle_lang_rank(p.name, language))
    for f in files:
        try:
            segs = _parse_json3(f) if f.suffix.lower() == ".json3" else _parse_vtt_srt(f)
        except Exception as e:
            log(f"Gagal membaca subtitle {f.name}: {e}")
            continue
        total_chars = sum(len(s["text"]) for s in segs)
        if len(segs) >= 5 and total_chars >= 80:
            parts = f.name.split(".")
            lang = parts[1] if len(parts) >= 3 else (language if language != "auto" else "id")
            lang = lang.replace("-orig", "") or "id"
            log(f"Subtitle YouTube terbaca instan ({len(segs)} segmen, bahasa {lang}).")
            return {"language": lang, "languageProbability": 1.0, "source": "youtube_subtitles", "segments": segs}
    log("Subtitle YouTube terlalu pendek/kosong; pakai Whisper.")
    return None


def extract_audio_16k(video_path: Path) -> np.ndarray:
    cmd = [
        "ffmpeg", "-y", "-i", str(video_path),
        "-vn", "-ac", "1", "-ar", "16000",
        "-f", "f32le", "pipe:1",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=300)
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError(f"Gagal mengekstrak audio 16kHz: {proc.stderr.decode('utf-8', 'replace')[-300:]}")
    return np.frombuffer(proc.stdout, dtype=np.float32)


def transcribe_video(video_path: Path, language: str = "auto", model_name: str = "base", total_duration: float = 0.0) -> dict:
    emit_progress(50, "Mengekstrak audio 16kHz mono...")
    log("Mengekstrak audio 16kHz mono...")
    audio_np = extract_audio_16k(video_path)
    if not total_duration or total_duration <= 0:
        total_duration = len(audio_np) / 16000.0
    emit_progress(52, f"Memuat model Whisper AI ({model_name})...")
    log(f"Memuat model faster-whisper ({model_name}, int8)...")
    threads = max(4, os.cpu_count() or 4)
    model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=threads)
    lang_arg = None if (not language or language == "auto") else language
    log("Menjalankan transkripsi audio...")
    emit_progress(55, "Transkripsi audio (0%)...")
    segments_gen, info = model.transcribe(
        audio_np,
        language=lang_arg,
        word_timestamps=True,
        vad_filter=True,
        beam_size=1,
        vad_parameters={"min_silence_duration_ms": 400},
    )
    segments = []
    last_pct = 0.0
    for idx, seg in enumerate(segments_gen):
        try:
            done = min(1.0, float(seg.end) / max(1.0, float(total_duration)))
            raw_pct = done * 100.0
            if raw_pct - last_pct >= 2.0 or idx == 0:
                last_pct = raw_pct
                emit_progress(
                    55 + done * 33,
                    f"Transkripsi audio ({raw_pct:.0f}% — {_fmt_clock(seg.end)} / {_fmt_clock(total_duration)})...",
                )
        except Exception:
            pass
        words = []
        if seg.words:
            for w in seg.words:
                txt = (w.word or "").strip()
                if txt:
                    words.append({
                        "start": round(float(w.start), 2),
                        "end": round(float(w.end), 2),
                        "word": txt,
                    })
        text = (seg.text or "").strip()
        if not text:
            continue
        segments.append({
            "id": idx + 1,
            "start": round(float(seg.start), 2),
            "end": round(float(seg.end), 2),
            "text": text,
            "words": words,
        })
    emit_progress(88, f"Transkripsi audio selesai ({len(segments)} segmen).")
    return {
        "language": getattr(info, "language", lang_arg or "id"),
        "languageProbability": round(float(getattr(info, "language_probability", 0.0)), 3),
        "source": "whisper",
        "segments": segments,
    }



FILLER_WORDS = {
    "eh", "oh", "nah", "jadi", "ya", "terus", "kayak", "gitu", "cuman", "cuma", "nih", "sih", "tuh",
    "anu", "kan", "deh", "dong", "loh", "lho", "hmm", "mmm", "ehm", "emm", "yah", "trus", "terus",
    "oke", "ok", "nah,", "gitu,", "iya", "yaudah",
}
TITLE_KEYWORDS = {
    "ternyata", "diam-diam", "mark", "markup", "mark up", "bohong", "ketahuan", "rahasia", "kenapa",
    "gimana", "bagaimana", "mengapa", "berapa", "padahal", "tapi", "akhirnya", "masalah", "uang",
    "harga", "naik", "naikin", "dinaikin", "rugi", "untung", "penting", "jangan", "harus", "viral",
}


def _norm_word(w: str) -> str:
    return re.sub(r"[^\w-]", "", (w or "").lower())


def _strip_edge_fillers(words: list) -> list:
    words = list(words)
    while len(words) > 3 and _norm_word(words[0]) in (FILLER_WORDS | {"berarti"}):
        words.pop(0)
    while len(words) > 4 and _norm_word(words[-1]) in FILLER_WORDS:
        words.pop()
    return words


def _sentence_case(s: str) -> str:
    s = re.sub(r"\s+", " ", s).strip(" ,.-;:")
    if not s:
        return s
    # Rapikan huruf kapital semua -> kecilkan dulu, lalu kapital awal
    if s.isupper():
        s = s.lower()
    return s[0].upper() + s[1:]


def make_hook_title(text: str) -> str:
    """Judul hook otomatis 5-9 kata yang nyambung dengan inti klip (bukan potongan 2 kata)."""
    clean = re.sub(r"\[[^\]]*\]", " ", text or "")
    clean = re.sub(r"\s+", " ", clean).strip()
    if not clean:
        return "Momen Menarik di Podcast Ini"
    clean = re.sub(r"(?i)(^|\s)(eh|oh|nah|anu|hmm|ehm)(?=\s|[,.!?])[,]?\s*", " ", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", clean) if s.strip()]
    cands = []
    for i, s in enumerate(sentences):
        words = _strip_edge_fillers(s.split())
        # kalimat sangat pendek tanpa isi (mis. "Bagus.") jangan dijadikan awal judul
        if len(words) <= 2 and not re.search(r"\d", s):
            continue
        # Kalimat terlalu pendek: gabung dengan kalimat berikutnya supaya utuh
        j = i
        while len(words) < 5 and j + 1 < len(sentences) and len(words) < 9:
            j += 1
            words = words + _strip_edge_fillers(sentences[j].split())
        if len(words) < 4:
            continue
        is_q = "?" in s or (j > i and "?" in sentences[j])
        cands.append((i, words, is_q))
    if not cands:
        words = _strip_edge_fillers(clean.split())
        cands = [(0, words, "?" in clean)]

    def score(c):
        i, words, is_q = c
        low = " ".join(words).lower()
        sc = 0.0
        n = len(words)
        if 5 <= n <= 11:
            sc += 4
        elif n > 11:
            sc += 2
        if is_q:
            sc += 3.0
        if re.search(r"\d", low):
            sc += 2.0
        sc += 1.5 * sum(1 for k in TITLE_KEYWORDS if k in low)
        # kalimat yang isinya cuma basa-basi dapat penalti
        content = [w for w in words if _norm_word(w) not in FILLER_WORDS]
        if len(content) < 4:
            sc -= 5
        sc -= 0.15 * i  # sedikit preferensi bagian awal
        return sc

    best = max(cands, key=score)
    words = list(best[1])
    is_q = best[2]
    if len(words) > 9:
        # potong di 9 kata, tapi kalau ada tanda tanya lebih awal (>=5 kata) pakai itu
        cut = 10 if (is_q and len(words) == 10) else 9
        for k in range(4, min(9, len(words))):
            if words[k].endswith("?"):
                cut = k + 1
                break
        words = words[:cut]
        is_q = is_q and words[-1].endswith("?")
    words = _strip_edge_fillers(words)
    title = " ".join(words).strip(" ,.;:-")
    if is_q and not title.endswith("?"):
        title = title.rstrip("!.") + "?"
    elif not is_q:
        title = title.rstrip(",")
    title = _sentence_case(title)
    if len(title.split()) < 4:
        # fallback: ambil 5-9 kata pertama yang bermakna dari seluruh teks
        allw = _strip_edge_fillers(clean.split())[:8]
        title = _sentence_case(" ".join(allw))
    return title or "Momen Menarik di Podcast Ini"


make_clip_title = make_hook_title


def _title_is_fragment(title: str) -> bool:
    words = [w for w in (title or "").split() if w.strip()]
    if len(words) <= 3:
        return True
    content = [w for w in words if _norm_word(w) not in FILLER_WORDS]
    return len(content) <= 2



def _split_words_proportional(text: str, start: float, end: float) -> list:
    parts = (text or "").split()
    if not parts:
        return []
    weights = [max(1, len(re.sub(r"[^\w]", "", p)) or 1) for p in parts]
    total = float(sum(weights))
    dur = max(0.05, end - start)
    out = []
    acc = 0.0
    for p, w in zip(parts, weights):
        s = start + dur * acc / total
        acc += w
        e = start + dur * acc / total
        out.append({"start": round(s, 3), "end": round(e, 3), "word": p})
    return out


def build_clip_subtitles(segments: list, start_sec: float, end_sec: float, max_words: int = 5) -> list:
    """Slice word-level timestamps into subtitle lines relative to clip start (menyimpan timing per kata)."""
    all_words = []
    for seg in segments:
        if seg["end"] <= start_sec or seg["start"] >= end_sec:
            continue
        if seg.get("words"):
            for w in seg["words"]:
                if w["end"] <= start_sec or w["start"] >= end_sec:
                    continue
                all_words.append({
                    "start": max(0.0, round(w["start"] - start_sec, 2)),
                    "end": min(round(end_sec - start_sec, 2), round(w["end"] - start_sec, 2)),
                    "word": w["word"],
                })
        else:
            s_start = max(0.0, seg["start"] - start_sec)
            s_end = min(end_sec - start_sec, seg["end"] - start_sec)
            all_words.extend(_split_words_proportional(seg["text"], s_start, s_end))

    lines = []
    buf = []

    def flush():
        if not buf:
            return
        lines.append({
            "start": round(buf[0]["start"], 2),
            "end": round(max(buf[0]["start"] + 0.3, buf[-1]["end"]), 2),
            "text": " ".join(x["word"] for x in buf),
            "words": [{"start": round(x["start"], 2), "end": round(x["end"], 2), "word": x["word"]} for x in buf],
        })

    for w in all_words:
        buf.append(w)
        ends_punct = bool(re.search(r"[.!?]$", w["word"]))
        dur = buf[-1]["end"] - buf[0]["start"]
        if len(buf) >= max_words or ends_punct or dur >= 2.6:
            flush()
            buf = []
    flush()
    return lines


def _norm_text(t: str) -> str:
    return re.sub(r"[^\w]+", "", (t or "").lower())


def resolve_subtitle_words(subtitles: list, transcript_segs: list, clip_start: float, clip_end: float) -> list:
    """
    Kembalikan daftar kata [{start,end,word}] (waktu relatif klip) untuk subtitle.
    - Pakai timing kata asli bila baris masih punya 'words' dan teksnya belum diedit.
    - Kalau tidak ada, cocokkan dengan kata transkrip pada rentang waktu baris itu.
    - Kalau tetap tidak cocok (diedit manual), bagi durasi proporsional panjang karakter.
    """
    clip_dur = max(0.1, clip_end - clip_start)
    twords = []
    for seg in transcript_segs or []:
        if seg.get("end", 0) <= clip_start - 0.5 or seg.get("start", 0) >= clip_end + 0.5:
            continue
        if seg.get("words"):
            for w in seg["words"]:
                twords.append({
                    "start": float(w["start"]) - clip_start,
                    "end": float(w["end"]) - clip_start,
                    "word": w["word"],
                })
        else:
            twords.extend(_split_words_proportional(seg.get("text", ""), float(seg["start"]) - clip_start, float(seg["end"]) - clip_start))
    twords.sort(key=lambda w: w["start"])

    out = []
    for s in subtitles or []:
        txt = (s.get("text") or "").strip()
        if not txt:
            continue
        st = max(0.0, float(s.get("start", 0.0)))
        en = min(clip_dur, float(s.get("end", st + 1.0)))
        if en <= st:
            en = min(clip_dur, st + 0.6)
        words = None
        sw = s.get("words")
        if sw and _norm_text(" ".join(w.get("word", "") for w in sw)) == _norm_text(txt):
            words = [{
                "start": max(st, min(en, float(w.get("start", st)))),
                "end": max(st, min(en, float(w.get("end", en)))),
                "word": w.get("word", ""),
            } for w in sw if (w.get("word") or "").strip()]
        if not words and twords:
            cand = [w for w in twords if (w["start"] + w["end"]) / 2.0 >= st - 0.15 and (w["start"] + w["end"]) / 2.0 <= en + 0.15]
            if cand and _norm_text(" ".join(w["word"] for w in cand)) == _norm_text(txt):
                words = [{"start": max(st, w["start"]), "end": min(en, max(w["end"], w["start"] + 0.05)), "word": w["word"]} for w in cand]
        if not words:
            words = _split_words_proportional(txt, st, en)
        # buang kata non-ucapan seperti [tertawa]? tetap tampilkan apa adanya
        for w in words:
            out.append(w)
    out.sort(key=lambda w: w["start"])
    # pastikan monoton
    for i in range(1, len(out)):
        if out[i]["start"] < out[i - 1]["start"]:
            out[i]["start"] = out[i - 1]["start"]
    return out


def group_words_for_display(words: list, max_words: int = 4, max_chars: int = 22) -> list:
    groups = []
    buf = []
    for w in words:
        if buf:
            gap = w["start"] - buf[-1]["end"]
            chars = len(" ".join(x["word"] for x in buf + [w]))
            prev_punct = bool(re.search(r"[.!?]$", buf[-1]["word"]))
            if len(buf) >= max_words or chars > max_chars or gap > 0.9 or prev_punct:
                groups.append(buf)
                buf = []
        buf.append(w)
    if buf:
        groups.append(buf)
    # grup 1 kata yang menggantung setelah grup penuh: biarkan (tetap terbaca)
    return groups


def detect_highlights(
    segments: list,
    video_duration: float,
    focus_topics: str = "",
    target_duration: int = 60,
    max_highlights: int = 6,
) -> list:
    topics = [t.strip().lower() for t in re.split(r"[,;\n]+", focus_topics or "") if t.strip()]
    target_dur = max(15, min(300, int(target_duration or 60)))

    if not segments:
        # Fallback: single clip covering start of video
        end_s = min(video_duration, float(target_dur))
        return [{
            "id": "clip-1",
            "title": "Klip Utama",
            "reason": "Tidak ada transkrip terdeteksi — klip otomatis dari awal video",
            "score": 70,
            "startSec": 0.0,
            "endSec": round(end_s, 2),
            "durationSec": round(end_s, 2),
            "matchedTopics": [],
            "excerpt": "",
            "subtitles": [],
        }]

    # If video is shorter than target_dur * 1.15, return 1 full highlight + optional shorter punchy clip
    min_dur = max(12.0, min(target_dur * 0.55, video_duration * 0.85))
    max_dur = min(video_duration, target_dur * 1.35)

    candidates = []
    n = len(segments)
    for i in range(n):
        start_s = segments[i]["start"]
        for j in range(i, n):
            end_s = segments[j]["end"]
            dur = end_s - start_s
            if dur < min_dur and j < n - 1:
                continue
            if dur > max_dur and j > i:
                break

            window_segs = segments[i : j + 1]
            text = " ".join(s["text"] for s in window_segs)
            low = text.lower()
            words = re.findall(r"[a-zA-Z0-9\u00C0-\u024F]+", low)
            word_count = len(words)
            wps = word_count / max(1.0, dur)

            score = 50.0
            reasons = []
            matched = []

            # 1. Topic / keyword match
            for tp in topics:
                if tp in low:
                    score += 32.0
                    matched.append(tp)
                else:
                    # partial word match
                    tp_words = [w for w in tp.split() if len(w) >= 3]
                    if tp_words and all(w in low for w in tp_words):
                        score += 24.0
                        matched.append(tp)
            if matched:
                reasons.append(f"Cocok topik: {', '.join(matched[:3])}")

            # 2. Hook & important point signals
            hook_hits = sum(1 for w in words if w in HOOK_WORDS)
            q_hits = text.count("?")
            num_hits = len(re.findall(r"\b\d+\b", text))
            if hook_hits >= 2 or q_hits >= 1:
                score += min(18.0, hook_hits * 3.0 + q_hits * 5.0)
                reasons.append("Kalimat hook & poin kuat")
            if num_hits >= 1:
                score += min(6.0, num_hits * 2.5)

            # 3. Speaking density
            if 1.8 <= wps <= 3.8:
                score += 10.0
                reasons.append("Alur bicara padat")
            elif wps > 1.2:
                score += 5.0

            # 4. Natural boundaries
            if i == 0 or (segments[i]["start"] - segments[i - 1]["end"]) >= 0.45:
                score += 5.0
            if re.search(r"[.!?]$", window_segs[-1]["text"]):
                score += 5.0

            # 5. Duration fit
            dur_diff = abs(dur - target_dur) / max(1.0, target_dur)
            score += max(0.0, 10.0 * (1.0 - dur_diff))

            candidates.append({
                "startSec": round(start_s, 2),
                "endSec": round(end_s, 2),
                "durationSec": round(dur, 2),
                "rawScore": score,
                "matchedTopics": matched,
                "reasons": reasons or ["Segmen pembahasan utuh"],
                "text": text,
            })

    if not candidates:
        full_text = " ".join(s["text"] for s in segments)
        end_s = min(video_duration, float(target_dur))
        candidates.append({
            "startSec": 0.0,
            "endSec": round(end_s, 2),
            "durationSec": round(end_s, 2),
            "rawScore": 75.0,
            "matchedTopics": [],
            "reasons": ["Ringkasan utama video"],
            "text": full_text,
        })

    # Sort descending by rawScore
    candidates.sort(key=lambda c: c["rawScore"], reverse=True)

    # Greedy non-overlapping selection
    selected = []
    for cand in candidates:
        if len(selected) >= max_highlights:
            break
        overlaps = False
        for s in selected:
            inter = max(0.0, min(cand["endSec"], s["endSec"]) - max(cand["startSec"], s["startSec"]))
            min_len = min(cand["durationSec"], s["durationSec"])
            if min_len > 0 and (inter / min_len) > 0.2:
                overlaps = True
                break
        if not overlaps:
            selected.append(cand)

    # Rapikan batas awal/akhir highlight agar mulai & berhenti di batas kalimat yang wajar
    def _seg_index_at(t, key):
        best_i, best_d = None, 1e9
        for si, sg in enumerate(segments):
            d = abs(float(sg[key]) - t)
            if d < best_d:
                best_i, best_d = si, d
        return best_i

    for c in selected:
        try:
            i0 = _seg_index_at(c["startSec"], "start")
            j0 = _seg_index_at(c["endSec"], "end")
            if i0 is None or j0 is None:
                continue
            limit = max_dur * 1.2
            if i0 > 0:
                first_words = len(segments[i0]["text"].split())
                prev = segments[i0 - 1]
                gap = segments[i0]["start"] - prev["end"]
                prev_ends_sentence = bool(re.search(r"[.!?]$", prev["text"].strip()))
                starts_lower = segments[i0]["text"][:1].islower()
                if gap <= 1.5 and (first_words <= 3 or not prev_ends_sentence or starts_lower):
                    if c["endSec"] - prev["start"] <= limit:
                        i0 -= 1
                        c["startSec"] = round(prev["start"], 2)
            steps = 0
            while j0 + 1 < len(segments) and steps < 3 and not re.search(r"[.!?]$", segments[j0]["text"].strip()):
                nxt = segments[j0 + 1]
                if nxt["start"] - segments[j0]["end"] > 1.5 or nxt["end"] - c["startSec"] > limit:
                    break
                j0 += 1
                c["endSec"] = round(nxt["end"], 2)
                steps += 1
            c["durationSec"] = round(c["endSec"] - c["startSec"], 2)
            c["text"] = " ".join(sg["text"] for sg in segments[i0 : j0 + 1])
        except Exception:
            pass

    # Normalize scores to 68..98
    max_raw = max(c["rawScore"] for c in selected) if selected else 100.0
    min_raw = min(c["rawScore"] for c in selected) if selected else 50.0
    highlights = []
    for idx, c in enumerate(selected, start=1):
        if max_raw > min_raw:
            norm = 72 + int(round(26 * (c["rawScore"] - min_raw) / (max_raw - min_raw)))
        else:
            norm = 88
        if c["matchedTopics"]:
            norm = min(99, max(norm, 90))
        highlights.append({
            "id": f"clip-{idx}",
            "title": make_hook_title(c["text"]),
            "reason": " • ".join(dict.fromkeys(c["reasons"]))[:120],
            "score": norm,
            "startSec": c["startSec"],
            "endSec": c["endSec"],
            "durationSec": c["durationSec"],
            "matchedTopics": c["matchedTopics"],
            "excerpt": c["text"][:220] + ("..." if len(c["text"]) > 220 else ""),
            "subtitles": build_clip_subtitles(segments, c["startSec"], c["endSec"]),
        })
    return highlights


def track_active_speaker_x(
    video_path: Path,
    start_sec: float,
    end_sec: float,
    in_w: int,
    in_h: int,
    crop_w: int,
    sample_interval: float = 0.5,
) -> tuple[list[tuple[float, float]], dict]:
    """
    Detect faces at ~2fps across [start_sec, end_sec].
    If multiple faces exist (e.g. 2-person podcast), score lower-face (mouth) motion
    between consecutive frames with hysteresis so the crop locks smoothly onto the active speaker.
    Returns (list of (t_rel, crop_x), tracking_stats).
    """
    max_x = max(0, in_w - crop_w)
    center_x = max_x / 2.0
    if max_x <= 4:
        return [(0.0, 0.0)], {"facesDetectedFrames": 0, "multiSpeakerFrames": 0, "mode": "no_crop_needed"}

    frontal_xml = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    profile_xml = cv2.data.haarcascades + "haarcascade_profileface.xml"
    frontal_cascade = cv2.CascadeClassifier(frontal_xml)
    profile_cascade = cv2.CascadeClassifier(profile_xml)

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return [(0.0, center_x)], {"facesDetectedFrames": 0, "multiSpeakerFrames": 0, "mode": "fallback_center"}

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    scale = min(1.0, 480.0 / max(1, in_w))

    prev_gray = None
    active_cx = in_w / 2.0
    ema_cx = in_w / 2.0
    switch_candidate_cx = None
    switch_streak = 0

    samples = []
    faces_frames = 0
    multi_frames = 0
    total_frames = 0

    t = start_sec
    while t <= end_sec + 0.01:
        frame_idx = int(t * fps)
        cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        total_frames += 1

        small = cv2.resize(frame, (int(in_w * scale), int(in_h * scale))) if scale < 1.0 else frame
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        gray_eq = cv2.equalizeHist(gray)

        faces = frontal_cascade.detectMultiScale(
            gray_eq, scaleFactor=1.12, minNeighbors=5, minSize=(26, 26)
        )
        if len(faces) == 0:
            faces = profile_cascade.detectMultiScale(
                gray_eq, scaleFactor=1.15, minNeighbors=5, minSize=(26, 26)
            )

        if len(faces) > 0:
            faces_frames += 1
            if len(faces) > 1:
                multi_frames += 1

            # Score each face: mouth/lower-face motion activity + face area
            scored = []
            for (fx, fy, fw, fh) in faces:
                cx_orig = (fx + fw / 2.0) / scale
                area_score = (fw * fh) / float(gray.shape[0] * gray.shape[1])

                # Lower 45% of face = mouth/chin region for active speaker detection
                my1 = int(fy + fh * 0.55)
                my2 = min(gray.shape[0], int(fy + fh * 1.02))
                mx1 = max(0, int(fx + fw * 0.15))
                mx2 = min(gray.shape[1], int(fx + fw * 0.85))
                motion_score = 0.0
                if prev_gray is not None and my2 > my1 and mx2 > mx1:
                    diff = cv2.absdiff(gray[my1:my2, mx1:mx2], prev_gray[my1:my2, mx1:mx2])
                    motion_score = float(np.mean(diff))

                # Proximity bonus to current active speaker (stability)
                dist_norm = abs(cx_orig - active_cx) / max(1.0, in_w)
                stability_bonus = max(0.0, 1.0 - dist_norm) * 4.0

                total_score = motion_score * 2.2 + area_score * 80.0 + stability_bonus
                scored.append((total_score, motion_score, cx_orig))

            scored.sort(key=lambda x: x[0], reverse=True)
            best_score, best_motion, best_cx = scored[0]

            # Hysteresis: if jumping far (>18% of width), require 2 consecutive samples
            if abs(best_cx - active_cx) > in_w * 0.18:
                if switch_candidate_cx is not None and abs(best_cx - switch_candidate_cx) < in_w * 0.15:
                    switch_streak += 1
                else:
                    switch_candidate_cx = best_cx
                    switch_streak = 1
                if switch_streak >= 2:
                    active_cx = best_cx
                    switch_streak = 0
                    switch_candidate_cx = None
            else:
                active_cx = best_cx
                switch_streak = 0
                switch_candidate_cx = None

            # Smooth EMA
            ema_cx = 0.65 * ema_cx + 0.35 * active_cx
        else:
            # Gently drift back toward last known or center only slightly
            ema_cx = 0.92 * ema_cx + 0.08 * active_cx

        crop_x = max(0.0, min(float(max_x), ema_cx - crop_w / 2.0))
        samples.append((round(t - start_sec, 2), round(crop_x, 1)))
        prev_gray = gray
        t += sample_interval

    cap.release()
    if not samples:
        samples = [(0.0, round(center_x, 1))]

    return samples, {
        "totalSampledFrames": total_frames,
        "facesDetectedFrames": faces_frames,
        "multiSpeakerFrames": multi_frames,
        "mode": "active_speaker_auto" if faces_frames > 0 else "center_fallback",
    }


def build_crop_x_expr(samples: list[tuple[float, float]], max_x: int) -> str:
    """Build an FFmpeg piecewise-linear expression for crop x(t) from (t, x) samples."""
    if not samples or len(samples) == 1:
        val = int(round(samples[0][1])) if samples else max_x // 2
        return str(max(0, min(max_x, val)))

    # Downsample to <= 25 keyframes (every ~1.5-2s) so FFmpeg expression stays super fast & concise
    step = max(1, len(samples) // 24)
    kf = samples[::step]
    if kf[-1][0] != samples[-1][0]:
        kf.append(samples[-1])

    # Build nested if(lt(t, t1), lerp, ...)
    expr = f"{kf[-1][1]:.1f}"
    for i in range(len(kf) - 2, -1, -1):
        t0, x0 = kf[i]
        t1, x1 = kf[i + 1]
        dt = max(0.05, t1 - t0)
        if abs(x1 - x0) < 1.0:
            seg = f"{x0:.1f}"
        else:
            slope = (x1 - x0) / dt
            seg = f"({x0:.1f}+({slope:.2f})*(t-{t0:.2f}))"
        expr = f"if(lt(t,{t1:.2f}),{seg},{expr})"
    return f"max(0,min({max_x},{expr}))"




def _find_yunet() -> Path:
    here = Path(__file__).resolve().parent
    for cand in (here / "yunet.onnx", here.parent / "engine" / "yunet.onnx", Path(r"C:\kerja\urus-klip\engine\yunet.onnx")):
        if cand.is_file():
            return cand
    return here / "yunet.onnx"


YUNET_PATH = _find_yunet()


def _detect_faces(frame, detector, haar) -> list:
    """Return list of (cx, cy, w, h, score) in original pixels."""
    h, w = frame.shape[:2]
    out = []
    if detector is not None:
        try:
            detector.setInputSize((w, h))
            _, faces = detector.detect(frame)
            if faces is not None:
                for f in faces:
                    out.append((float(f[0] + f[2] / 2.0), float(f[1] + f[3] / 2.0), float(f[2]), float(f[3]), float(f[-1])))
            return out
        except Exception:
            pass
    if haar is not None:
        scale = min(1.0, 480.0 / max(1, w))
        small = cv2.resize(frame, (int(w * scale), int(h * scale))) if scale < 1.0 else frame
        ge = cv2.equalizeHist(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY))
        for (fx, fy, fw, fh) in haar.detectMultiScale(ge, scaleFactor=1.12, minNeighbors=6, minSize=(26, 26)):
            out.append(((fx + fw / 2.0) / scale, (fy + fh / 2.0) / scale, fw / scale, fh / scale, 0.8))
    return out


def _filter_faces(faces: list, in_w: int, in_h: int) -> list:
    """Buang false positive: logo/watermark kecil di pojok, kotak terlalu kecil/gepeng."""
    keep = []
    for (cx, cy, fw, fh, sc) in faces:
        if fw < in_w * 0.024 or fh < in_h * 0.04:
            continue
        ar = fw / max(1.0, fh)
        if ar < 0.45 or ar > 2.0:
            continue
        keep.append((cx, cy, fw, fh, sc))
    if not keep:
        return []
    biggest = max(f[2] for f in keep)
    res = []
    for f in keep:
        cx, cy, fw, fh, sc = f
        near_corner = (cx < in_w * 0.12 or cx > in_w * 0.88) and cy < in_h * 0.2
        if (near_corner and fw < biggest * 0.8) or fw < biggest * 0.4:
            continue
        res.append(f)
    # gabungkan deteksi ganda pada wajah yang sama
    res.sort(key=lambda f: f[2], reverse=True)
    uniq = []
    for f in res:
        if any(abs(f[0] - u[0]) < max(f[2], u[2]) * 0.5 for u in uniq):
            continue
        uniq.append(f)
    return uniq


def plan_shots(
    video_path: Path,
    start_sec: float,
    end_sec: float,
    in_w: int,
    in_h: int,
    allow_split: bool = True,
    sample_interval: float = 0.2,
) -> tuple[list, dict]:
    """
    Deteksi pergantian adegan + analisis wajah per shot.
    Return (shots, stats); tiap shot: {t0, t1, layout: 'single'|'split_2', cx | left_cx/right_cx} (waktu relatif klip).
    """
    dur = max(0.1, end_sec - start_sec)
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return [{"t0": 0.0, "t1": dur, "layout": "single", "cx": in_w / 2.0, "faces": 0}], {"mode": "fallback_center"}
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    detector = None
    haar = None
    if YUNET_PATH.is_file():
        try:
            detector = cv2.FaceDetectorYN.create(str(YUNET_PATH), "", (in_w, in_h), 0.6, 0.3, 500)
        except Exception:
            detector = None
    if detector is None:
        haar = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")

    cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(start_sec * fps)))
    prev = None
    cuts = []
    samples = []  # (t_rel, [faces])
    next_sample = 0.0
    i = 0
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        t = i / fps
        i += 1
        if t > dur + 0.001:
            break
        small = cv2.resize(frame, (320, max(2, int(320 * in_h / max(1, in_w)))))
        hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
        hist = cv2.calcHist([hsv], [0, 1], None, [32, 32], [0, 180, 0, 256])
        cv2.normalize(hist, hist)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        if prev is not None:
            hd = 1.0 - float(cv2.compareHist(prev[0], hist, cv2.HISTCMP_CORREL))
            mad = float(np.mean(cv2.absdiff(prev[1], gray)))
            if mad > 30.0 or (hd > 0.5 and mad > 15.0):
                cuts.append(t)
        prev = (hist, gray)
        if t + 1e-6 >= next_sample:
            faces = _filter_faces(_detect_faces(frame, detector, haar), in_w, in_h)
            samples.append((t, faces))
            next_sample += sample_interval
    cap.release()

    # Batas shot
    bounds = [0.0]
    for c in cuts:
        if c - bounds[-1] >= 0.12 and dur - c >= 0.12:
            bounds.append(c)
    bounds.append(dur)
    shots_raw = [(bounds[k], bounds[k + 1]) for k in range(len(bounds) - 1)]
    # Gabungkan shot super pendek < 0.4s ke tetangga
    merged = []
    for (a, b) in shots_raw:
        if merged and (b - a) < 0.4:
            merged[-1] = (merged[-1][0], b)
        else:
            merged.append((a, b))
    if len(merged) > 1 and (merged[0][1] - merged[0][0]) < 0.4:
        merged[1] = (merged[0][0], merged[1][1])
        merged.pop(0)

    shots = []
    faces_frames = 0
    split_count = 0
    for (a, b) in merged:
        ss = [s for s in samples if a - 1e-6 <= s[0] < b - 1e-6]
        if not ss:
            ss = [s for s in samples if a - sample_interval <= s[0] <= b + sample_interval]
        n = max(1, len(ss))
        with_faces = [s for s in ss if s[1]]
        faces_frames += len(with_faces)
        layout = "single"
        info = {}
        if allow_split and with_faces:
            # Cari pasangan wajah kiri-kanan pada frame yang sama
            pair_frames = 0
            lefts, rights = [], []
            for (_, faces) in ss:
                if len(faces) < 2:
                    continue
                fs = sorted(faces, key=lambda f: f[0])
                # pasangan terjauh
                best = None
                for x in range(len(fs)):
                    for y in range(x + 1, len(fs)):
                        d = fs[y][0] - fs[x][0]
                        if d >= in_w * 0.22 and (best is None or d > best[0]):
                            best = (d, fs[x], fs[y])
                if best:
                    # ukuran kedua wajah harus sebanding (hindari false positive kecil)
                    f_l, f_r = best[1], best[2]
                    if min(f_l[2], f_r[2]) >= 0.5 * max(f_l[2], f_r[2]):
                        pair_frames += 1
                        lefts.append(f_l[0])
                        rights.append(f_r[0])
            if pair_frames >= max(1, int(math.ceil(0.30 * n))) and lefts:
                layout = "split_2"
                info = {"left_cx": float(np.median(lefts)), "right_cx": float(np.median(rights))}
                split_count += 1
        if layout == "single":
            # Klaster posisi wajah; pilih klaster dominan (jumlah kemunculan x ukuran)
            obs = []
            for (_, faces) in with_faces:
                for f in faces:
                    obs.append(f)
            if not obs:
                info = {"cx": in_w / 2.0, "faces": 0}
            else:
                clusters = []  # [list of faces]
                for f in sorted(obs, key=lambda f: f[0]):
                    placed = False
                    for cl in clusters:
                        if abs(f[0] - float(np.median([g[0] for g in cl]))) < in_w * 0.12:
                            cl.append(f)
                            placed = True
                            break
                    if not placed:
                        clusters.append([f])
                best = max(clusters, key=lambda cl: len(cl) * float(np.median([g[2] for g in cl])))
                info = {"cx": float(np.median([g[0] for g in best])), "faces": len(best)}
        shot = {"t0": round(a, 3), "t1": round(b, 3), "layout": layout, **info}
        shots.append(shot)

    # Satukan shot berurutan dengan layout & posisi sama (hindari potongan tak perlu)
    compact = []
    for sh in shots:
        if compact:
            p = compact[-1]
            same = p["layout"] == sh["layout"]
            if same and sh["layout"] == "single" and abs(p["cx"] - sh["cx"]) < in_w * 0.04:
                p["t1"] = sh["t1"]
                continue
            if same and sh["layout"] == "split_2" and abs(p["left_cx"] - sh["left_cx"]) < in_w * 0.05 and abs(p["right_cx"] - sh["right_cx"]) < in_w * 0.05:
                p["t1"] = sh["t1"]
                continue
        compact.append(dict(sh))

    stats = {
        "mode": "shot_hardcut_split" if split_count else "shot_hardcut",
        "sceneCuts": len(cuts),
        "shots": len(compact),
        "splitShots": sum(1 for s in compact if s["layout"] == "split_2"),
        "sampledFrames": len(samples),
        "facesDetectedFrames": faces_frames,
        "detector": "yunet" if detector is not None else "haar",
        "plan": [
            {k: (round(v, 1) if isinstance(v, float) else v) for k, v in s.items()} for s in compact
        ],
    }
    return compact, stats


def _clamp_crop_x(cx: float, crop_w: int, in_w: int) -> int:
    max_x = max(0, in_w - crop_w)
    return int(round(max(0.0, min(float(max_x), cx - crop_w / 2.0))))


def build_shot_filter_complex(
    shots: list,
    in_w: int,
    in_h: int,
    out_w: int,
    out_h: int,
    crop_w: int,
    dur_sec: float,
    ass_path: Path | None,
) -> str:
    """filter_complex per shot: trim + crop (single) / split+crop+vstack (2 orang) -> concat -> ass."""
    parts = []
    labels = []
    half_h = out_h // 2
    half_h -= half_h % 2
    # crop untuk panel split: rasio out_w : half_h
    sp_h = in_h
    sp_w = int(round(in_h * out_w / float(half_h)))
    sp_w -= sp_w % 2
    if sp_w > in_w:
        sp_w = in_w - (in_w % 2)
        sp_h = int(round(in_w * half_h / float(out_w)))
        sp_h -= sp_h % 2
    n = len(shots)
    for i, sh in enumerate(shots):
        t0 = max(0.0, float(sh["t0"]))
        t1 = min(dur_sec, float(sh["t1"]))
        if i == n - 1:
            t1 = dur_sec + 0.5
        trim = f"trim=start={t0:.3f}:end={t1:.3f},setpts=PTS-STARTPTS"
        if sh["layout"] == "split_2":
            lx = _clamp_crop_x(sh["left_cx"], sp_w, in_w)
            rx = _clamp_crop_x(sh["right_cx"], sp_w, in_w)
            sy = max(0, (in_h - sp_h) // 2)
            parts.append(f"[0:v]{trim},split=2[sa{i}][sb{i}]")
            parts.append(f"[sa{i}]crop={sp_w}:{sp_h}:{lx}:{sy},scale={out_w}:{half_h}:flags=lanczos,setsar=1[tp{i}]")
            parts.append(f"[sb{i}]crop={sp_w}:{sp_h}:{rx}:{sy},scale={out_w}:{out_h - half_h}:flags=lanczos,setsar=1[bt{i}]")
            parts.append(f"[tp{i}][bt{i}]vstack=inputs=2,drawbox=x=0:y={half_h - 1}:w={out_w}:h=3:color=0x111111:t=fill[v{i}]")
        else:
            x = _clamp_crop_x(sh.get("cx", in_w / 2.0), crop_w, in_w)
            parts.append(f"[0:v]{trim},crop={crop_w}:{in_h}:{x}:0,scale={out_w}:{out_h}:flags=lanczos,setsar=1[v{i}]")
        labels.append(f"[v{i}]")
    if n > 1:
        parts.append(f"{''.join(labels)}concat=n={n}:v=1:a=0[vcat]")
        last = "[vcat]"
    else:
        last = labels[0]
    if ass_path is not None:
        parts.append(f"{last}ass='{ffmpeg_escape_path(ass_path)}'[vout]")
    else:
        parts.append(f"{last}null[vout]")
    return ";".join(parts)



def sec_to_ass_time(sec: float) -> str:
    sec = max(0.0, float(sec))
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = int(sec % 60)
    cs = int(round((sec - math.floor(sec)) * 100))
    if cs >= 100:
        cs = 99
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def escape_ass_text(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace("{", "(")
        .replace("}", ")")
        .replace("\r\n", "\\N")
        .replace("\n", "\\N")
    )


def wrap_text_lines(text: str, max_chars: int = 26, max_lines: int = 3) -> str:
    words = text.strip().split()
    lines = []
    cur = []
    for w in words:
        if cur and len(" ".join(cur + [w])) > max_chars:
            lines.append(" ".join(cur))
            cur = [w]
        else:
            cur.append(w)
    if cur:
        lines.append(" ".join(cur))
    return "\\N".join(lines[:max_lines])



def hex_to_ass_bgr(hex_color: str, default: str = "FFFFFF") -> str:
    h = re.sub(r"[^0-9a-fA-F]", "", str(hex_color or ""))
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) != 6:
        h = default
    r, g, b = h[0:2], h[2:4], h[4:6]
    return (b + g + r).upper()


ACTIVE_WORD_COLORS = {
    "kasual": "0000D6FF",   # kuning terang #FFD600
    "hijau": "0055FF22",    # hijau neon #22FF55
    "viral_hijau": "0055FF22",
    "tegas": "0000D6FF",
    "minimal": "0000D6FF",
}


def generate_ass_file(
    ass_path: Path,
    out_w: int,
    out_h: int,
    duration_sec: float,
    title: str,
    show_title: bool,
    subtitle_enabled: bool,
    subtitle_style: str,
    subtitle_size: str,
    subtitle_position: str,
    subtitles: list,
    transcript_segs: list | None = None,
    clip_start: float = 0.0,
    clip_end: float | None = None,
    title_bg_color: str = "#FFF6E0",
    title_text_color: str = "#111111",
):
    base_scale = out_h / 1280.0
    size_mult = {"sm": 0.82, "md": 1.0, "lg": 1.22}.get(subtitle_size or "md", 1.0)
    sub_font = max(26, int(round(62 * base_scale * size_mult)))
    title_font = max(26, int(round(46 * base_scale)))
    margin_h = max(32, int(round(out_w * 0.06)))
    # posisi subtitle ~30% dari bawah (gaya Reels), atau tengah
    if subtitle_position == "middle":
        margin_v_sub = int(round(out_h * 0.46))
        align_sub = 5
    else:
        margin_v_sub = int(round(out_h * 0.27))
        align_sub = 2
    margin_v_title = int(round(out_h * 0.075))
    outline = max(3, int(round(5 * base_scale)))
    shadow = max(1, int(round(2 * base_scale)))

    font_name = "Arial Black"
    sub_style = (
        f"Style: Sub,{font_name},{sub_font},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,"
        f"0,0,0,0,100,100,0,0,1,{outline},{shadow},{align_sub},{margin_h},{margin_h},{margin_v_sub},1"
    )
    bg_bgr = hex_to_ass_bgr(title_bg_color, "E0F6FF")
    tx_bgr = hex_to_ass_bgr(title_text_color, "111111")
    pad = max(8, int(round(14 * base_scale)))
    title_style = (
        f"Style: TitleHook,Arial,{title_font},&H00{tx_bgr},&H00{tx_bgr},&H00{bg_bgr},&H00{bg_bgr},"
        f"-1,0,0,0,100,100,0,0,3,{pad},0,8,{margin_h},{margin_h},{margin_v_title},1"
    )

    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {out_w}",
        f"PlayResY: {out_h}",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        sub_style,
        title_style,
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]

    if show_title and title and title.strip():
        max_c = 24 if out_w < out_h else 40
        wrapped_title = wrap_text_lines(escape_ass_text(title.strip()), max_chars=max_c, max_lines=3)
        lines.append(
            f"Dialogue: 2,0:00:00.00,{sec_to_ass_time(duration_sec)},TitleHook,,0,0,0,,{wrapped_title}"
        )

    if subtitle_enabled and subtitles:
        active = ACTIVE_WORD_COLORS.get(subtitle_style or "kasual", "0000D6FF")
        if clip_end is None:
            clip_end = clip_start + duration_sec
        words = resolve_subtitle_words(subtitles, transcript_segs or [], clip_start, clip_end)
        groups = group_words_for_display(words)
        events = []
        for gi, g in enumerate(groups):
            g_start = max(0.0, g[0]["start"])
            g_end = max(g_start + 0.2, g[-1]["end"])
            if gi + 1 < len(groups):
                nxt = groups[gi + 1][0]["start"]
                if nxt > g_end and nxt - g_end < 0.6:
                    g_end = nxt  # tahan sampai grup berikutnya agar tidak kedip
                g_end = min(g_end, nxt) if nxt > g_start else g_end
            g_end = min(g_end, duration_sec)
            # batas kata aktif
            bounds = []
            for wi, w in enumerate(g):
                ws = g_start if wi == 0 else max(g_start, w["start"])
                bounds.append(ws)
            bounds.append(g_end)
            for wi, w in enumerate(g):
                ws = bounds[wi]
                we = bounds[wi + 1]
                if we - ws < 0.03:
                    continue
                pieces = []
                for k, x in enumerate(g):
                    token = escape_ass_text(x["word"].strip()).upper()
                    if k == wi:
                        pieces.append(f"{{\\c&H{active}&}}{token}{{\\c&H00FFFFFF&}}")
                    else:
                        pieces.append(token)
                events.append((ws, we, " ".join(pieces)))
        # pastikan tidak overlap
        events.sort(key=lambda e: e[0])
        for i in range(len(events) - 1):
            if events[i][1] > events[i + 1][0]:
                events[i] = (events[i][0], events[i + 1][0], events[i][2])
        for (ws, we, txt) in events:
            if we - ws < 0.03:
                continue
            lines.append(f"Dialogue: 1,{sec_to_ass_time(ws)},{sec_to_ass_time(we)},Sub,,0,0,0,,{txt}")

    ass_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def ffmpeg_escape_path(p: Path) -> str:
    s = str(p.resolve()).replace("\\", "/")
    s = s.replace(":", "\\:")
    s = s.replace("'", "\\'")
    return s


def cmd_analyze(cfg: dict) -> dict:
    job_dir = Path(cfg["jobDir"])
    job_dir.mkdir(parents=True, exist_ok=True)
    (job_dir / "clips").mkdir(exist_ok=True)

    source_type = cfg.get("sourceType", "youtube")
    quality = cfg.get("downloadQuality", "720p")
    meta = {}

    emit_progress(1, "Memulai analisis video...")
    if source_type == "youtube":
        source_path, meta = download_youtube(cfg["url"], job_dir, quality=quality)
    elif source_type == "gdrive":
        emit_progress(5, "Mengunduh video dari Google Drive...")
        source_path, meta = download_gdrive(cfg["url"], job_dir)
        emit_progress(45, "Unduhan Google Drive selesai.")
    elif source_type == "upload":
        src = Path(cfg["filePath"])
        if not src.is_file():
            raise RuntimeError(f"File upload tidak ditemukan: {src}")
        source_path = job_dir / ("source" + (src.suffix or ".mp4"))
        if src.resolve() != source_path.resolve():
            shutil.copy2(str(src), str(source_path))
        meta = {"title": cfg.get("originalName") or src.stem}
    else:
        raise RuntimeError(f"sourceType tidak dikenal: {source_type}")

    vinfo = ffprobe_info(str(source_path))
    language = cfg.get("language", "auto")
    transcript = None
    if source_type == "youtube":
        try:
            transcript = fetch_youtube_subtitles(
                cfg["url"], job_dir, get_yt_cookie_args(job_dir), language=language
            )
        except Exception as e:
            log(f"Subtitle YouTube gagal ({e}); pakai Whisper.")
            transcript = None
        if transcript:
            emit_progress(
                85,
                f"Subtitle YouTube terbaca instan ({len(transcript['segments'])} segmen), mencari poin penting...",
            )
    if not transcript:
        transcript = transcribe_video(
            source_path,
            language=language,
            model_name=cfg.get("whisperModel", "base"),
            total_duration=vinfo["duration"],
        )

    emit_progress(92, "Menganalisis poin penting & rekomendasi klip...")
    highlights = detect_highlights(
        transcript["segments"],
        video_duration=vinfo["duration"],
        focus_topics=cfg.get("focusTopics", ""),
        target_duration=int(cfg.get("targetDuration", 60)),
        max_highlights=int(cfg.get("maxHighlights", 6)),
    )

    (job_dir / "transcript.json").write_text(
        json.dumps(transcript, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    result = {
        "ok": True,
        "sourcePath": str(source_path),
        "sourceType": source_type,
        "meta": {
            **meta,
            "duration": vinfo["duration"],
            "width": vinfo["width"],
            "height": vinfo["height"],
            "fps": vinfo["fps"],
            "hasAudio": vinfo["hasAudio"],
            "sizeBytes": vinfo["sizeBytes"],
            "language": transcript["language"],
            "transcriptSource": transcript.get("source", "whisper"),
        },
        "focusTopics": cfg.get("focusTopics", ""),
        "targetDuration": int(cfg.get("targetDuration", 60)),
        "transcriptCount": len(transcript["segments"]),
        "transcript": transcript["segments"],
        "highlights": highlights,
    }
    (job_dir / "analysis.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    emit_progress(100, "Analisis selesai")
    return result


def run_ffmpeg_with_progress(cmd: list, duration: float, on_frac, timeout: int = 900):
    """Jalankan ffmpeg dengan -progress pipe:1 dan laporkan fraksi 0..1. Return (returncode, stderr_text)."""
    import threading

    full = [cmd[0], "-progress", "pipe:1", "-nostats", *cmd[1:]]
    proc = subprocess.Popen(full, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    err_chunks = []

    def drain():
        try:
            for line in proc.stderr:
                err_chunks.append(line)
        except Exception:
            pass

    t = threading.Thread(target=drain, daemon=True)
    t.start()
    timer = threading.Timer(timeout, proc.kill)
    timer.daemon = True
    timer.start()
    try:
        for line in proc.stdout:
            line = line.strip()
            us = None
            if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                try:
                    us = float(line.split("=", 1)[1])
                except Exception:
                    us = None
            if us is not None and duration > 0:
                try:
                    on_frac(max(0.0, min(1.0, (us / 1_000_000.0) / duration)))
                except Exception:
                    pass
    finally:
        timer.cancel()
        rc = proc.wait()
        t.join(timeout=5)
    return rc, "".join(err_chunks)


def cmd_render(cfg: dict) -> dict:
    job_dir = Path(cfg["jobDir"])
    clips_dir = job_dir / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)

    source_path = Path(cfg["sourcePath"])
    if not source_path.is_file():
        raise RuntimeError(f"File video sumber tidak ditemukan: {source_path}")

    vinfo = ffprobe_info(str(source_path))
    in_w, in_h = vinfo["width"], vinfo["height"]

    transcript_segs = []
    t_path = job_dir / "transcript.json"
    if t_path.is_file():
        try:
            transcript_segs = json.loads(t_path.read_text(encoding="utf-8")).get("segments", [])
        except Exception:
            transcript_segs = []

    rendered = []
    clips_cfg = cfg.get("clips", []) or []
    total_clips = max(1, len(clips_cfg))
    emit_progress(2, f"Menyiapkan render {len(clips_cfg)} klip...")
    for idx, clip in enumerate(clips_cfg, start=1):
        clip_base = (idx - 1) / total_clips * 100.0
        clip_span = 100.0 / total_clips

        def clip_pct(local: float) -> float:
            return clip_base + max(0.0, min(1.0, local)) * clip_span

        clip_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(clip.get("id") or f"clip-{idx}")) or f"clip-{idx}"
        start_sec = max(0.0, float(clip.get("startSec", 0.0)))
        end_sec = min(vinfo["duration"], float(clip.get("endSec", min(vinfo["duration"], start_sec + 60.0))))
        if end_sec <= start_sec + 1.0:
            end_sec = min(vinfo["duration"], start_sec + 15.0)
        dur_sec = round(end_sec - start_sec, 2)

        ratio = clip.get("ratio", "9:16")
        quality = clip.get("quality", "720p")
        if ratio not in RATIO_DIMS:
            ratio = "9:16"
        if quality not in RATIO_DIMS[ratio]:
            quality = "720p"
        out_w, out_h = RATIO_DIMS[ratio][quality]
        # Ensure even dimensions for libx264
        out_w -= out_w % 2
        out_h -= out_h % 2

        face_focus = clip.get("faceFocus", "auto")
        title = clip.get("title", "")
        if "showTitleOverlay" in clip and clip.get("showTitleOverlay") is not None:
            show_title = bool(clip.get("showTitleOverlay"))
        else:
            show_title = bool(clip.get("showTitle", True))
        title_bg_color = str(clip.get("titleBgColor") or "#FFF6E0")
        title_text_color = str(clip.get("titleTextColor") or "#111111")
        subtitle_enabled = bool(clip.get("subtitleEnabled", True))
        subtitle_style = clip.get("subtitleStyle", "kasual")
        subtitle_size = clip.get("subtitleSize", "md")
        subtitle_position = clip.get("subtitlePosition", "bottom")

        subtitles = clip.get("customSubtitles")
        if subtitles is None:
            subtitles = build_clip_subtitles(transcript_segs, start_sec, end_sec)
        # Judul lama yang cuma potongan <=3 kata (mis. "150 kah?") diganti judul otomatis yang bermakna
        if _title_is_fragment(title):
            src_text = " ".join(sg.get("text", "") for sg in transcript_segs if (sg.get("start", 0) + sg.get("end", 0)) / 2.0 >= start_sec and (sg.get("start", 0) + sg.get("end", 0)) / 2.0 <= end_sec)
            if not src_text.strip() and isinstance(subtitles, list):
                src_text = " ".join((x.get("text") or "") for x in subtitles)
            if src_text.strip():
                new_title = make_hook_title(src_text)
                log(f"[{clip_id}] Judul '{title}' terlalu pendek, diganti judul otomatis: '{new_title}'")
                title = new_title

        ass_path = clips_dir / f"{clip_id}.ass"
        need_ass = (show_title and bool(title.strip())) or (subtitle_enabled and len(subtitles) > 0)
        if need_ass:
            generate_ass_file(
                ass_path=ass_path,
                out_w=out_w,
                out_h=out_h,
                duration_sec=dur_sec,
                title=title,
                show_title=show_title,
                subtitle_enabled=subtitle_enabled,
                subtitle_style=subtitle_style,
                subtitle_size=subtitle_size,
                subtitle_position=subtitle_position,
                subtitles=subtitles,
                transcript_segs=transcript_segs,
                clip_start=start_sec,
                clip_end=end_sec,
                title_bg_color=title_bg_color,
                title_text_color=title_text_color,
            )

        target_ar = out_w / float(out_h)
        in_ar = in_w / float(max(1, in_h))

        tracking_stats = {"mode": face_focus}
        if face_focus == "blur_bg":
            # Blurred zoomed background + crisp centered foreground
            ass_part = f",ass='{ffmpeg_escape_path(ass_path)}'" if need_ass else ""
            vf = (
                f"[0:v]split=2[bg][fg];"
                f"[bg]scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},boxblur=24:4[bgb];"
                f"[fg]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[fgb];"
                f"[bgb][fgb]overlay=(W-w)/2:(H-h)/2,setsar=1{ass_part}[vout]"
            )
            use_filter_complex = True
        else:
            use_filter_complex = False
            if in_ar > target_ar + 0.02:
                # Horizontal crop needed (e.g. 16:9 -> 9:16, 1:1, 4:5)
                crop_h = in_h
                crop_w = int(round(in_h * target_ar))
                crop_w -= crop_w % 2
                crop_w = max(2, min(in_w, crop_w))
                max_x = max(0, in_w - crop_w)
                if face_focus == "auto":
                    log(f"[{clip_id}] Deteksi pergantian adegan + wajah per shot ({start_sec:.1f}s - {end_sec:.1f}s)...")
                    emit_progress(clip_pct(0.10), f"Klip {idx}/{total_clips}: mendeteksi adegan & wajah (hard cut)...")
                    shots, tracking_stats = plan_shots(
                        source_path, start_sec, end_sec, in_w, in_h,
                        allow_split=ratio in ("9:16", "4:5"),
                    )
                    log(f"[{clip_id}] Shot plan: {tracking_stats.get('plan')}")
                    vf = build_shot_filter_complex(
                        shots, in_w, in_h, out_w, out_h, crop_w, dur_sec, ass_path if need_ass else None
                    )
                    use_filter_complex = True
                    crop_filter = None
                else:
                    x_expr = str(max_x // 2)
                    crop_filter = f"crop={crop_w}:{crop_h}:x='{x_expr}':y=0"
            elif in_ar < target_ar - 0.02:
                # Vertical crop needed (e.g. 9:16 -> 16:9)
                crop_w = in_w
                crop_h = int(round(in_w / target_ar))
                crop_h -= crop_h % 2
                crop_h = max(2, min(in_h, crop_h))
                y_val = max(0, (in_h - crop_h) // 2)
                crop_filter = f"crop={crop_w}:{crop_h}:x=0:y={y_val}"
            else:
                crop_filter = None

            if not use_filter_complex:
                vf_parts = []
                if crop_filter:
                    vf_parts.append(crop_filter)
                vf_parts.append(f"scale={out_w}:{out_h}:flags=lanczos,setsar=1")
                if need_ass:
                    vf_parts.append(f"ass='{ffmpeg_escape_path(ass_path)}'")
                vf = ",".join(vf_parts)

        stamp = int(time.time())
        file_name = f"{clip_id}_{ratio.replace(':', 'x')}_{quality}_{stamp}.mp4"
        out_path = clips_dir / file_name

        cmd = [
            "ffmpeg", "-y",
            "-ss", f"{start_sec:.2f}",
            "-t", f"{dur_sec:.2f}",
            "-i", str(source_path),
        ]
        if use_filter_complex:
            cmd += ["-filter_complex", vf, "-map", "[vout]"]
            if vinfo["hasAudio"]:
                cmd += ["-map", "0:a?"]
        else:
            cmd += ["-vf", vf]

        cmd += [
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", "22",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            "-b:a", "128k",
            "-movflags", "+faststart",
            str(out_path),
        ]

        log(f"[{clip_id}] Merender {out_w}x{out_h} ({ratio} {quality}, focus={face_focus})...")
        emit_progress(clip_pct(0.40), f"Klip {idx}/{total_clips}: merender {out_w}x{out_h} (0%)...")
        enc_state = {"last": 0.0}

        def on_enc(frac: float, _i=idx, _b=clip_pct):
            now = time.time()
            if now - enc_state["last"] < 0.5 and frac < 0.999:
                return
            enc_state["last"] = now
            emit_progress(_b(0.40 + frac * 0.55), f"Klip {_i}/{total_clips}: merender video ({frac * 100:.0f}%)...")

        rc, err_text = run_ffmpeg_with_progress(cmd, dur_sec, on_enc, timeout=900)
        if rc != 0 or not out_path.is_file():
            err_tail = (err_text or "")[-600:]
            raise RuntimeError(f"FFmpeg gagal merender {clip_id}: {err_tail}")

        out_info = ffprobe_info(str(out_path))
        rendered.append({
            "id": clip_id,
            "fileName": file_name,
            "filePath": str(out_path),
            "title": title,
            "startSec": start_sec,
            "endSec": end_sec,
            "durationSec": out_info["duration"],
            "width": out_info["width"],
            "height": out_info["height"],
            "sizeBytes": out_info["sizeBytes"],
            "ratio": ratio,
            "quality": quality,
            "faceFocus": face_focus,
            "subtitleStyle": subtitle_style if subtitle_enabled else "off",
            "tracking": tracking_stats,
        })
        emit_progress(clip_pct(1.0) if idx < total_clips else 99, f"Klip {idx}/{total_clips} selesai dirender.")

    if cfg.get("deleteSourceAfter", False):
        try:
            source_path.unlink(missing_ok=True)
            log("File video sumber mentah otomatis dihapus untuk menghemat disk.")
        except Exception:
            pass

    emit_progress(100, f"Selesai merender {len(rendered)} klip")
    return {"ok": True, "clips": rendered}


def main():
    parser = argparse.ArgumentParser(description="Urus Klip AI Video Clipper Engine")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_an = sub.add_parser("analyze")
    p_an.add_argument("--config", required=True)

    p_rn = sub.add_parser("render")
    p_rn.add_argument("--config", required=True)

    args = parser.parse_args()
    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    try:
        if args.cmd == "analyze":
            res = cmd_analyze(cfg)
        elif args.cmd == "render":
            res = cmd_render(cfg)
        else:
            raise RuntimeError(f"Perintah tidak dikenal: {args.cmd}")
        print(json.dumps(res, ensure_ascii=True))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=True))
        sys.exit(1)


if __name__ == "__main__":
    main()
