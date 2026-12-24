#!/usr/bin/env python3
"""
Urus Klip â€” Engine AI Video Clipper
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
            }
        except Exception:
            pass

    # Download video with concurrent fragments
    dl_cmd = [
        ytdlp,
        "--js-runtimes", "node", "--remote-components", "ejs:github", "--sleep-requests", "1", "--no-playlist",
        "--concurrent-fragments", "8",
        "--merge-output-format", "mp4",
        "-f", fmt,
        "-o", out_tpl,
        *cookie_args,
        url,
    ]
    log(f"Mengunduh YouTube ({quality})...")
    dl_proc = run_cmd(dl_cmd, timeout=900)
    if dl_proc.returncode != 0:
        # Fallback with android,web player_client
        log("Percobaan pertama gagal, mencoba fallback player_client=android,web...")
        dl_cmd_fb = [
            ytdlp,
            "--js-runtimes", "node", "--remote-components", "ejs:github", "--sleep-requests", "1", "--no-playlist",
            "--concurrent-fragments", "8",
            "--extractor-args", "youtube:player_client=android,web",
            "--merge-output-format", "mp4",
            "-f", fmt,
            "-o", out_tpl,
            *cookie_args,
            url,
        ]
        dl_proc = run_cmd(dl_cmd_fb, timeout=900)
        if dl_proc.returncode != 0:
            err_tail = (dl_proc.stderr or dl_proc.stdout or "")[-500:]
            if "not a bot" in err_tail.lower() or "sign in to confirm" in err_tail.lower(): raise RuntimeError("Cookies YouTube sudah kedaluwarsa/di-rotasi YouTube. Buka panel Cookies YouTube, tempel cookies baru dari Tab Samaran (Incognito) lalu tutup tab-nya.")
            raise RuntimeError(f"Gagal mengunduh video YouTube: {err_tail}")

    mp4_path = job_dir / "source.mp4"
    if not mp4_path.is_file():
        # Look for any source.* video file
        candidates = [p for p in job_dir.glob("source.*") if p.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov"}]
        if not candidates:
            raise RuntimeError("File video YouTube hasil unduhan tidak ditemukan.")
        mp4_path = candidates[0]

    return mp4_path, meta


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


def transcribe_video(video_path: Path, language: str = "auto", model_name: str = "base") -> dict:
    log("Mengekstrak audio 16kHz mono...")
    audio_np = extract_audio_16k(video_path)
    log(f"Memuat model faster-whisper ({model_name}, int8)...")
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    lang_arg = None if (not language or language == "auto") else language
    log("Menjalankan transkripsi audio...")
    segments_gen, info = model.transcribe(
        audio_np,
        language=lang_arg,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 400},
    )
    segments = []
    for idx, seg in enumerate(segments_gen):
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
    return {
        "language": getattr(info, "language", lang_arg or "id"),
        "languageProbability": round(float(getattr(info, "language_probability", 0.0)), 3),
        "segments": segments,
    }


def make_hook_title(text: str) -> str:
    clean = re.sub(r"\s+", " ", text).strip()
    # Pick first sentence or clause with strong words
    sentences = re.split(r"(?<=[.!?])\s+", clean)
    best = sentences[0] if sentences else clean
    for s in sentences[:4]:
        low = s.lower()
        if "?" in s or any(w in low for w in HOOK_WORDS):
            best = s
            break
    best = best.strip(" ,.-;:")
    if len(best) > 58:
        words = best.split()
        out = []
        for w in words:
            if len(" ".join(out + [w])) > 55:
                break
            out.append(w)
        best = " ".join(out).rstrip(" ,.-;:") + "..."
    return best or "Poin Penting"


def build_clip_subtitles(segments: list, start_sec: float, end_sec: float, max_words: int = 5) -> list:
    """Slice word-level (or segment-level) timestamps into punchy subtitle lines relative to clip start."""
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
            # Fallback split segment evenly
            s_start = max(0.0, seg["start"] - start_sec)
            s_end = min(end_sec - start_sec, seg["end"] - start_sec)
            parts = seg["text"].split()
            if parts and s_end > s_start:
                step = (s_end - s_start) / len(parts)
                for i, p in enumerate(parts):
                    all_words.append({
                        "start": round(s_start + i * step, 2),
                        "end": round(s_start + (i + 1) * step, 2),
                        "word": p,
                    })

    lines = []
    buf = []
    for w in all_words:
        buf.append(w)
        ends_punct = bool(re.search(r"[.!?]$", w["word"]))
        dur = buf[-1]["end"] - buf[0]["start"]
        if len(buf) >= max_words or ends_punct or dur >= 2.6:
            lines.append({
                "start": buf[0]["start"],
                "end": max(buf[0]["start"] + 0.3, buf[-1]["end"]),
                "text": " ".join(x["word"] for x in buf),
            })
            buf = []
    if buf:
        lines.append({
            "start": buf[0]["start"],
            "end": max(buf[0]["start"] + 0.3, buf[-1]["end"]),
            "text": " ".join(x["word"] for x in buf),
        })
    return lines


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
            "reason": "Tidak ada transkrip terdeteksi â€” klip otomatis dari awal video",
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
            "reason": " â€¢ ".join(dict.fromkeys(c["reasons"]))[:120],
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


def wrap_text_lines(text: str, max_chars: int = 26) -> str:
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
    return "\\N".join(lines[:3])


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
):
    base_scale = out_h / 1280.0
    size_mult = {"sm": 0.82, "md": 1.0, "lg": 1.22}.get(subtitle_size or "md", 1.0)
    sub_font = max(24, int(round(50 * base_scale * size_mult)))
    title_font = max(26, int(round(46 * base_scale)))
    margin_h = max(32, int(round(out_w * 0.06)))
    margin_v_sub = int(round(out_h * (0.14 if subtitle_position != "middle" else 0.44)))
    align_sub = 2 if subtitle_position != "middle" else 5
    margin_v_title = int(round(out_h * 0.09))

    # ASS colors are &HAABBGGRR
    if subtitle_style == "tegas":
        # Crisp white bold uppercase with heavy black outline
        sub_style = (
            f"Style: Sub,Arial,{sub_font},&H00FFFFFF,&H0000D7FF,&H00101010,&H90000000,"
            f"-1,0,0,0,100,100,1,0,1,4.5,2,{align_sub},{margin_h},{margin_h},{margin_v_sub},1"
        )
    elif subtitle_style == "minimal":
        # Clean white text inside semi-transparent dark box (BorderStyle=3)
        sub_style = (
            f"Style: Sub,Arial,{int(sub_font * 0.92)},&H00FFFFFF,&H00FFFFFF,&H90181412,&H90181412,"
            f"-1,0,0,0,100,100,0,0,3,10,0,{align_sub},{margin_h},{margin_h},{margin_v_sub},1"
        )
    else:
        # "kasual": vibrant gold-yellow bold with dark brown-black outline
        sub_style = (
            f"Style: Sub,Arial,{sub_font},&H0026D7FF,&H00FFFFFF,&H00121826,&H90000000,"
            f"-1,0,0,0,100,100,0,0,1,4.5,2.5,{align_sub},{margin_h},{margin_h},{margin_v_sub},1"
        )

    title_style = (
        f"Style: TitleHook,Arial,{title_font},&H00E3ECF5,&H00FFFFFF,&HAA1E273E,&HAA1E273E,"
        f"-1,0,0,0,100,100,0,0,3,12,0,8,{margin_h},{margin_h},{margin_v_title},1"
    )

    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {out_w}",
        f"PlayResY: {out_h}",
        "WrapStyle: 2",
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
        max_c = 22 if out_w < out_h else 38
        wrapped_title = wrap_text_lines(escape_ass_text(title.strip()), max_chars=max_c)
        lines.append(
            f"Dialogue: 2,0:00:00.00,{sec_to_ass_time(duration_sec)},TitleHook,,0,0,0,,{wrapped_title}"
        )

    if subtitle_enabled and subtitles:
        for s in subtitles:
            txt = (s.get("text") or "").strip()
            if not txt:
                continue
            if subtitle_style == "tegas":
                txt = txt.upper()
            st = sec_to_ass_time(float(s.get("start", 0.0)))
            en = sec_to_ass_time(float(s.get("end", 0.5)))
            lines.append(
                f"Dialogue: 1,{st},{en},Sub,,0,0,0,,{escape_ass_text(txt)}"
            )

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

    if source_type == "youtube":
        source_path, meta = download_youtube(cfg["url"], job_dir, quality=quality)
    elif source_type == "gdrive":
        source_path, meta = download_gdrive(cfg["url"], job_dir)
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
    transcript = transcribe_video(
        source_path,
        language=cfg.get("language", "auto"),
        model_name=cfg.get("whisperModel", "base"),
    )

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
    return result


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
    for idx, clip in enumerate(cfg.get("clips", []), start=1):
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
        show_title = bool(clip.get("showTitle", True))
        subtitle_enabled = bool(clip.get("subtitleEnabled", True))
        subtitle_style = clip.get("subtitleStyle", "kasual")
        subtitle_size = clip.get("subtitleSize", "md")
        subtitle_position = clip.get("subtitlePosition", "bottom")

        subtitles = clip.get("customSubtitles")
        if subtitles is None:
            subtitles = build_clip_subtitles(transcript_segs, start_sec, end_sec)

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
                    log(f"[{clip_id}] Mendeteksi wajah & pembicara aktif ({start_sec:.1f}s - {end_sec:.1f}s)...")
                    samples, tracking_stats = track_active_speaker_x(
                        source_path, start_sec, end_sec, in_w, in_h, crop_w
                    )
                    x_expr = build_crop_x_expr(samples, max_x)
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
        proc = run_cmd(cmd, timeout=900)
        if proc.returncode != 0 or not out_path.is_file():
            err_tail = (proc.stderr or "")[-600:]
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

    if cfg.get("deleteSourceAfter", False):
        try:
            source_path.unlink(missing_ok=True)
            log("File video sumber mentah otomatis dihapus untuk menghemat disk.")
        except Exception:
            pass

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
