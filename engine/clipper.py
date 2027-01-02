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

import io
try:
    import cv2
except ImportError:
    cv2 = None
import numpy as np
try:
    from faster_whisper import WhisperModel
except ImportError:
    WhisperModel = None
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONTS_DIR = Path(__file__).resolve().parent / "fonts"
if not FONTS_DIR.is_dir():
    _fallback_fonts = Path(r"C:\kerja\urus-klip\engine\fonts")
    if _fallback_fonts.is_dir():
        FONTS_DIR = _fallback_fonts

ANTON_FONT_CANDIDATES = ["Anton-Regular.ttf", "Oswald-Bold.ttf", "Montserrat-Black.ttf"]
MONTSERRAT_BLACK_CANDIDATES = ["Montserrat-Black.ttf", "Poppins-Black.ttf", "Montserrat-ExtraBold.ttf"]
MONTSERRAT_EXTRABOLD_CANDIDATES = ["Montserrat-ExtraBold.ttf", "Poppins-ExtraBold.ttf", "Montserrat-Black.ttf"]

VALID_TITLE_FORMATS = ("bottom_white_card", "top_quote", "none")
DEFAULT_TITLE_FORMAT = "bottom_white_card"
VALID_TITLE_SIZES = ("small", "medium", "large")
DEFAULT_TITLE_SIZE = "medium"
TITLE_SIZE_SCALE = {
    "small": 0.78,
    "medium": 1.0,
    "large": 1.24,
}
DEFAULT_FRAME_COLOR = "#047857"
DEFAULT_TITLE_BG_COLOR = "#FFFFFF"
DEFAULT_TITLE_TEXT_COLOR = "#111111"
DEFAULT_MUSIC_VOLUME = 18
DEFAULT_ACCENT_COLORS = {
    "bottom_white_card": "#C81E1E",
    "top_quote": "#FFD600",
    "none": "#C81E1E",
}

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
FALLBACK_GEMINI_MODELS = (
    "gemini-3.5-flash-lite",
    "gemini-3.5-flash",
    "gemini-flash-latest",
)
FALLBACK_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_TOTAL_TIMEOUT_SEC = 65.0
DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SEC = 25.0
GEMINI_API_URL_TEMPLATE = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

DEFAULT_MUSIC_NICHES = (
    {"id": "umum", "label": "Umum / Default"},
    {"id": "horor", "label": "Horor / Misteri"},
    {"id": "edukasi", "label": "Edukasi"},
    {"id": "cinta", "label": "Cinta / Romansa"},
    {"id": "bisnis", "label": "Bisnis / Cuan"},
    {"id": "kesehatan", "label": "Kesehatan"},
    {"id": "motivasi", "label": "Motivasi"},
    {"id": "komedi", "label": "Komedi / Santai"},
    {"id": "berita", "label": "Berita / Kasus"},
    {"id": "drama", "label": "Drama / Cerita"},
)

NICHE_KEYWORDS = {
    "horor": (
        "horor", "horror", "hantu", "setan", "pocong", "kuntilanak", "tuyul", "jin", "mistis",
        "misteri", "angker", "seram", "menyeramkan", "kesurupan", "gaib", "ghaib", "arwah",
        "kuburan", "makam", "santet", "pesugihan", "keramat", "penampakan", "teror",
        "supranatural", "dukun", "astral", "indigo", "ghost", "haunted", "creepy", "spooky",
        "paranormal", "ritual", "ilmu hitam", "makhluk halus", "rumah kosong", "merinding",
    ),
    "edukasi": (
        "edukasi", "edukatif", "belajar", "pelajaran", "ilmu", "tutorial", "penjelasan",
        "sejarah", "sains", "fisika", "kimia", "biologi", "matematika", "teknologi", "coding",
        "pemrograman", "kuliah", "sekolah", "kampus", "ujian", "riset", "penelitian",
        "fakta ilmiah", "pengetahuan", "kurikulum", "dosen", "guru", "siswa", "mahasiswa",
        "teori", "cara kerja", "eksperimen", "bahasa inggris", "grammar", "algoritma",
        "pelajari", "pembelajaran", "materi", "pengetahuan umum",
    ),
    "cinta": (
        "cinta", "romansa", "romantis", "pacar", "pacaran", "pasangan", "nikah", "menikah",
        "pernikahan", "jodoh", "gebetan", "pdkt", "selingkuh", "putus", "galau", "mantan",
        "bucin", "rindu", "kangen", "sayang", "jatuh cinta", "patah hati", "hubungan", "ldr",
        "suami", "istri", "rumah tangga", "kasih sayang", "lamaran", "crush", "dating",
        "relationship", "love", "heartbreak", "mencintai", "dicintai",
    ),
    "bisnis": (
        "bisnis", "cuan", "usaha", "jualan", "dagang", "omzet", "omset", "profit", "untung",
        "rugi", "modal", "investasi", "saham", "kripto", "crypto", "properti", "marketing",
        "pemasaran", "produk", "pelanggan", "pembeli", "umkm", "startup", "karyawan", "gaji",
        "karir", "karier", "keuangan", "finansial", "uang", "penghasilan", "income",
        "side hustle", "freelance", "afiliasi", "affiliate", "dropship", "reseller",
        "marketplace", "branding", "strategi bisnis", "penjualan", "closing", "iklan",
        "bisnis online", "riset pasar", "peluang usaha", "margin",
    ),
    "kesehatan": (
        "kesehatan", "sehat", "dokter", "medis", "penyakit", "obat", "vitamin", "protein",
        "gizi", "nutrisi", "tidur", "insomnia", "begadang", "diet", "olahraga", "gym",
        "workout", "kalori", "gula", "diabetes", "kolesterol", "jantung", "darah", "otak",
        "stres", "cemas", "mental", "depresi", "imun", "alergi", "kulit", "skincare",
        "jerawat", "lambung", "maag", "gerd", "kanker", "gejala", "terapi", "sembuh",
        "rumah sakit", "puskesmas", "puasa", "kesehatan mental", "tubuh", "badan", "bisulan",
        "metabolisme", "kurang tidur",
    ),
    "motivasi": (
        "motivasi", "semangat", "sukses", "berhasil", "bangkit", "menyerah", "disiplin",
        "konsisten", "konsistensi", "mindset", "pola pikir", "impian", "mimpi", "cita-cita",
        "tujuan", "target", "kerja keras", "tekun", "sabar", "ikhlas", "bersyukur", "syukur",
        "percaya diri", "self improvement", "pengembangan diri", "produktif", "produktivitas",
        "kebiasaan", "habit", "inspirasi", "inspiratif", "pejuang", "pantang menyerah",
        "masa depan", "potensi", "mengubah hidup", "jangan menyerah",
    ),
    "komedi": (
        "komedi", "lucu", "ngakak", "ketawa", "tertawa", "lawak", "standup", "stand up",
        "komika", "receh", "kocak", "gokil", "parodi", "prank", "humor", "candaan", "bercanda",
        "guyon", "guyonan", "lelucon", "meme", "konyol", "absurd", "ngelawak", "hiburan",
        "santai", "gabut", "jenaka", "roasting", "roastingan", "becanda",
    ),
    "berita": (
        "berita", "kasus", "polisi", "makar", "korupsi", "koruptor", "kriminal", "tersangka",
        "terdakwa", "pengadilan", "hakim", "jaksa", "hukum", "undang-undang", "pemerintah",
        "presiden", "menteri", "dpr", "politik", "pemilu", "pilkada", "demo", "unjuk rasa",
        "skandal", "penangkapan", "ditangkap", "dipecat", "pembunuhan", "pencurian",
        "penipuan", "kecelakaan", "bencana", "gempa", "banjir", "kebakaran", "investigasi",
        "laporan", "fakta terbaru", "breaking", "sidang", "vonis", "aparat", "kpk",
        "kejaksaan", "pembersihan", "pengawasan internal",
    ),
    "drama": (
        "drama", "cerita", "kisah", "curhat", "curhatan", "konflik", "pertengkaran", "ribut",
        "nangis", "menangis", "sedih", "haru", "terharu", "pengkhianatan", "dikhianati",
        "keluarga", "orang tua", "mertua", "ipar", "warisan", "tetangga", "sahabat",
        "perjuangan hidup", "pengalaman pribadi", "kisah nyata", "tragedi", "pilu", "kecewa",
        "penyesalan", "luka batin", "trauma", "rahasia keluarga", "plot twist",
    ),
}


def find_font_path(candidates: list[str]) -> Path:
    for name in candidates:
        p = FONTS_DIR / name
        if p.is_file() and p.stat().st_size > 10_000:
            return p
    for p in sorted(FONTS_DIR.glob("*.ttf")):
        if p.stat().st_size > 10_000:
            return p
    raise FileNotFoundError(f"Font TTF tidak ditemukan di {FONTS_DIR} (kandidat: {candidates})")


def load_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont:
    font_path = find_font_path(candidates)
    return ImageFont.truetype(str(font_path), max(8, int(round(size))))

YTDLP_PATHS = [
    r"C:\kerja\urus-klip\bin\yt-dlp.exe",
    r"C:\kerja\urus-potong\bin\yt-dlp.exe",
    "yt-dlp",
]
_COOKIE_CANDIDATES = [
    os.environ.get("URUS_POTONG_COOKIES", "").strip(),
    os.environ.get("URUS_KLIP_COOKIES", "").strip(),
    str(Path(__file__).resolve().parent.parent.parent / "urus-potong" / "secrets" / "youtube-cookies.txt"),
    str(Path(__file__).resolve().parent.parent / "secrets" / "youtube-cookies.txt"),
    r"C:\kerja\urus-potong\secrets\youtube-cookies.txt",
]
YOUTUBE_COOKIES_PATH = next((p for p in _COOKIE_CANDIDATES if p and os.path.isfile(p)), _COOKIE_CANDIDATES[2])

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


def _kill_proc_tree(proc) -> None:
    """Hentikan proses dan seluruh pohon proses anaknya (aman di Windows & POSIX)."""
    if proc is None or proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
            )
            return
    except Exception:
        pass
    try:
        proc.kill()
    except Exception:
        pass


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
    timer = threading.Timer(timeout, lambda: _kill_proc_tree(proc))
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
        "vcodec": str(vstream.get("codec_name") or "").lower(),
        "sizeBytes": size_bytes,
    }


def _parse_size_mb(val_str: str, unit_str: str) -> float | None:
    try:
        val = float(val_str)
    except Exception:
        return None
    u = (unit_str or "").lower()
    if u in ("gib", "gb"):
        return val * (1024.0 if "i" in u else 1000.0)
    if u in ("mib", "mb"):
        return val * (1.0 if "i" in u else 0.953674)
    if u in ("kib", "kb"):
        return val / 1024.0
    if u == "b":
        return val / (1024.0 * 1024.0)
    return val


def _format_dl_size(line: str) -> str:
    m_of = re.search(r"of\s+~?(\d+(?:\.\d+)?)\s*(GiB|MiB|KiB|GB|MB|KB|B)", line, re.IGNORECASE)
    if not m_of:
        return ""
    total_mb = _parse_size_mb(m_of.group(1), m_of.group(2))
    m_pct = re.search(r"\[download\]\s+(\d+(?:\.\d+)?)%", line)
    if total_mb is None or total_mb <= 0:
        return ""
    if m_pct:
        pct = max(0.0, min(100.0, float(m_pct.group(1))))
        cur_mb = total_mb * pct / 100.0
        return f" · {cur_mb:.1f}/{total_mb:.1f} MB"
    return f" · {total_mb:.1f} MB"



def _fold4_log(msg: str) -> None:
    log(msg)
    try:
        p = Path.home() / "srv" / "logs" / "unduh-jalur.log"
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("a", encoding="utf-8") as fh:
            fh.write(time.strftime("%Y-%m-%dT%H:%M:%S") + " " + msg + "\n")
    except Exception:
        pass


def _pc_bridge_token() -> str:
    env = os.environ.get("URUS_PC_UNDUH_TOKEN", "").strip()
    if env:
        return env
    candidates = [
        os.environ.get("URUS_PC_UNDUH_TOKEN_FILE", "").strip(),
        str(Path.home() / "srv" / "fold4-jembatan.token"),
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            try:
                return Path(c).read_text(encoding="utf-8").strip()
            except Exception:
                pass
    return ""


def try_pc_download(url: str, job_dir: Path, quality: str = "720p", kind: str = "youtube"):
    """Minta PC 1 mengunduh, lalu tarik file lewat USB (adb reverse). Return path atau None."""
    import urllib.request
    base = os.environ.get("URUS_PC_UNDUH", "http://127.0.0.1:3892").rstrip("/")
    token = _pc_bridge_token()
    job_id = job_dir.name
    if not token:
        _fold4_log(f"Jalur unduh: Fold 4 (token jembatan PC belum ada) job={job_id}")
        return None
    headers = {"Content-Type": "application/json", "x-fold4-bridge": token}
    payload = json.dumps({"url": url, "quality": quality, "jobId": job_id, "kind": kind}).encode("utf-8")
    t0 = time.time()
    try:
        req = urllib.request.Request(base + "/download", data=payload, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=45 * 60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        if not data.get("ok"):
            raise RuntimeError(data.get("error") or "PC menolak unduhan")
    except Exception as e:
        _fold4_log(f"Jalur unduh: Fold 4 (PC tidak tersedia: {e}) job={job_id}")
        return None
    download_ms = int(data.get("downloadMs") or 0)
    files = data.get("files") or []
    t1 = time.time()
    source = None
    try:
        for item in files:
            name = str(item.get("name") or "")
            if not name or ".." in name or name.startswith("/"):
                continue
            dest = job_dir / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            req = urllib.request.Request(base + "/unduh/" + job_id + "/berkas/" + name, headers={"x-fold4-bridge": token})
            with urllib.request.urlopen(req, timeout=30 * 60) as resp, dest.open("wb") as out:
                shutil.copyfileobj(resp, out)
            if name == "source.mp4" or (source is None and name.startswith("source.") and name.endswith(".mp4")):
                source = dest
    except Exception as e:
        _fold4_log(f"Jalur unduh: Fold 4 (transfer USB gagal: {e}) job={job_id}")
        return None
    transfer_ms = int((time.time() - t1) * 1000)
    if source is None or not source.is_file() or source.stat().st_size < 10000:
        _fold4_log(f"Jalur unduh: Fold 4 (file PC tidak lengkap) job={job_id}")
        return None
    if source.name != "source.mp4":
        final = job_dir / "source.mp4"
        if source.resolve() != final.resolve():
            shutil.move(str(source), str(final))
        source = final
    _fold4_log(
        f"Jalur unduh: PC 1 job={job_id} unduhMs={download_ms} transferUsbMs={transfer_ms} size={source.stat().st_size} totalMs={int((time.time()-t0)*1000)}"
    )
    try:
        checked = []
        ok_all = True
        for item in files:
            name = str(item.get("name") or "")
            if not name or ".." in name:
                continue
            dest = job_dir / name
            if name.startswith("source.") and name.endswith(".mp4") and name != "source.mp4":
                dest = job_dir / "source.mp4"
            if not dest.is_file() or dest.stat().st_size != int(item.get("size") or -1):
                ok_all = False
                break
            checked.append({"name": name, "size": int(item.get("size") or 0)})
        if ok_all and checked:
            req = urllib.request.Request(
                base + "/unduh/" + job_id + "/selesai",
                data=json.dumps({"files": checked}).encode("utf-8"),
                headers={"Content-Type": "application/json", "x-fold4-bridge": token},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                ack = json.loads(resp.read().decode("utf-8"))
            _fold4_log(f"Hapus unduhan PC job={job_id} ok={ack.get('ok')} deleted={ack.get('deleted')}")
        else:
            _fold4_log(f"Hapus unduhan PC ditunda job={job_id}: ukuran belum cocok")
    except Exception as e:
        _fold4_log(f"Hapus unduhan PC ditunda job={job_id}: {e}")
    emit_progress(45, "Video diunduh di PC 1 dan dikirim ke Fold 4 lewat USB.")
    return source


def download_youtube(url: str, job_dir: Path, quality: str = "720p") -> tuple[Path, dict]:
    ytdlp = find_ytdlp()
    height_limit = {"480p": 480, "720p": 720, "1080p": 1080}.get(quality, 720)
    # Utamakan H.264 (avc1) agar decode OpenCV/FFmpeg jauh lebih cepat di CPU tanpa HW AV1 decoder.
    fmt = (
        f"bestvideo[height<={height_limit}][ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/"
        f"bestvideo[height<={height_limit}][vcodec^=avc1]+bestaudio/"
        f"bestvideo[height<={height_limit}][ext=mp4]+bestaudio[ext=m4a]/"
        f"bestvideo[height<={height_limit}]+bestaudio/"
        f"best[height<={height_limit}]/best"
    )
    out_tpl = str(job_dir / "source.%(ext)s")
    cookie_args = get_yt_cookie_args(job_dir)
    info_path = job_dir / "_yt_info.json"

    # Pakai ulang metadata yang sudah tersimpan jika ada (hindari request ganda).
    meta = {}
    if info_path.is_file():
        try:
            info = json.loads(info_path.read_text(encoding="utf-8"))
            if isinstance(info, dict) and info.get("id"):
                meta = {
                    "title": info.get("title") or "Video YouTube",
                    "uploader": info.get("uploader") or info.get("channel") or "",
                    "thumbnail": info.get("thumbnail") or "",
                    "sourceUrl": url,
                    "webpageUrl": info.get("webpage_url") or url,
                    "duration": float(info.get("duration") or 0),
                }
        except Exception:
            meta = {}

    if not meta:
        emit_progress(2, "Membaca info video YouTube...")
        meta_cmd = [ytdlp, "--js-runtimes", "node", "--remote-components", "ejs:github", "--sleep-requests", "1", "--no-playlist", "--dump-json", "--no-warnings", *cookie_args, url]
        meta_proc = run_cmd(meta_cmd, timeout=90)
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
                # Simpan info lengkap (termasuk daftar subtitle) agar pengambilan subtitle & unduh tidak perlu request ulang.
                try:
                    info_path.write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
                except Exception:
                    pass
            except Exception:
                pass

    # Pakai ulang sumber video bila sudah terunduh valid di folder job ini.
    existing_mp4 = job_dir / "source.mp4"
    if existing_mp4.is_file() and existing_mp4.stat().st_size > 10_000:
        try:
            einfo = ffprobe_info(str(existing_mp4))
            if einfo.get("duration", 0) > 0:
                log("Memakai ulang source.mp4 yang sudah ada.")
                emit_progress(45, "Memakai ulang video sumber yang sudah terunduh.")
                return existing_mp4, meta
        except Exception:
            pass

    pc_source = try_pc_download(url, job_dir, quality=quality, kind="youtube")
    if pc_source is not None:
        if not meta:
            info_path = job_dir / "_yt_info.json"
            if info_path.is_file():
                try:
                    info = json.loads(info_path.read_text(encoding="utf-8"))
                    meta = {
                        "title": info.get("title") or "Video YouTube",
                        "uploader": info.get("uploader") or info.get("channel") or "",
                        "thumbnail": info.get("thumbnail") or "",
                        "sourceUrl": url,
                        "webpageUrl": info.get("webpage_url") or url,
                        "duration": float(info.get("duration") or 0),
                    }
                except Exception:
                    meta = meta or {}
        return pc_source, meta
    _fold4_log(f"Jalur unduh: Fold 4 (fallback lokal) job={job_dir.name}")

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
        if now - dl_state["last_emit"] < 0.5 and raw < 100:
            return
        dl_state["last_emit"] = now
        # Video lalu audio: stream pertama 0-85%, stream kedua 85-100% dari bagian unduh.
        if dl_state["stream"] == 0:
            frac = raw / 100.0 * 0.85
        else:
            frac = 0.85 + raw / 100.0 * 0.15
        mapped = 5 + frac * 40
        sz = _format_dl_size(line)
        extra = sz
        sp = re.search(r"at\s+(\S+/s)", line)
        eta = re.search(r"ETA\s+([\d:]+)", line)
        if sp:
            extra += f" · {sp.group(1)}"
        if eta:
            extra += f" · ETA {eta.group(1)}"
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
    log(f"Mengunduh YouTube ({quality}, prioritas H.264)...")
    emit_progress(5, f"Mengunduh YouTube ({quality})...")
    _STREAM_CB[0] = on_line
    try:
        # Gunakan _yt_info.json pada percobaan pertama agar tidak fetch metadata dua kali.
        first_cmd = [*base, *cookie_args, "--load-info-json", str(info_path)] if info_path.is_file() else [*base, *cookie_args, url]
        rc, lines = run_stream_lines(first_cmd, timeout=900)
        if rc != 0:
            # Fallback with android,web player_client (ambil URL segar tanpa info-json lama)
            log("Percobaan pertama gagal, mencoba fallback player_client=android,web...")
            emit_progress(8, "Mencoba ulang unduh YouTube (mode cadangan)...")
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
        "-f", f"best[height>={height_limit}][acodec!=none][vcodec^=avc1]/best[acodec!=none][vcodec!=none]/best[acodec!=none]/18",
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
    best_is_h264 = False
    for p in partials:
        try:
            info = ffprobe_info(str(p))
        except Exception:
            continue
        h = info["height"]
        is_h264 = str(info.get("vcodec") or "").lower() in ("h264", "avc1")
        if h > best_h or (h == best_h and is_h264 and not best_is_h264):
            best_h, best_video, best_is_h264 = h, p, is_h264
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

    pc_source = try_pc_download(url, job_dir, quality="720p", kind="gdrive")
    if pc_source is not None:
        return pc_source, {"title": "Video Google Drive", "sourceUrl": url}
    _fold4_log(f"Jalur unduh: Fold 4 (fallback Google Drive) job={job_dir.name}")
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


MUSIC_SYMBOL_RE = re.compile(r"[\u2669-\u266F\U0001F3B5\U0001F3B6\U0001F3BC]+")

NON_SPEECH_PHRASES = (
    "tepuk tangan", "bertepuk tangan", "menghela napas", "hela napas",
    "tanpa suara", "tidak terdengar", "tak terdengar", "tidak jelas", "tak jelas",
    "efek suara", "bahasa asing", "tidak diketahui", "langkah kaki",
    "musik latar", "musik intro", "musik outro", "musik pembuka", "musik penutup",
    "musik ceria", "musik sedih", "musik dramatis", "musik lembut",
    "tertawa kecil", "tertawa keras", "tertawa bersama", "tertawa terbahak",
    "sambil tertawa", "sambil menangis", "sambil tersenyum",
    "blank audio", "no audio", "sound effect", "sound effects",
    "clears throat", "clearing throat", "throat clearing", "heavy breathing",
    "foreign language", "speaking foreign", "audio cuts out",
    "background music", "upbeat music", "soft music", "dramatic music",
    "music playing", "playing music", "phone ringing", "crowd cheering",
    "audience laughing", "audience cheering", "audience applauding",
    "dog barking", "car horn", "door slams", "door opens", "door closes",
    "loud laughter", "light laughter", "soft laughter", "nervous laughter",
    "deep breath", "sighs heavily", "chuckles softly",
)

NON_SPEECH_PREFIX_RE = re.compile(
    r"^(?:suara|bunyi|efek suara|sfx|musik|lagu|tertawa|tawa|ketawa|tepuk tangan|"
    r"sambil tertawa|sambil menangis|sound of|sounds of|sound|music|laughter|"
    r"laughing|applause|crowd|audience)\b",
    re.IGNORECASE,
)

NON_SPEECH_CORE_WORDS = {
    # Indonesian
    "tertawa", "tawa", "ketawa", "ngakak", "terkekeh", "cekikikan",
    "musik", "lagu", "instrumen", "instrumental", "nyanyi", "bernyanyi", "menyanyi",
    "bersenandung", "senandung", "backsound", "bgm", "jingle", "intro", "outro",
    "sorak", "sorakan", "bersorak", "teriak", "teriakan", "berteriak",
    "batuk", "bersin", "mendesah", "desahan", "menangis", "tangis", "tangisan",
    "isak", "terisak", "menjerit", "jeritan", "menguap", "berbisik", "bisikan",
    "bergumam", "gumaman", "mendengus", "mendengkur", "cegukan", "berdeham",
    "berdehem", "dehaman", "hening", "senyap", "jeda", "diam", "sfx", "bel",
    "dering", "klakson", "sirine", "ketukan", "ledakan", "tembakan", "petir",
    "guntur", "statis", "noise", "bising", "gaduh", "riuh", "bip", "beep",
    "sensor", "disensor", "asing", "hahaha", "haha", "hehe", "hehehe",
    "wkwk", "wkwkwk", "gubrak", "brak", "prok",
    # English
    "laughter", "laugh", "laughs", "laughing", "chuckle", "chuckles", "chuckling",
    "giggle", "giggles", "giggling", "snicker", "snickers", "cackle", "chortle",
    "music", "singing", "song", "humming", "hum", "whistling", "whistle",
    "applause", "applauding", "clapping", "claps", "clap", "cheering", "cheers",
    "cheer", "booing", "boos", "shouting", "yelling", "screaming", "scream",
    "cough", "coughs", "coughing", "sneeze", "sneezes", "sneezing", "sigh",
    "sighs", "sighing", "gasp", "gasps", "gasping", "groan", "groans", "moan",
    "yawn", "yawning", "sniff", "sniffle", "sniffling", "sniffles", "snort",
    "cry", "crying", "sobbing", "sobs", "weeping", "whisper", "whispering",
    "whispers", "mumbling", "mumbles", "murmuring", "panting", "breathing",
    "exhales", "inhales", "silence", "silent", "pause", "blank_audio", "inaudible",
    "unintelligible", "indistinct", "crosstalk", "overlapping", "foreign", "static",
    "buzz", "buzzing", "bleep", "ringing", "chime", "alarm", "siren", "knock",
    "knocking", "footsteps", "clicking", "click", "crash", "explosion", "gunshot",
    "thunder", "barking", "meowing", "censored", "whoosh", "boom", "ding",
}

NON_SPEECH_MODIFIERS = {
    "kecil", "keras", "pelan", "lembut", "panjang", "singkat", "sebentar",
    "bersama", "ramai", "meriah", "latar", "belakang", "pembuka", "penutup",
    "ceria", "sedih", "tegang", "dramatis", "santai", "sambil", "dengan",
    "di", "dari", "yang", "dan", "lagi", "masih", "berhenti", "berlanjut",
    "mulai", "selesai", "penonton", "hadirin", "semua", "orang", "terbahak",
    "bahak", "ringan", "berat", "dalam", "loud", "soft", "softly", "light",
    "lightly", "quiet", "quietly", "upbeat", "slow", "fast", "dramatic",
    "sad", "happy", "background", "playing", "plays", "fades", "fading",
    "continues", "stops", "starts", "in", "the", "and", "of", "with",
    "audience", "crowd", "all", "people", "nervous", "brief", "long",
    "heavy", "deep", "faint", "distant", "muffled", "offscreen",
}

SPOKEN_BRACKET_GUARD_WORDS = {
    "aku", "saya", "gue", "gua", "kamu", "lu", "lo", "kita", "kami", "anda",
    "mereka", "dia", "kalian", "karena", "kalau", "kalo", "tapi", "sebab",
    "misalnya", "contohnya", "artinya", "maksudnya", "sekitar", "kurang", "lebih",
    "i", "you", "we", "they", "he", "she", "because", "means", "example",
}


def _is_non_speech_cue(inner: str, bracket_type: str = "[") -> bool:
    """Deteksi apakah isi tanda kurung [...] atau (...) merupakan keterangan non-ucapan."""
    raw = MUSIC_SYMBOL_RE.sub(" ", inner or "")
    s_clean = re.sub(r"[_\-\s.,:;!?~*/\\]+", " ", raw).strip().lower()
    if not s_clean:
        return True
    words = s_clean.split()
    if len(words) <= 6 and any(ph in s_clean for ph in NON_SPEECH_PHRASES):
        return True
    if len(words) <= 6 and NON_SPEECH_PREFIX_RE.match(s_clean):
        return True
    has_core = any(w in NON_SPEECH_CORE_WORDS for w in words)
    if has_core:
        if bracket_type == "[":
            return True
        # Untuk kurung bulat (...), hanya buang bila benar-benar tag non-ucapan, bukan kalimat ucapan biasa
        if len(words) <= 4 and all(w in NON_SPEECH_CORE_WORDS or w in NON_SPEECH_MODIFIERS for w in words):
            return True
    if bracket_type == "[" and 1 <= len(words) <= 5:
        if not any(w in SPOKEN_BRACKET_GUARD_WORDS for w in words):
            return True
    return False


def strip_non_speech_tags(text: str) -> str:
    """
    Hapus tag non-ucapan ([Tertawa], [Musik], [Tepuk tangan], (tertawa), (musik), simbol nada ♪♫, dll)
    tanpa merusak teks ucapan biasa yang kebetulan memakai tanda kurung.
    """
    if not text:
        return ""
    s = str(text)
    had_leading_tag = False

    # 1. Hapus simbol nada musik
    if MUSIC_SYMBOL_RE.search(s):
        if re.match(r"^\s*[\u2669-\u266F\U0001F3B5\U0001F3B6\U0001F3BC]+", s):
            had_leading_tag = True
        s = MUSIC_SYMBOL_RE.sub(" ", s)

    # 2. Hapus tag kurung siku ganda [[...]] & tunggal [...] non-ucapan
    def _repl_square(m: re.Match) -> str:
        nonlocal had_leading_tag
        if _is_non_speech_cue(m.group(1), "["):
            if m.start() == 0 or not s[: m.start()].strip():
                had_leading_tag = True
            return " "
        return m.group(0)

    s = re.sub(r"\[\[([^\[\]]*)\]\]", _repl_square, s)
    s = re.sub(r"\[([^\[\]]*)\]", _repl_square, s)

    # 3. Hapus tag kurung bulat (...) khusus keterangan non-ucapan saja
    def _repl_paren(m: re.Match) -> str:
        nonlocal had_leading_tag
        if _is_non_speech_cue(m.group(1), "("):
            if m.start() == 0 or not s[: m.start()].strip():
                had_leading_tag = True
            return " "
        return m.group(0)

    s = re.sub(r"\(([^()]*)\)", _repl_paren, s)

    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"\s+([,.;:!?])", r"\1", s)
    if had_leading_tag:
        s = re.sub(r"^[,;:\-–—]+\s*", "", s).strip()
    # Jika tersisa tanda baca/simbol kosong tanpa karakter alfanumerik -> kosong
    if not re.search(r"[a-zA-Z0-9\u00C0-\u024F]", s):
        return ""
    return s


def _clean_word_items(words: list, word_key: str = "word") -> list:
    """Bersihkan daftar token kata dari tag non-ucapan (termasuk tag multi-token seperti '[Tepuk' + 'tangan]')."""
    if not words:
        return []
    cleaned = []
    i = 0
    n = len(words)
    while i < n:
        item = words[i]
        raw_w = str(item.get(word_key) or "").strip()
        if not raw_w:
            i += 1
            continue
        matched_span = False
        for opener, closer in (("[", "]"), ("(", ")")):
            pos_open = raw_w.find(opener)
            if pos_open != -1 and closer not in raw_w[pos_open + 1 :]:
                max_j = min(n, i + 8)
                for j in range(i + 1, max_j):
                    jw = str(words[j].get(word_key) or "").strip()
                    if closer in jw:
                        combined = " ".join(str(words[k].get(word_key) or "").strip() for k in range(i, j + 1))
                        combined_norm = re.sub(r"\s+", " ", combined).strip()
                        stripped = strip_non_speech_tags(combined_norm)
                        if stripped != combined_norm:
                            if stripped:
                                parts = stripped.split()
                                st = float(words[i].get("start", 0.0))
                                en = float(words[j].get("end", st + 0.2))
                                if "end" in words[i]:
                                    for pw in _split_words_proportional(stripped, st, max(en, st + 0.05)):
                                        cleaned.append({**item, word_key: pw["word"], "start": pw["start"], "end": pw["end"]})
                                else:
                                    step = max(0.05, (en - st) / max(1, len(parts)))
                                    for pi, p in enumerate(parts):
                                        cleaned.append({**item, word_key: p, "start": round(st + pi * step, 2)})
                            i = j + 1
                            matched_span = True
                        break
                if matched_span:
                    break
        if matched_span:
            continue

        sw = strip_non_speech_tags(raw_w)
        if not sw:
            i += 1
            continue
        parts = sw.split()
        if len(parts) == 1:
            new_item = dict(item)
            new_item[word_key] = parts[0]
            cleaned.append(new_item)
        else:
            st = float(item.get("start", 0.0))
            if "end" in item:
                en = max(float(item.get("end", st + 0.2)), st + 0.05)
                for pw in _split_words_proportional(sw, st, en):
                    cleaned.append({**item, word_key: pw["word"], "start": pw["start"], "end": pw["end"]})
            else:
                for p in parts:
                    cleaned.append({**item, word_key: p})
        i += 1
    return cleaned


def sanitize_subtitle_entries(subtitles: list) -> list:
    """Bersihkan daftar baris subtitle (termasuk customSubtitles) dan buang baris yang menjadi kosong."""
    out = []
    for s in subtitles or []:
        if not isinstance(s, dict):
            continue
        txt = strip_non_speech_tags(s.get("text") or "")
        if not txt:
            continue
        item = dict(s)
        item["text"] = txt
        if isinstance(s.get("words"), list):
            cw = _clean_word_items(s["words"], word_key="word")
            if cw:
                item["words"] = cw
            else:
                item.pop("words", None)
        out.append(item)
    return out


def sanitize_transcript_segments(segments: list) -> list:
    """Bersihkan segmen transkrip dari tag non-ucapan dan buang segmen kosong."""
    out = []
    for seg in segments or []:
        if not isinstance(seg, dict):
            continue
        cw = _clean_word_items(seg.get("words") or [], word_key="word") if isinstance(seg.get("words"), list) else []
        txt = strip_non_speech_tags(seg.get("text") or "")
        if not txt and cw:
            txt = strip_non_speech_tags(" ".join(w["word"] for w in cw))
        if not txt:
            continue
        item = dict(seg)
        item["id"] = len(out) + 1
        item["text"] = txt
        if cw:
            item["words"] = cw
        elif "words" in item:
            item["words"] = []
        out.append(item)
    return out


def _clean_caption_text(t: str) -> str:
    import html

    t = re.sub(r"<[^>]+>", "", t or "")
    t = html.unescape(t)
    t = t.replace("\u200b", "").replace("\xa0", " ")
    t = re.sub(r"\s+", " ", t).strip()
    return strip_non_speech_tags(t)


def _clean_caption_raw(t: str) -> str:
    """Bersihkan markup HTML/whitespace tanpa membuang kurung agar tag multi-segmen json3 bisa dideteksi."""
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
                txt = _clean_caption_raw(s.get("utf8", ""))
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
        words = _clean_word_items(words, word_key="text")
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
    existing_subs = [p for p in subs_dir.iterdir() if p.suffix.lower() in {".json3", ".vtt", ".srt"} and p.stat().st_size > 0]
    if existing_subs:
        log("Memakai subtitle yang sudah dikirim dari PC 1.")
        existing_subs.sort(key=lambda p: _subtitle_lang_rank(p.name, language))
        for f in existing_subs:
            try:
                segs = _parse_json3(f) if f.suffix.lower() == ".json3" else _parse_vtt_srt(f)
            except Exception:
                continue
            if segs:
                return {"language": language if language and language != "auto" else "id", "languageProbability": 1.0, "source": "youtube_subtitles", "segments": segs}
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
    if WhisperModel is None:
        dur = float(total_duration or 0.0)
        if dur <= 0:
            dur = 60.0
        log("faster-whisper tidak terpasang di perangkat ini; memakai segmen waktu otomatis.")
        emit_progress(85, "Membuat segmen waktu otomatis (tanpa Whisper lokal)...")
        step = 15.0
        segs = []
        t = 0.0
        idx = 1
        while t < dur:
            end_t = min(dur, t + step)
            segs.append({"id": idx, "start": round(t, 2), "end": round(end_t, 2), "text": f"Segmen {idx}", "words": []})
            t = end_t
            idx += 1
        return {"language": language if language and language != "auto" else "id", "languageProbability": 1.0, "source": "time_fallback", "segments": segs}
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
    last_emit_ts = 0.0
    last_seg_end = -1.0
    for idx, seg in enumerate(segments_gen):
        try:
            seg_end = float(seg.end)
            done = min(1.0, seg_end / max(1.0, float(total_duration)))
            raw_pct = done * 100.0
            now_ts = time.time()
            if raw_pct - last_pct >= 1.0 or idx == 0 or (now_ts - last_emit_ts >= 30.0 and seg_end > last_seg_end):
                last_pct = raw_pct
                last_emit_ts = now_ts
                last_seg_end = seg_end
                emit_progress(
                    55 + done * 33,
                    f"Transkripsi audio ({raw_pct:.0f}% — {_fmt_clock(seg_end)} / {_fmt_clock(total_duration)})...",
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
            words = _clean_word_items(words, word_key="word")
        text = strip_non_speech_tags((seg.text or "").strip())
        if not text:
            continue
        segments.append({
            "id": len(segments) + 1,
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
    "e", "ee", "eee", "eh", "ehh", "em", "emm", "hm", "hmm", "mmm", "uh", "uhh", "um", "umm",
    "oh", "ohh", "ah", "ahh", "nah", "jadi", "ya", "yah", "iya", "terus", "trus", "kayak", "kaya",
    "gitu", "cuman", "cuma", "nih", "sih", "tuh", "anu", "kan", "deh", "dong", "loh", "lho",
    "oke", "ok", "yaudah", "udah", "aja", "kok", "mah", "kek", "tapi", "dan", "atau", "berarti",
}
VOCATIVE_WORDS = {"dok", "dokter", "pak", "bapak", "bu", "ibu", "mas", "mbak", "bang", "bro", "sis", "guys", "gaes", "teman", "temen"}
FILLER_PHRASES = [
    r"\b(?:e+\s+)?(?:aku|saya|gua|gue)\s+takut\s+lupa\b",
    r"\btakut\s+lupa\b",
    r"\bini\s+apa\s+tadi\b",
    r"\bapa\s+tadi\b",
    r"\bnah\s+jadi\s+(?:gini|begini)\b",
    r"\bjadi\s+(?:gini|begini)\b",
    r"\bterus\s+habis\s+itu\b",
    r"\bhabis\s+itu\b",
    r"\bmaksud(?:nya)?\s+(?:tuh|gini|begini)\b",
    r"\bapa\s+namanya\b",
    r"\bgimana\s+ya\b",
    r"\bapa\s+ya\b",
    r"\beh\s+tunggu\b",
    r"\btunggu\s+dulu\b",
    r"\bbentar\s+deh\b",
    r"\bkalau\s+boleh\s+tahu\b",
    r"\bizin\s+tanya\b",
    r"\bya\s+kan\b",
    r"\bgitu\s+(?:kan|lho|loh|deh|ya)\b",
    r"\bkayak\s+gitu\b",
    r"\bsebenernya\s+tuh\b",
]
TITLE_KEYWORDS = {
    "ternyata", "diam-diam", "mark", "markup", "mark up", "bohong", "ketahuan", "rahasia", "kenapa",
    "gimana", "bagaimana", "mengapa", "berapa", "padahal", "akhirnya", "masalah", "uang", "modal",
    "harga", "naik", "naikin", "dinaikin", "rugi", "untung", "cuan", "penting", "jangan", "harus",
    "wajib", "viral", "fakta", "bahaya", "solusi", "strategi", "kesalahan", "penyebab", "akibat",
    "dampak", "terbukti", "kunci", "kuncinya", "protein", "bisulan", "polisi", "kasus", "makar",
    "pembersihan", "sukses", "gagal", "korupsi", "skandal", "cara", "tips", "trik", "risiko",
}
DANGLING_END_WORDS = {
    "yang", "dan", "di", "ke", "dari", "untuk", "buat", "dengan", "pada", "dalam", "atau",
    "karena", "kalau", "jika", "bila", "terkait", "adalah", "ialah", "ini", "itu", "nya",
    "sebagai", "seperti", "akan", "bisa", "dapat", "mau", "sedang", "sudah", "telah", "belum",
}
DANGLING_START_WORDS = {
    "dan", "atau", "tapi", "tetapi", "namun", "karena", "sehingga", "makanya", "maka", "lalu",
    "terus", "trus", "yang", "padahal", "kalau", "nah", "jadi", "ya", "kan", "eh", "e", "ee",
    "em", "hmm", "anu", "oh", "ah", "oke", "ok", "sih", "nih", "tuh", "dong", "lho", "gitu",
    "sebenernya", "sebenarnya", "emang", "memang", "hanya", "cuma", "cuman", "kayak",
}
MID_CLAUSE_FILLERS = {
    "e", "ee", "eee", "eh", "ehh", "em", "emm", "hm", "hmm", "mmm",
    "uh", "uhh", "um", "umm", "oh", "ohh", "ah", "ahh",
    "anu", "sih", "nih", "tuh", "tu", "ni", "dong", "lho", "loh", "deh",
    "aja", "ya", "yah", "iya", "kan", "gitu", "nah", "kok", "mah", "kek",
    "terus", "trus", "hanya", "cuma", "cuman", "kayak", "kayaknya", "banget", "bgt",
    "yaudah",
}
KAYA_KEEP_PREV = {"orang", "makin", "semakin", "lebih", "jadi", "menjadi", "sangat", "super", "terlalu", "paling"}
KAYA_KEEP_NEXT = {"raya", "mendadak", "protein", "serat", "vitamin", "nutrisi", "manfaat", "gizi", "mineral", "antioksidan", "omega", "kalsium", "zat"}
JADI_KEEP_PREV = {"bisa", "dapat", "tidak", "tak", "jangan", "akan", "mau", "ingin", "sudah", "telah", "belum", "harus", "wajib"}
SPOKEN_NYA_ROOTS = {
    "tidur", "makan", "minum", "kerja", "modal", "harga", "omzet", "untung", "rugi",
    "gaji", "uang", "waktu", "biaya", "hasil", "risiko", "dampak", "efek", "stres",
    "gula", "lemak", "kalori", "protein", "berat", "tubuh", "badan", "otak", "jantung",
    "kulit", "rambut", "mata", "darah", "tekanan", "suhu", "usia", "umur", "jarak",
    "durasi", "porsi", "dosis", "target", "nilai", "skor", "kualitas", "performa",
    "penjualan", "pembeli", "pelanggan", "bisnis", "usaha", "produk", "stok", "pasar",
    "tren", "iklan", "konten", "video", "suara", "gambar", "layar", "baterai", "sinyal",
    "koneksi", "olahraga", "istirahat", "fokus", "konsentrasi", "imun", "energi",
}
HEADLINE_OPENERS = {
    "rahasia", "fakta", "bahaya", "dampak", "risiko", "cara", "tips", "trik", "strategi",
    "solusi", "kesalahan", "penyebab", "akibat", "alasan", "kunci", "kuncinya", "kenapa",
    "mengapa", "bagaimana", "berapa", "siapa", "kapan", "jangan", "wajib", "harus",
    "ternyata", "inilah", "begini", "waspada", "penting", "hati-hati", "stop", "cukup",
    "pahami", "kenali", "bongkar", "terungkap", "terbongkar", "pembersihan",
}
PROBLEM_SIGNALS = {
    "kurang", "buruk", "rusak", "sakit", "stres", "lelah", "lemah", "turun", "anjlok",
    "rugi", "gagal", "salah", "telat", "parah", "berlebih", "berlebihan", "habis",
    "bocor", "bangkrut", "drop", "kacau", "fatal", "berbahaya", "bisulan", "radang",
    "infeksi", "insomnia", "begadang", "diabetes", "kanker", "obesitas", "penyakit",
    "kecanduan", "keracunan",
}
HABIT_HEALTH_SUBJECTS = {
    "tidur", "makan", "minum", "begadang", "stres", "gula", "lemak", "garam", "kalori",
    "olahraga", "istirahat", "kerja", "darah", "kolesterol", "rokok", "kopi", "kafein",
    "puasa", "diet", "tubuh", "badan", "otak", "jantung",
}
RANGE_UNITS = (
    "jam|menit|detik|hari|minggu|bulan|tahun|kali|orang|persen|%|"
    "ribu|juta|miliar|milyar|triliun|ribuan|jutaan|gr|gram|kg|mg|ml|liter|"
    "cm|km|meter|rupiah|rp|gelas|porsi|butir|sendok|kotak|buah|pcs|langkah|poin|tahap"
)
SLANG_REPLACEMENTS = {
    "gimana": "bagaimana",
    "nggak": "tidak",
    "enggak": "tidak",
    "gak": "tidak",
    "ga": "tidak",
    "biar": "agar",
    "bikin": "membuat",
    "dikit": "sedikit",
    "udah": "sudah",
    "sebenernya": "sebenarnya",
    "emangnya": "memangnya",
    "emang": "memang",
    "pake": "pakai",
    "pengen": "ingin",
    "pingin": "ingin",
    "kalo": "kalau",
}
ACCENT_STOPWORDS = {
    "yang", "dan", "di", "ke", "dari", "terkait", "kalau", "jika", "bila", "ini", "itu", "untuk",
    "buat", "akan", "bisa", "dapat", "ada", "adalah", "ialah", "dengan", "pada", "dalam", "oleh",
    "atau", "tapi", "tetapi", "namun", "karena", "sebab", "agar", "supaya", "bahwa", "sebagai",
    "seperti", "juga", "pun", "lagi", "masih", "sudah", "telah", "belum", "harus", "tidak", "tak",
    "bukan", "jangan", "lebih", "sangat", "paling", "hanya", "cuma", "saja", "kita", "kami", "kamu",
    "anda", "mereka", "dia", "ia", "aku", "saya", "nya", "soal", "tentang", "saat", "ketika",
    "waktu", "hal", "jadi", "nah", "kan", "sih", "nih", "tuh", "dong", "lho", "gitu", "kayak",
    "ya", "yah", "eh", "e", "anu", "hmm", "terus", "trus", "apa", "siapa", "mana", "dimana",
    "kenapa", "mengapa", "bagaimana", "gimana", "berapa", "banyak", "semua", "setiap", "para",
    "the", "a", "an", "and", "or", "in", "on", "at", "to", "for", "of", "with", "about", "from",
    "is", "are", "was", "were", "be", "this", "that", "it", "you", "we", "they", "how", "why",
    "what", "when", "if", "can", "will", "not", "but", "so", "just", "very",
}
QUANT_WORDS = {
    "ribu", "ribuan", "juta", "jutaan", "miliar", "milyar", "triliun", "ratus", "ratusan",
    "puluh", "puluhan", "persen", "gr", "gram", "kg", "mg", "ml", "liter", "kali", "detik",
    "menit", "jam", "hari", "minggu", "bulan", "tahun", "rp", "usd", "ribuan", "belasan",
}
IMPACT_WORDS = {
    "rahasia", "fakta", "bahaya", "korupsi", "makar", "skandal", "curang", "bohong", "rugi",
    "untung", "cuan", "sukses", "gagal", "bangkrut", "viral", "meledak", "hancur", "larangan",
    "wajib", "kesalahan", "strategi", "solusi", "protein", "penyakit", "bisulan", "kanker",
    "diabetes", "kematian", "penjara", "dipecat", "ditangkap", "pembersihan", "terbongkar",
    "terungkap", "mengejutkan", "fantastis", "mengerikan", "terbesar", "tertinggi", "terparah",
    "gratis", "eksklusif", "polisi", "kasus", "konsistensi", "profit", "omzet", "modal", "risiko",
    "jebakan", "ancaman", "dampak", "bukti", "terbukti", "darurat", "krisis", "panik", "fatal",
}


def _norm_word(w: str) -> str:
    return re.sub(r"[^\w-]", "", (w or "").lower())


def _strip_vocatives(text: str) -> str:
    s = (text or "").strip()
    voc_pat = "|".join(sorted(VOCATIVE_WORDS, key=len, reverse=True))
    # Hapus sapaan di awal klausa: "Dok, ..." atau "Pak ..."
    s = re.sub(rf"(?i)^\s*(?:{voc_pat})(?:\s*[,.:!]\s*|\s+)", "", s)
    # Hapus sapaan di akhir klausa: "..., Dok?" atau "... Dok"
    s = re.sub(rf"(?i)(?:[,.:]\s*|\s+)(?:{voc_pat})\s*([?!.]*)\s*$", r"\1", s)
    return s.strip()


def _strip_edge_fillers(words: list) -> list:
    words = [w for w in words if w and w.strip(" ,.;:-")]
    while len(words) > 2 and _norm_word(words[0]) in (FILLER_WORDS | DANGLING_START_WORDS | VOCATIVE_WORDS):
        words.pop(0)
    while len(words) > 2 and _norm_word(words[-1]) in (FILLER_WORDS | DANGLING_END_WORDS | VOCATIVE_WORDS):
        words.pop()
    return words


def _sentence_case(s: str) -> str:
    s = re.sub(r"\s+", " ", s or "").strip(" ,.-;:")
    if not s:
        return s
    if s.isupper():
        s = s.lower()
    # Pertahankan singkatan/unit umum dengan rapi
    words = s.split()
    out = []
    for idx, w in enumerate(words):
        if idx == 0:
            out.append(w[0].upper() + w[1:] if len(w) > 1 else w.upper())
        else:
            out.append(w)
    return " ".join(out)


def _parse_num_token(tok: str) -> float | None:
    try:
        return float(tok.replace(",", "."))
    except Exception:
        return None


def _normalize_number_ranges(text: str) -> str:
    """Rapikan rentang angka termasuk urutan terbalik, mis. '3 sampai 2 jam' -> '2-3 jam'."""
    s = text or ""

    def _fmt_range(a_str: str, b_str: str, unit: str | None, swap_if_desc: bool) -> str:
        va = _parse_num_token(a_str)
        vb = _parse_num_token(b_str)
        lo_s, hi_s = a_str, b_str
        if swap_if_desc and va is not None and vb is not None and va > vb and vb > 0:
            lo_s, hi_s = b_str, a_str
        return f"{lo_s}-{hi_s} {unit}" if unit else f"{lo_s}-{hi_s}"

    # 1. Pola dengan satuan berulang: "3 jam sampai 2 jam" -> "2-3 jam"
    def _repl_dup_unit(m: re.Match) -> str:
        a, u1, b, u2 = m.group(1), m.group(2), m.group(3), m.group(4)
        if u1.lower() != u2.lower():
            return m.group(0)
        return _fmt_range(a, b, u1, swap_if_desc=True)

    s = re.sub(
        rf"(?i)\b(\d+(?:[.,]\d+)?)\s*({RANGE_UNITS})\s*(?:sampai(?:\s+dengan)?|sampe|hingga|s/d|sd)\s*(\d+(?:[.,]\d+)?)\s*({RANGE_UNITS})\b",
        _repl_dup_unit,
        s,
    )

    # 2. Pola "3 sampai 2 jam" / "3 hingga 2 hari" / "2 sampai 3 jam"
    def _repl_sampai(m: re.Match) -> str:
        prefix = s[max(0, m.start() - 24) : m.start()].lower()
        is_drop = bool(re.search(r"\b(?:dari|turun|jatuh|anjlok|berkurang|mundur|hitung)\s*$", prefix))
        a, b, unit = m.group(1), m.group(2), m.group(3)
        return _fmt_range(a, b, unit, swap_if_desc=not is_drop)

    s = re.sub(
        rf"(?i)\b(\d+(?:[.,]\d+)?)\s*(?:sampai(?:\s+dengan)?|sampe|hingga|s/d|sd)\s*(\d+(?:[.,]\d+)?)(?:\s+({RANGE_UNITS})\b)?",
        _repl_sampai,
        s,
    )

    # 3. Pola tanda hubung terbalik yang diikuti satuan: "3-2 jam" -> "2-3 jam"
    def _repl_dash_unit(m: re.Match) -> str:
        prefix = s[max(0, m.start() - 24) : m.start()].lower()
        is_score_or_drop = bool(re.search(r"\b(?:skor|menang|kalah|babak|dari|turun|jatuh|anjlok)\s*$", prefix))
        a, b, unit = m.group(1), m.group(2), m.group(3)
        return _fmt_range(a, b, unit, swap_if_desc=not is_score_or_drop)

    s = re.sub(
        rf"(?i)\b(\d+(?:[.,]\d+)?)\s*[-–—]\s*(\d+(?:[.,]\d+)?)\s+({RANGE_UNITS})\b",
        _repl_dash_unit,
        s,
    )
    return s


def _polish_headline_words(words: list[str], is_q: bool) -> list[str]:
    """Rapikan struktur frasa inti menjadi headline Indonesia yang natural (4-8 kata)."""
    if not words:
        return words
    out: list[str] = []
    for w in words:
        if out and _norm_word(out[-1]) == _norm_word(w):
            continue
        out.append(w)

    # Normalisasi akhiran lisan '-nya' pada kata topik pembuka: "Tidurnya kurang" -> "Tidur kurang"
    if len(out) >= 2:
        first_norm = _norm_word(out[0])
        if first_norm.endswith("nya") and len(first_norm) > 5:
            root = first_norm[:-3]
            if root in SPOKEN_NYA_ROOTS:
                punct = out[0][len(out[0].rstrip(".,!?")) :]
                out[0] = (root[0].upper() + root[1:] if out[0][:1].isupper() else root) + punct

    # Jika klausa pendek (3-5 kata) berupa fakta masalah/kebiasaan mentah tanpa kata pembuka hook,
    # beri bingkai editorial tajam yang natural (mis. "Bahaya tidur kurang 2-3 jam")
    if not is_q and 3 <= len(out) <= 5:
        first_norm = _norm_word(out[0])
        norms = [_norm_word(w) for w in out]
        if first_norm not in HEADLINE_OPENERS:
            has_problem = any(nm in PROBLEM_SIGNALS for nm in norms)
            if has_problem and first_norm in HABIT_HEALTH_SUBJECTS:
                if not out[0].isupper():
                    out[0] = out[0][0].lower() + out[0][1:]
                out = ["Bahaya"] + out
            elif len(out) == 3 and (any(re.search(r"\d", w) for w in out) or any(nm in IMPACT_WORDS for nm in norms)):
                if not out[0].isupper():
                    out[0] = out[0][0].lower() + out[0][1:]
                out = ["Fakta"] + out
    return out


def _clean_clause_text(raw: str) -> tuple[str, bool]:
    """Bersihkan 1 klausa dari tag non-ucapan, filler percakapan, sapaan, dan rentang angka terbalik."""
    s = strip_non_speech_tags(raw or "")
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        return "", False
    is_q = "?" in s
    s = _strip_vocatives(s)
    for pat in FILLER_PHRASES:
        s = re.sub(pat, " ", s, flags=re.IGNORECASE)
    s = _normalize_number_ranges(s)
    s = re.sub(r"\s+", " ", s).strip(" ,.;:-")
    s = _strip_vocatives(s)

    # Normalisasi pola tanya kasual: "kalau <topik> gimana?" -> "Bagaimana cara mengatasi <topik>?"
    m_kg = re.match(r"(?i)^(?:kalau|kalo)\s+(.+?)\s+(?:gimana|bagaimana)\s*\??$", s)
    if m_kg:
        topic = _strip_vocatives(m_kg.group(1)).strip(" ,.?!")
        topic_words = [w for w in topic.split() if _norm_word(w) not in (FILLER_WORDS | VOCATIVE_WORDS | MID_CLAUSE_FILLERS)]
        if 1 <= len(topic_words) <= 4:
            s = f"Bagaimana cara mengatasi {' '.join(topic_words)}?"
            is_q = True
        elif topic_words:
            s = f"Bagaimana jika {' '.join(topic_words)}?"
            is_q = True

    # Normalisasi token slang & hapus filler lisan bertele-tele
    raw_tokens = s.split()
    tokens = []
    for idx, tok in enumerate(raw_tokens):
        norm = _norm_word(tok)
        if not norm:
            continue
        if norm in MID_CLAUSE_FILLERS:
            continue
        if norm == "kaya":
            prev_n = _norm_word(raw_tokens[idx - 1]) if idx > 0 else ""
            next_n = _norm_word(raw_tokens[idx + 1]) if idx + 1 < len(raw_tokens) else ""
            if prev_n not in KAYA_KEEP_PREV and next_n not in KAYA_KEEP_NEXT:
                continue
        if norm == "jadi":
            prev_n = _norm_word(tokens[-1]) if tokens else ""
            if not tokens or prev_n not in JADI_KEEP_PREV:
                continue
        if norm in VOCATIVE_WORDS and (not tokens or tok.endswith(",") or tok.endswith("?")):
            continue
        if norm in SLANG_REPLACEMENTS:
            punct = tok[len(tok.rstrip(".,!?")):]
            tok = SLANG_REPLACEMENTS[norm] + punct
        tokens.append(tok)

    tokens = _strip_edge_fillers(tokens)
    tokens = _polish_headline_words(tokens, is_q)
    cleaned = " ".join(tokens).strip(" ,.;:-")
    cleaned = re.sub(r"\s+([?!,.])", r"\1", cleaned)
    if is_q and cleaned and not cleaned.endswith("?"):
        cleaned = cleaned.rstrip(".!,;:") + "?"
    return cleaned, is_q


def _compress_to_word_limit(words: list[str], is_q: bool, min_words: int = 4, max_words: int = 8) -> list[str]:
    words = list(words)
    if len(words) > max_words:
        # Tahap 1: buang kata pengisi rendah nilai di tengah kalimat
        low_val = {"itu", "ini", "kayak", "kaya", "sebenarnya", "memang", "banget", "sangat", "cukup", "agak", "lumayan", "juga", "pun", "lagi", "terus", "hanya", "cuma", "gitu", "tuh", "sih"}
        pruned = []
        for idx, w in enumerate(words):
            if len(words) - (idx - len(pruned)) > max_words and 0 < idx < len(words) - 1 and _norm_word(w) in low_val:
                continue
            pruned.append(w)
        words = pruned
    if len(words) > max_words:
        # Tahap 2: potong pada batas tanda baca atau sebelum max_words
        cut = max_words
        for k in range(min_words - 1, min(max_words, len(words))):
            if words[k].endswith("?") or words[k].endswith(","):
                cut = k + 1
                break
        words = words[:cut]
    words = _strip_edge_fillers(words)
    while len(words) > min_words and _norm_word(words[-1]) in DANGLING_END_WORDS:
        words.pop()
    return words


def _detect_available_llm_provider() -> dict | None:
    """
    Cek apakah ada endpoint/key LLM yang SUDAH tersedia di environment (tanpa mencetak nilai secret).
    Return dict konfigurasi provider atau None jika tidak ada.
    """
    custom_key = (os.environ.get("URUS_KLIP_LLM_API_KEY") or "").strip()
    custom_url = (os.environ.get("URUS_KLIP_LLM_ENDPOINT") or "").strip()
    if custom_key and custom_url:
        return {
            "kind": "openai_compat",
            "url": custom_url,
            "api_key": custom_key,
            "model": (os.environ.get("URUS_KLIP_LLM_MODEL") or "gpt-4o-mini").strip(),
        }
    for env_name, url, default_model in (
        ("OPENAI_API_KEY", "https://api.openai.com/v1/chat/completions", "gpt-4o-mini"),
        ("GROQ_API_KEY", "https://api.groq.com/openai/v1/chat/completions", "llama-3.1-8b-instant"),
        ("DEEPSEEK_API_KEY", "https://api.deepseek.com/chat/completions", "deepseek-chat"),
        ("OPENROUTER_API_KEY", "https://openrouter.ai/api/v1/chat/completions", "openai/gpt-4o-mini"),
    ):
        key = (os.environ.get(env_name) or "").strip()
        if key:
            return {"kind": "openai_compat", "url": url, "api_key": key, "model": default_model}
    gemini_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if gemini_key:
        gemini_model = (os.environ.get("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
        safe_model = re.sub(r"[^a-zA-Z0-9._-]", "", gemini_model) or DEFAULT_GEMINI_MODEL
        return {
            "kind": "gemini",
            "url": GEMINI_API_URL_TEMPLATE.format(model=safe_model),
            "api_key": gemini_key,
            "model": safe_model,
        }
    return None


def _try_llm_hook_title(text: str, source_title: str = "") -> str | None:
    """
    Opsional: gunakan LLM bila endpoint/key sudah tersedia di environment.
    Jika tidak tersedia atau gagal, selalu return None tanpa error dan tanpa memanggil layanan luar.
    """
    env_enabled = (os.environ.get("URUS_KLIP_AI_ENABLED") or "").strip().lower()
    if env_enabled in ("0", "false", "no", "off"):
        return None
    prov = _detect_available_llm_provider()
    if not prov:
        return None
    import urllib.request

    snippet = strip_non_speech_tags(text or "")[:600].strip()
    if not snippet:
        return None
    prompt = (
        "Buat 1 judul hook editorial Bahasa Indonesia yang tajam, natural, dan menarik "
        "(4-8 kata) dari potongan transkrip berikut. Tandai 2-3 kata paling penting dengan *...*. "
        "Jangan menyalin kata filler lisan (terus, hanya, kayak, gitu, tuh, sih, banget, kan, e, nah). "
        "Balas HANYA judulnya saja tanpa tanda kutip.\n"
        f"Judul video: {source_title[:120]}\n"
        f"Transkrip: {snippet}"
    )
    try:
        if prov["kind"] == "openai_compat":
            payload = json.dumps({
                "model": prov["model"],
                "messages": [{"role": "user", "content": prompt}],
                "temperature": 0.3,
                "max_tokens": 48,
            }).encode("utf-8")
            req = urllib.request.Request(
                prov["url"],
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {prov['api_key']}",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=6) as resp:
                body = json.loads(resp.read().decode("utf-8", errors="replace"))
            cand = str(((body.get("choices") or [{}])[0].get("message") or {}).get("content") or "")
        else:
            payload = json.dumps({
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {"temperature": 0.3, "maxOutputTokens": 48},
            }).encode("utf-8")
            req = urllib.request.Request(
                prov["url"],
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": prov["api_key"],
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=6) as resp:
                body = json.loads(resp.read().decode("utf-8", errors="replace"))
            record_gemini_usage(body, prov.get("model") or DEFAULT_GEMINI_MODEL, "analisis")
            parts = (((body.get("candidates") or [{}])[0].get("content") or {}).get("parts") or [{}])
            cand = str(parts[0].get("text") or "")

        cand = strip_non_speech_tags(cand.splitlines()[0] if cand.strip() else "")
        cand = cand.strip(" \"'“”‘’.-")
        cand = _normalize_number_ranges(cand)
        words = cand.split()
        if 4 <= len(words) <= 8:
            return cand
    except Exception:
        return None
    return None


def make_hook_title(text: str, source_title: str = "", use_llm: bool = True) -> str:
    """Generator judul hook tajam 4-8 kata tanpa filler mentah, tag non-ucapan, atau potongan transkrip."""
    raw = strip_non_speech_tags(text or "")
    raw = re.sub(r"\s+", " ", raw).strip()
    src_title_clean = strip_non_speech_tags(source_title or "")
    src_title_clean = re.sub(r"\s+", " ", src_title_clean).strip()
    src_keywords = {
        _norm_word(w)
        for w in src_title_clean.split()
        if len(_norm_word(w)) >= 4 and _norm_word(w) not in ACCENT_STOPWORDS
    }

    if use_llm and raw:
        llm_title = _try_llm_hook_title(raw, source_title=src_title_clean)
        if llm_title:
            return llm_title

    if not raw:
        if src_title_clean:
            cleaned_src, is_q_src = _clean_clause_text(src_title_clean)
            sw = _compress_to_word_limit(cleaned_src.split(), is_q_src)
            if len(sw) >= 4:
                return _sentence_case(" ".join(sw))
        return "Poin Penting yang Wajib Kamu Tahu"

    # Pisahkan kalimat/klausa secara cerdas (jangan gabungkan dua ucapan berbeda seperti jawaban + pertanyaan baru)
    raw_sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", raw) if s.strip()]
    candidates = []
    voc_start_re = re.compile(r"(?i)^(?:" + "|".join(VOCATIVE_WORDS) + r")(?:\s*[,.:]|\s+)")

    for i, sent in enumerate(raw_sentences):
        cleaned, is_q = _clean_clause_text(sent)
        words = cleaned.split()
        if words:
            candidates.append((i, words, is_q, sent))
        # Evaluasi sub-klausa jika kalimat panjang dipisahkan koma/titik koma
        if len(words) > 9:
            for sub in re.split(r"[,;—–]+", sent):
                sc, sq = _clean_clause_text(sub)
                sw = sc.split()
                if len(sw) >= 4:
                    candidates.append((i, sw, sq, sub))
        # Hanya gabungkan 2 kalimat pendek bila keduanya 1 alur pikiran (bukan pergantian penanya/sapaan)
        if 2 <= len(words) < 4 and i + 1 < len(raw_sentences):
            nxt_raw = raw_sentences[i + 1]
            if not voc_start_re.match(nxt_raw) and not is_q and "?" not in nxt_raw:
                nxt_clean, nxt_q = _clean_clause_text(nxt_raw)
                merged = _strip_edge_fillers(words + nxt_clean.split())
                if 4 <= len(merged) <= 12:
                    candidates.append((i, merged, nxt_q, sent + " " + nxt_raw))

    def score_cand(cand):
        idx, words, is_q, orig = cand
        trimmed = _compress_to_word_limit(words, is_q)
        n = len(trimmed)
        if n == 0:
            return -999.0
        low_words = [_norm_word(w) for w in trimmed]
        content = [w for w in low_words if w and w not in ACCENT_STOPWORDS and w not in FILLER_WORDS]
        low_str = " ".join(low_words)

        sc = 0.0
        if 4 <= n <= 8:
            sc += 7.0
        elif n == 3:
            sc += 1.0
        elif n < 3:
            sc -= 6.0
        else:
            sc += 3.0

        if len(content) >= 3:
            sc += 4.0
        elif len(content) == 2:
            sc += 1.5
        else:
            sc -= 8.0

        if is_q and n >= 4:
            sc += 4.0
        if re.search(r"\b\d+(?:-\d+)?\b", low_str):
            sc += 3.5
        sc += 2.2 * sum(1 for kw in TITLE_KEYWORDS if kw in low_words or (" " in kw and kw in low_str))
        sc += 2.0 * sum(1 for kw in IMPACT_WORDS if kw in low_words)
        if src_keywords:
            sc += 2.0 * sum(1 for w in content if w in src_keywords)
        if low_words[0] in DANGLING_START_WORDS:
            sc -= 3.0
        if low_words[-1] in DANGLING_END_WORDS:
            sc -= 4.0
        if re.search(r"(?i)\b(?:takut lupa|apa tadi|nah jadi gini|anu)\b", orig):
            sc -= 4.0
        sc -= 0.1 * idx
        return sc

    best_title = ""
    if candidates:
        best = max(candidates, key=score_cand)
        best_score = score_cand(best)
        if best_score > 0:
            words = _compress_to_word_limit(best[1], best[2])
            is_q = best[2] and (len(words) > 0 and ("?" in best[1][-1] or words[-1].endswith("?") or best[2]))
            content = [w for w in words if _norm_word(w) not in ACCENT_STOPWORDS and _norm_word(w) not in FILLER_WORDS]
            if len(words) >= 4 and len(content) >= 2:
                title = " ".join(words).strip(" ,.;:-")
                if is_q:
                    title = title.rstrip(".!,;:?") + "?"
                else:
                    title = title.rstrip(",.;:-")
                best_title = _sentence_case(title)

    # Fallback 1: gunakan konteks source_title bila transkrip penuh filler
    if not best_title and src_title_clean:
        sc_src, sq_src = _clean_clause_text(src_title_clean)
        sw = _compress_to_word_limit(sc_src.split(), sq_src)
        if len(sw) >= 4:
            best_title = _sentence_case(" ".join(sw))

    # Fallback 2: gabungkan kata bermakna dari seluruh teks bila cukup kuat
    if not best_title:
        full_clean, full_q = _clean_clause_text(raw)
        fw = _compress_to_word_limit(full_clean.split(), full_q)
        content = [w for w in fw if _norm_word(w) not in ACCENT_STOPWORDS and _norm_word(w) not in FILLER_WORDS]
        if len(fw) >= 4 and len(content) >= 2:
            t = " ".join(fw).strip(" ,.;:-")
            if full_q and not t.endswith("?"):
                t = t.rstrip(".!,;:") + "?"
            best_title = _sentence_case(t)
        elif content and re.search(r"\d", " ".join(fw)):
            best_title = _sentence_case(f"Fakta penting soal {' '.join(fw)}")

    return best_title or "Poin Penting yang Wajib Kamu Tahu"


make_clip_title = make_hook_title


def _title_is_fragment(title: str) -> bool:
    t = (title or "").strip()
    if not t:
        return True
    # Jika user menandai aksen dengan *...*, jangan pernah timpa
    if "*" in t:
        return False
    # Jika judul masih mengandung tag non-ucapan seperti [Tertawa] atau simbol nada
    if strip_non_speech_tags(t) != re.sub(r"\s+", " ", t).strip():
        return True
    words = [w for w in t.split() if w.strip()]
    if len(words) <= 3:
        return True
    content = [w for w in words if _norm_word(w) not in FILLER_WORDS and _norm_word(w) not in ACCENT_STOPWORDS]
    if len(content) <= 1:
        return True
    # Deteksi potongan transkrip mentah / filler pembuka / rentang angka terbalik yang lolos
    if re.search(r"(?i)(?:^|\b)(?:e+\s+aku|aku\s+takut\s+lupa|apa\s+tadi|nah\s+jadi\s+gini|dok,|terus\s+hanya|kayak\s+gitu)(?:\b|$)", t):
        return True
    m_rev = re.search(r"(?i)\b(\d+)\s*(?:sampai|sampe|hingga)\s*(\d+)\b", t)
    if m_rev and int(m_rev.group(1)) > int(m_rev.group(2)):
        return True
    if _norm_word(words[0]) in {"e", "ee", "eh", "em", "hmm", "anu", "nah"}:
        return True
    return False


def select_accent_indices(words: list[str]) -> set[int]:
    """Pilih indeks kata poin inti untuk warna aksen secara cerdas (tanpa stopword & tidak acak)."""
    n = len(words)
    if n == 0:
        return set()
    if n == 1:
        return {0}

    norms = [_norm_word(w) for w in words]
    is_stop = [not nm or nm in ACCENT_STOPWORDS for nm in norms]
    content_indices = [i for i in range(n) if not is_stop[i]]
    if not content_indices:
        return {n - 1}

    # Batas ideal: ~35-55% kata, tidak pernah seluruh judul
    max_accent = max(1, min(n - 1, int(math.ceil(n * 0.52))))
    target_min = min(max_accent, max(2, int(round(n * 0.35))))

    # Bentuk segmen (span) kata konten yang berurutan tanpa disela stopword
    spans: list[list[int]] = []
    cur: list[int] = []
    for i in range(n):
        if not is_stop[i]:
            cur.append(i)
        else:
            if cur:
                spans.append(cur)
                cur = []
    if cur:
        spans.append(cur)

    def word_weight(i: int) -> float:
        nm = norms[i]
        raw = words[i]
        w = 1.0
        if re.search(r"\d", raw):
            w += 4.5
        if nm in QUANT_WORDS:
            w += 3.5
        if nm in IMPACT_WORDS:
            w += 3.5
        if nm in TITLE_KEYWORDS:
            w += 1.5
        # Preferensi frasa klimaks di paruh akhir judul
        pos = i / max(1.0, float(n - 1))
        if pos >= 0.5:
            w += 1.8 + 0.8 * pos
        elif i == 0:
            w -= 0.4
        return w

    # Evaluasi kandidat sub-span 1..3 kata yang solid (tidak pernah mengandung stopword)
    cand_spans: list[tuple[float, list[int]]] = []
    for sp in spans:
        L = len(sp)
        for a in range(L):
            for b in range(a + 1, min(L, a + 3) + 1):
                sub = sp[a:b]
                if len(sub) > max_accent:
                    continue
                avg_w = sum(word_weight(i) for i in sub) / float(len(sub))
                # Bonus frasa berangka/kuantifier + kata benda ("16 GR PROTEIN", "RIBUAN POLISI")
                has_num_or_quant = any(re.search(r"\d", words[i]) or norms[i] in QUANT_WORDS for i in sub)
                has_impact = any(norms[i] in IMPACT_WORDS for i in sub)
                bonus = 0.0
                if has_num_or_quant and len(sub) >= 2:
                    bonus += 3.0
                if has_impact:
                    bonus += 1.5
                if len(sub) == 2:
                    bonus += 1.2
                elif len(sub) == 3 and has_num_or_quant:
                    bonus += 1.5
                if sub[-1] >= n - 2:
                    bonus += 1.5
                cand_spans.append((avg_w + bonus, sub))

    cand_spans.sort(key=lambda x: (x[0], len(x[1]), x[1][-1]), reverse=True)

    selected: set[int] = set()
    for _sc, sub in cand_spans:
        if any(i in selected for i in sub):
            continue
        if len(selected) + len(sub) <= max_accent:
            selected.update(sub)
            if len(selected) >= target_min:
                # Jika sudah punya minimal target dan masih muat 1 span kuat non-overlapping di paruh akhir, boleh tambah 1
                if len(selected) >= max_accent:
                    break
        if len(selected) >= max_accent:
            break

    if not selected:
        best_idx = max(content_indices, key=word_weight)
        selected.add(best_idx)

    return selected


def parse_title_emphasis(title: str) -> list[tuple[str, bool]]:
    """
    Parse judul menjadi daftar pasangan (word, is_accent).
    - Jika mengandung tanda *...*, hilangkan * dan sorot tepat kata di dalam *...*.
    - Jika tidak, pilih kata poin inti otomatis melalui select_accent_indices().
    """
    raw = re.sub(r"\s+", " ", (title or "").strip())
    if not raw:
        return []

    if re.search(r"\*[^*]+\*", raw):
        tokens: list[tuple[str, bool]] = []
        pos = 0
        for m in re.finditer(r"\*([^*]+)\*", raw):
            before = raw[pos : m.start()]
            # Tangani tanda baca yang menempel sebelum/sesudah *...*
            for w in before.split():
                clean_w = w.replace("*", "").strip()
                if clean_w:
                    tokens.append((clean_w, False))
            inside = m.group(1)
            for w in inside.split():
                clean_w = w.replace("*", "").strip()
                if clean_w:
                    tokens.append((clean_w, True))
            pos = m.end()
        after = raw[pos:]
        for w in after.split():
            clean_w = w.replace("*", "").strip()
            if clean_w:
                tokens.append((clean_w, False))
        # Gabungkan tanda baca tunggal (mis. "," "." "?" "!") yang terpisah akibat *KATA*, ke kata sebelumnya
        merged: list[tuple[str, bool]] = []
        for word, acc in tokens:
            if merged and re.fullmatch(r"[,.;:!?]+", word):
                prev_w, prev_acc = merged[-1]
                merged[-1] = (prev_w + word, prev_acc)
            else:
                merged.append((word, acc))
        return merged

    words = [w.replace("*", "").strip() for w in raw.split() if w.replace("*", "").strip()]
    accent_set = select_accent_indices(words)
    return [(w, i in accent_set) for i, w in enumerate(words)]


def parse_hex_rgb(hex_color: str, default: tuple[int, int, int] = (4, 120, 87)) -> tuple[int, int, int]:
    h = re.sub(r"[^0-9a-fA-F]", "", str(hex_color or ""))
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) != 6:
        return default
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def render_color_frame_layer(width: int, height: int, frame_color: str = DEFAULT_FRAME_COLOR) -> Image.Image:
    """
    Render layer RGBA bingkai warna & gradasi bawah halus (100% TANPA TEKS, TANPA LABEL, TANPA BADGE).
    - Gradasi bawah: mulai y=H dengan alpha ~225, melandai ease-out hingga alpha 0 di ~45% tinggi dari bawah.
    - Tint tepi kiri, kanan, atas: alpha ~44 di tepi luar memudar halus ke 0 dalam ~5% lebar/tinggi.
    """
    r, g, b = parse_hex_rgb(frame_color, (4, 120, 87))
    alpha = np.zeros((height, width), dtype=np.float32)

    # 1. Gradasi bawah ease-out (45% tinggi dari bawah)
    grad_h = max(1, int(round(height * 0.45)))
    y_start = height - grad_h
    u = np.linspace(1.0, 0.0, grad_h, dtype=np.float32)  # 1 di atas gradasi -> 0 di paling bawah
    bottom_curve = 225.0 * ((1.0 - u) ** 1.85)
    alpha[y_start:height, :] = np.maximum(alpha[y_start:height, :], bottom_curve[:, None])

    # 2. Bingkai / tint tepi lembut di kiri, kanan, atas (alpha ~44 -> 0 dalam ~5%)
    edge_alpha = 44.0
    edge_x = max(4, int(round(width * 0.05)))
    edge_y = max(4, int(round(height * 0.05)))

    dx = np.linspace(0.0, 1.0, edge_x, dtype=np.float32)
    side_curve = edge_alpha * ((1.0 - dx) ** 1.65)
    alpha[:, :edge_x] = np.maximum(alpha[:, :edge_x], side_curve[None, :])
    alpha[:, width - edge_x :] = np.maximum(alpha[:, width - edge_x :], side_curve[::-1][None, :])

    dy = np.linspace(0.0, 1.0, edge_y, dtype=np.float32)
    top_curve = edge_alpha * ((1.0 - dy) ** 1.65)
    alpha[:edge_y, :] = np.maximum(alpha[:edge_y, :], top_curve[:, None])

    rgba = np.zeros((height, width, 4), dtype=np.uint8)
    rgba[:, :, 0] = r
    rgba[:, :, 1] = g
    rgba[:, :, 2] = b
    rgba[:, :, 3] = np.clip(np.rint(alpha), 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def _draw_quote_badge(badge_size: int, radius: int, bg_rgb: tuple[int, int, int], icon_rgb: tuple[int, int, int] = (17, 17, 17)) -> Image.Image:
    """Gambar kotak badge rounded dengan ikon tanda kutip ganda vektor simetris (4x supersampling)."""
    ss = 4
    S = badge_size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([0, 0, S - 1, S - 1], radius=radius * ss, fill=(*bg_rgb, 255))

    # Dua tanda kutip pembuka modern tebal yang simetris di tengah badge
    fill_c = (*icon_rgb, 255)
    # Posisi dua koma kutip berdampingan
    for cx_ratio in (0.355, 0.655):
        cx = S * cx_ratio
        cy = S * 0.59
        rad = S * 0.115
        # Kepala lingkaran bawah
        draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=fill_c)
        # Ekor melengkung elegan ke kanan atas
        tail_poly = [
            (cx - rad * 0.96, cy - rad * 0.05),
            (cx - rad * 0.88, cy - rad * 1.15),
            (cx - rad * 0.35, cy - rad * 2.05),
            (cx + rad * 0.45, cy - rad * 2.45),
            (cx + rad * 0.68, cy - rad * 1.78),
            (cx + rad * 0.12, cy - rad * 1.38),
            (cx - rad * 0.10, cy - rad * 0.72),
            (cx + rad * 0.78, cy - rad * 0.48),
        ]
        draw.polygon(tail_poly, fill=fill_c)

    return img.resize((badge_size, badge_size), Image.Resampling.LANCZOS)


def _wrap_tokens_to_lines(
    tokens: list[tuple[str, bool]],
    font: ImageFont.FreeTypeFont,
    max_width: float,
    max_lines: int = 3,
    uppercase: bool = False,
) -> tuple[list[list[tuple[str, bool]]], bool]:
    """Bungkus token ke baris berdasarkan lebar piksel asli. Return (lines, fits_all)."""
    if not tokens:
        return [], True
    dummy = ImageDraw.Draw(Image.new("RGBA", (4, 4)))
    space_w = dummy.textlength(" ", font=font)

    def disp(w: str) -> str:
        return w.upper() if uppercase else w

    prepared = [(disp(w), acc) for w, acc in tokens]
    # Cek apakah ada satu kata yang lebih lebar dari max_width
    for w, _ in prepared:
        if dummy.textlength(w, font=font) > max_width:
            return [], False

    lines: list[list[tuple[str, bool]]] = []
    cur: list[tuple[str, bool]] = []
    cur_w = 0.0
    for item in prepared:
        ww = dummy.textlength(item[0], font=font)
        add_w = ww if not cur else (space_w + ww)
        if cur and cur_w + add_w > max_width:
            lines.append(cur)
            cur = [item]
            cur_w = ww
        else:
            cur.append(item)
            cur_w += add_w
    if cur:
        lines.append(cur)

    if len(lines) > max_lines:
        return lines, False

    # Seimbangkan baris terakhir jika hanya 1 kata pendek sementara baris sebelumnya panjang
    if len(lines) >= 2 and len(lines[-1]) == 1 and len(lines[-2]) >= 3:
        moved = lines[-2][-1]
        cand_last = [moved] + lines[-1]
        cand_prev = lines[-2][:-1]
        last_w = sum(dummy.textlength(x[0], font=font) for x in cand_last) + space_w * (len(cand_last) - 1)
        prev_w = sum(dummy.textlength(x[0], font=font) for x in cand_prev) + space_w * (len(cand_prev) - 1)
        if last_w <= max_width and prev_w <= max_width:
            lines[-2] = cand_prev
            lines[-1] = cand_last

    return lines, True


def render_title_overlay_layer(
    width: int,
    height: int,
    title: str,
    title_format: str = DEFAULT_TITLE_FORMAT,
    bg_color: str = DEFAULT_TITLE_BG_COLOR,
    text_color: str = DEFAULT_TITLE_TEXT_COLOR,
    accent_color: str | None = None,
    title_size: str = DEFAULT_TITLE_SIZE,
) -> tuple[Image.Image, dict]:
    """
    Render layer RGBA judul berkualitas tinggi menggunakan Pillow + font TTF di engine/fonts.
    Mendukung: "bottom_white_card", "top_quote", "none" dan title_size: "small" | "medium" | "large".
    """
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    fmt = title_format if title_format in VALID_TITLE_FORMATS else DEFAULT_TITLE_FORMAT
    size_key = str(title_size or DEFAULT_TITLE_SIZE).strip().lower()
    if size_key not in VALID_TITLE_SIZES:
        size_key = DEFAULT_TITLE_SIZE
    size_mult = TITLE_SIZE_SCALE[size_key]
    box_mult = {"small": 0.86, "medium": 1.0, "large": 1.14}[size_key]
    metrics = {
        "titleFormat": fmt,
        "titleSize": size_key,
        "bottomOccupiedPx": 0,
        "topOccupiedPx": 0,
        "lineCount": 0,
        "fontSize": 0,
    }
    clean_raw = (title or "").strip()
    if fmt == "none" or not clean_raw:
        return img, metrics

    tokens = parse_title_emphasis(clean_raw)
    if not tokens:
        return img, metrics

    s = min(width / 720.0, height / 1280.0)
    bg_rgb = parse_hex_rgb(bg_color, (255, 255, 255))
    text_rgb = parse_hex_rgb(text_color, (17, 17, 17))
    default_acc = DEFAULT_ACCENT_COLORS.get(fmt, "#C81E1E")
    acc_rgb = parse_hex_rgb(accent_color or default_acc, parse_hex_rgb(default_acc, (200, 30, 30)))

    if fmt == "bottom_white_card":
        margin_x = max(16, int(round(width * 0.035)))
        margin_bottom = max(20, int(round(height * 0.04)))
        card_w = width - 2 * margin_x
        radius = max(10, int(round(22 * s)))
        pad_x = max(14, int(round(26 * s)))
        pad_y = max(10, int(round(24 * s * box_mult)))
        max_text_w = card_w - 2 * pad_x
        max_card_h_ratio = {"small": 0.25, "medium": 0.28, "large": 0.34}[size_key]
        max_card_h = int(round(height * max_card_h_ratio))

        max_fs = max(20, int(round(56 * s * size_mult)))
        min_fs = max(14, int(round(22 * s * min(1.0, size_mult))))
        chosen_font = None
        chosen_lines: list[list[tuple[str, bool]]] = []
        chosen_fs = min_fs
        chosen_line_h = 0
        chosen_line_gap = 0

        for fs in range(max_fs, min_fs - 1, -2):
            font = load_font(ANTON_FONT_CANDIDATES, fs)
            lines, fits = _wrap_tokens_to_lines(tokens, font, max_text_w, max_lines=3, uppercase=True)
            if not fits or not lines:
                continue
            bbox = font.getbbox("AGJPK")
            glyph_h = max(fs, bbox[3] - bbox[1])
            line_gap = max(6, int(round(fs * 0.16)))
            total_text_h = len(lines) * glyph_h + (len(lines) - 1) * line_gap
            card_h = total_text_h + 2 * pad_y
            if card_h <= max_card_h:
                chosen_font = font
                chosen_lines = lines
                chosen_fs = fs
                chosen_line_h = glyph_h
                chosen_line_gap = line_gap
                break

        if chosen_font is None:
            chosen_font = load_font(ANTON_FONT_CANDIDATES, min_fs)
            chosen_lines, _ = _wrap_tokens_to_lines(tokens, chosen_font, max_text_w, max_lines=3, uppercase=True)
            if not chosen_lines:
                chosen_lines = [[(w.upper(), acc) for w, acc in tokens[:9]]]
            chosen_lines = chosen_lines[:3]
            bbox = chosen_font.getbbox("AGJPK")
            chosen_line_h = max(min_fs, bbox[3] - bbox[1])
            chosen_line_gap = max(4, int(round(min_fs * 0.16)))
            chosen_fs = min_fs

        total_text_h = len(chosen_lines) * chosen_line_h + (len(chosen_lines) - 1) * chosen_line_gap
        card_h = total_text_h + 2 * pad_y
        card_x1 = margin_x
        card_y2 = height - margin_bottom
        card_y1 = max(int(height * 0.50), card_y2 - card_h)
        card_x2 = margin_x + card_w

        # Soft drop shadow di belakang kartu putih
        shadow_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        sdraw = ImageDraw.Draw(shadow_layer)
        sh_off_y = max(3, int(round(6 * s)))
        sdraw.rounded_rectangle(
            [card_x1, card_y1 + sh_off_y, card_x2, card_y2 + sh_off_y],
            radius=radius,
            fill=(0, 0, 0, 105),
        )
        shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=max(6, int(round(14 * s)))))
        img.alpha_composite(shadow_layer)

        # Kartu persegi panjang bersudut membulat
        draw = ImageDraw.Draw(img)
        draw.rounded_rectangle([card_x1, card_y1, card_x2, card_y2], radius=radius, fill=(*bg_rgb, 255))

        # Render teks kata per kata rata tengah dengan 2 warna (teks utama + aksen)
        space_w = draw.textlength(" ", font=chosen_font)
        ref_bbox = chosen_font.getbbox("AGJPK")
        top_offset = ref_bbox[1]
        cur_y = card_y1 + pad_y
        for line in chosen_lines:
            word_widths = [draw.textlength(w, font=chosen_font) for w, _ in line]
            line_w = sum(word_widths) + space_w * max(0, len(line) - 1)
            cur_x = card_x1 + pad_x + (max_text_w - line_w) / 2.0
            for (word, is_accent), ww in zip(line, word_widths):
                col = (*acc_rgb, 255) if is_accent else (*text_rgb, 255)
                draw.text((cur_x, cur_y - top_offset), word, font=chosen_font, fill=col)
                cur_x += ww + space_w
            cur_y += chosen_line_h + chosen_line_gap

        metrics["bottomOccupiedPx"] = height - card_y1
        metrics["lineCount"] = len(chosen_lines)
        metrics["fontSize"] = chosen_fs
        return img, metrics

    if fmt == "top_quote":
        margin_x = max(18, int(round(width * 0.06)))
        margin_top = max(24, int(round(height * 0.09)))
        margin_right = max(24, int(round(width * 0.08)))
        badge_size = max(30, int(round(66 * s * box_mult)))
        badge_radius = max(7, int(round(14 * s * box_mult)))
        badge_gap = max(7, int(round(14 * s * box_mult)))
        strip_radius = max(4, int(round(8 * s)))
        strip_pad_x = max(8, int(round(16 * s * box_mult)))
        strip_pad_y = max(4, int(round(8 * s * box_mult)))
        strip_gap = max(4, int(round(7 * s * box_mult)))
        max_text_w = max(120, width - margin_x - margin_right - 2 * strip_pad_x)
        max_top_y = int(round(height * 0.44))

        # Format Title/Sentence Case rapi (bukan ALL CAPS)
        plain_words = [w for w, _ in tokens]
        raw_joined = " ".join(plain_words)
        if raw_joined.isupper():
            raw_joined = _sentence_case(raw_joined)
            plain_words = raw_joined.split()
        else:
            plain_words = [
                (w[0].upper() + w[1:] if i == 0 and len(w) > 1 else (w.upper() if i == 0 else w))
                for i, w in enumerate(plain_words)
            ]
        quote_tokens = [(w, False) for w in plain_words]

        max_fs = max(18, int(round(36 * s * size_mult)))
        min_fs = max(14, int(round(20 * s * min(1.0, size_mult))))
        chosen_font = None
        chosen_lines: list[list[tuple[str, bool]]] = []
        chosen_fs = min_fs
        chosen_glyph_h = 0

        for fs in range(max_fs, min_fs - 1, -2):
            font = load_font(MONTSERRAT_EXTRABOLD_CANDIDATES, fs)
            lines, fits = _wrap_tokens_to_lines(quote_tokens, font, max_text_w, max_lines=3, uppercase=False)
            if fits and lines:
                bbox = font.getbbox("Agjp")
                glyph_h = max(fs, bbox[3] - bbox[1])
                total_h = margin_top + badge_size + badge_gap + len(lines) * (glyph_h + 2 * strip_pad_y) + max(0, len(lines) - 1) * strip_gap
                if total_h <= max_top_y:
                    chosen_font = font
                    chosen_lines = lines
                    chosen_fs = fs
                    chosen_glyph_h = glyph_h
                    break

        if chosen_font is None:
            chosen_font = load_font(MONTSERRAT_EXTRABOLD_CANDIDATES, min_fs)
            chosen_lines, _ = _wrap_tokens_to_lines(quote_tokens, chosen_font, max_text_w, max_lines=3, uppercase=False)
            if not chosen_lines:
                chosen_lines = [quote_tokens[:9]]
            chosen_lines = chosen_lines[:3]
            bbox = chosen_font.getbbox("Agjp")
            chosen_glyph_h = max(min_fs, bbox[3] - bbox[1])
            chosen_fs = min_fs

        # 1. Gambar drop shadow + badge kutip kuning di pojok kiri atas
        shadow_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        sdraw = ImageDraw.Draw(shadow_layer)
        sh_off = max(2, int(round(4 * s)))
        sdraw.rounded_rectangle(
            [margin_x, margin_top + sh_off, margin_x + badge_size, margin_top + badge_size + sh_off],
            radius=badge_radius,
            fill=(0, 0, 0, 85),
        )

        # Hitung posisi strip tiap baris terlebih dahulu untuk shadow + latar
        dummy = ImageDraw.Draw(img)
        cur_y = margin_top + badge_size + badge_gap
        strip_boxes = []
        for line in chosen_lines:
            line_text = " ".join(w for w, _ in line)
            tw = dummy.textlength(line_text, font=chosen_font)
            sw = int(round(tw + 2 * strip_pad_x))
            sh = int(round(chosen_glyph_h + 2 * strip_pad_y))
            box = (margin_x, cur_y, min(width - margin_right // 2, margin_x + sw), cur_y + sh)
            strip_boxes.append((box, line_text))
            sdraw.rounded_rectangle(
                [box[0], box[1] + sh_off, box[2], box[3] + sh_off],
                radius=strip_radius,
                fill=(0, 0, 0, 80),
            )
            cur_y += sh + strip_gap

        shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=max(4, int(round(9 * s)))))
        img.alpha_composite(shadow_layer)

        # Tempel badge kutip vektor supersampled
        badge_img = _draw_quote_badge(badge_size, badge_radius, acc_rgb, (17, 17, 17))
        img.alpha_composite(badge_img, dest=(margin_x, margin_top))

        # Gambar strip latar putih per baris + teks rata kiri
        draw = ImageDraw.Draw(img)
        ref_bbox = chosen_font.getbbox("Agjp")
        top_offset = ref_bbox[1]
        for box, line_text in strip_boxes:
            draw.rounded_rectangle(box, radius=strip_radius, fill=(*bg_rgb, 255))
            draw.text((box[0] + strip_pad_x, box[1] + strip_pad_y - top_offset), line_text, font=chosen_font, fill=(*text_rgb, 255))

        metrics["topOccupiedPx"] = cur_y
        metrics["lineCount"] = len(chosen_lines)
        metrics["fontSize"] = chosen_fs
        return img, metrics

    return img, metrics


def render_clip_overlay_png(
    out_path: Path | None,
    width: int,
    height: int,
    frame_enabled: bool = True,
    frame_color: str = DEFAULT_FRAME_COLOR,
    title: str = "",
    title_format: str = DEFAULT_TITLE_FORMAT,
    title_bg_color: str = DEFAULT_TITLE_BG_COLOR,
    title_text_color: str = DEFAULT_TITLE_TEXT_COLOR,
    title_accent_color: str | None = None,
    title_size: str = DEFAULT_TITLE_SIZE,
) -> tuple[Image.Image, dict]:
    """
    Komposit layer bingkai warna (belakang, tanpa teks) + layer judul (depan) menjadi satu RGBA PNG.
    """
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    if frame_enabled:
        frame_img = render_color_frame_layer(width, height, frame_color=frame_color)
        canvas.alpha_composite(frame_img)

    title_img, metrics = render_title_overlay_layer(
        width=width,
        height=height,
        title=title,
        title_format=title_format,
        bg_color=title_bg_color,
        text_color=title_text_color,
        accent_color=title_accent_color,
        title_size=title_size,
    )
    canvas.alpha_composite(title_img)

    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        canvas.save(str(out_path), format="PNG")
    return canvas, metrics


def generate_clip_thumbnail(
    source_path: Path,
    thumb_path: Path,
    start_sec: float,
    end_sec: float,
    out_w: int,
    out_h: int,
    face_focus: str = "auto",
    shots: list | None = None,
    frame_enabled: bool = True,
    frame_color: str = DEFAULT_FRAME_COLOR,
    preferred_rel_t: float | None = None,
) -> bool:
    """Buat thumbnail JPG (frame terbaik + bingkai warna jika aktif, tanpa teks tambahan pada bingkai)."""
    if cv2 is None:
        dur = max(0.5, end_sec - start_sec)
        ts = start_sec + (float(preferred_rel_t) if (preferred_rel_t is not None and 0.0 <= float(preferred_rel_t) <= dur) else dur * 0.25)
        try:
            proc = subprocess.run(
                ["ffmpeg", "-y", "-ss", f"{ts:.3f}", "-i", str(source_path), "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60,
            )
            if proc.returncode != 0 or not proc.stdout:
                return False
            pil_src = Image.open(io.BytesIO(proc.stdout)).convert("RGB")
            in_w, in_h = pil_src.size
            target_ar = out_w / float(max(1, out_h))
            in_ar = in_w / float(max(1, in_h))
            if in_ar > target_ar:
                cw = int(round(in_h * target_ar))
                x0 = max(0, (in_w - cw) // 2)
                cropped = pil_src.crop((x0, 0, x0 + cw, in_h)).resize((out_w, out_h), Image.Resampling.LANCZOS)
            else:
                ch = int(round(in_w / max(0.01, target_ar)))
                y0 = max(0, (in_h - ch) // 2)
                cropped = pil_src.crop((0, y0, in_w, y0 + ch)).resize((out_w, out_h), Image.Resampling.LANCZOS)
            if frame_enabled:
                frame_img = render_color_frame_layer(out_w, out_h, frame_color=frame_color)
                cropped = Image.alpha_composite(cropped.convert("RGBA"), frame_img).convert("RGB")
            thumb_path.parent.mkdir(parents=True, exist_ok=True)
            cropped.save(str(thumb_path), format="JPEG", quality=88)
            return True
        except Exception as e:
            log(f"Thumbnail fallback ffmpeg gagal: {e}")
            return False
    cap = cv2.VideoCapture(str(source_path))
    if not cap.isOpened():
        return False
    try:
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        dur = max(0.5, end_sec - start_sec)
        # Bila timestamp tertajam sudah dihitung saat plan_shots, cukup 1 seek (hemat ~4 detik/klip di AV1).
        if preferred_rel_t is not None and 0.0 <= float(preferred_rel_t) <= dur:
            sample_ts = [start_sec + float(preferred_rel_t)]
        else:
            sample_ts = [start_sec + dur * frac for frac in (0.18, 0.35, 0.55)]
        best_frame = None
        best_rel_t = 0.0
        best_sharpness = -1.0
        for ts in sample_ts:
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(ts * fps)))
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            if len(sample_ts) == 1:
                best_frame = frame
                best_rel_t = ts - start_sec
                break
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            sharp = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            if sharp > best_sharpness:
                best_sharpness = sharp
                best_frame = frame
                best_rel_t = ts - start_sec
        if best_frame is None:
            return False

        in_h, in_w = best_frame.shape[:2]
        rgb = cv2.cvtColor(best_frame, cv2.COLOR_BGR2RGB)
        pil_src = Image.fromarray(rgb)
        target_ar = out_w / float(max(1, out_h))
        in_ar = in_w / float(max(1, in_h))

        if face_focus == "blur_bg":
            # Background blur + foreground fit
            scale_bg = max(out_w / float(in_w), out_h / float(in_h))
            bw, bh = int(round(in_w * scale_bg)), int(round(in_h * scale_bg))
            bg = pil_src.resize((bw, bh), Image.Resampling.LANCZOS)
            bx, by = (bw - out_w) // 2, (bh - out_h) // 2
            bg = bg.crop((bx, by, bx + out_w, by + out_h)).filter(ImageFilter.GaussianBlur(radius=18))
            scale_fg = min(out_w / float(in_w), out_h / float(in_h))
            fw, fh = max(1, int(round(in_w * scale_fg))), max(1, int(round(in_h * scale_fg)))
            fg = pil_src.resize((fw, fh), Image.Resampling.LANCZOS)
            base_img = bg.convert("RGBA")
            base_img.paste(fg, ((out_w - fw) // 2, (out_h - fh) // 2))
        else:
            active_shot = None
            if shots:
                for sh in shots:
                    if float(sh.get("t0", 0.0)) <= best_rel_t <= float(sh.get("t1", dur)) + 0.1:
                        active_shot = sh
                        break
                if active_shot is None:
                    active_shot = shots[0]

            if active_shot and active_shot.get("layout") == "split_2":
                half_h = out_h // 2
                sp_h = in_h
                sp_w = int(round(in_h * out_w / float(max(1, half_h))))
                if sp_w > in_w:
                    sp_w = in_w
                    sp_h = int(round(in_w * half_h / float(max(1, out_w))))
                lx = _clamp_crop_x(active_shot["left_cx"], sp_w, in_w)
                rx = _clamp_crop_x(active_shot["right_cx"], sp_w, in_w)
                sy = max(0, (in_h - sp_h) // 2)
                top_crop = pil_src.crop((lx, sy, lx + sp_w, sy + sp_h)).resize((out_w, half_h), Image.Resampling.LANCZOS)
                bot_crop = pil_src.crop((rx, sy, rx + sp_w, sy + sp_h)).resize((out_w, out_h - half_h), Image.Resampling.LANCZOS)
                base_img = Image.new("RGBA", (out_w, out_h), (17, 17, 17, 255))
                base_img.paste(top_crop, (0, 0))
                base_img.paste(bot_crop, (0, half_h))
            elif in_ar > target_ar + 0.02:
                crop_w = max(2, min(in_w, int(round(in_h * target_ar))))
                cx = float(active_shot.get("cx", in_w / 2.0)) if active_shot else (in_w / 2.0)
                x = _clamp_crop_x(cx, crop_w, in_w)
                base_img = pil_src.crop((x, 0, x + crop_w, in_h)).resize((out_w, out_h), Image.Resampling.LANCZOS).convert("RGBA")
            elif in_ar < target_ar - 0.02:
                crop_h = max(2, min(in_h, int(round(in_w / target_ar))))
                y = max(0, (in_h - crop_h) // 2)
                base_img = pil_src.crop((0, y, in_w, y + crop_h)).resize((out_w, out_h), Image.Resampling.LANCZOS).convert("RGBA")
            else:
                base_img = pil_src.resize((out_w, out_h), Image.Resampling.LANCZOS).convert("RGBA")

        if frame_enabled:
            frame_layer = render_color_frame_layer(out_w, out_h, frame_color=frame_color)
            base_img.alpha_composite(frame_layer)

        thumb_path.parent.mkdir(parents=True, exist_ok=True)
        base_img.convert("RGB").save(str(thumb_path), format="JPEG", quality=92, optimize=True)
        return thumb_path.is_file()
    finally:
        cap.release()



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
    """Slice word-level timestamps into subtitle lines relative to clip start (menyimpan timing per kata, bersih dari tag non-ucapan)."""
    all_words = []
    for seg in segments:
        if seg["end"] <= start_sec or seg["start"] >= end_sec:
            continue
        if seg.get("words"):
            seg_words = _clean_word_items(seg["words"], word_key="word")
            for w in seg_words:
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
            clean_txt = strip_non_speech_tags(seg.get("text") or "")
            if clean_txt:
                all_words.extend(_split_words_proportional(clean_txt, s_start, s_end))

    all_words = _clean_word_items(all_words, word_key="word")
    lines = []
    buf = []

    def flush():
        if not buf:
            return
        line_text = strip_non_speech_tags(" ".join(x["word"] for x in buf))
        if not line_text:
            return
        lines.append({
            "start": round(buf[0]["start"], 2),
            "end": round(max(buf[0]["start"] + 0.3, buf[-1]["end"]), 2),
            "text": line_text,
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
    - Otomatis menghapus tag non-ucapan ([Tertawa], [Musik], (tertawa), simbol nada, dll) dan membuang baris kosong.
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
            for w in _clean_word_items(seg["words"], word_key="word"):
                twords.append({
                    "start": float(w["start"]) - clip_start,
                    "end": float(w["end"]) - clip_start,
                    "word": w["word"],
                })
        else:
            clean_seg = strip_non_speech_tags(seg.get("text", ""))
            if clean_seg:
                twords.extend(_split_words_proportional(clean_seg, float(seg["start"]) - clip_start, float(seg["end"]) - clip_start))
    twords = _clean_word_items(twords, word_key="word")
    twords.sort(key=lambda w: w["start"])

    out = []
    for s in subtitles or []:
        txt = strip_non_speech_tags(s.get("text") or "")
        if not txt:
            continue
        st = max(0.0, float(s.get("start", 0.0)))
        en = min(clip_dur, float(s.get("end", st + 1.0)))
        if en <= st:
            en = min(clip_dur, st + 0.6)
        words = None
        sw = s.get("words")
        if sw:
            cleaned_sw = _clean_word_items(sw, word_key="word")
            if cleaned_sw and _norm_text(" ".join(w.get("word", "") for w in cleaned_sw)) == _norm_text(txt):
                words = [{
                    "start": max(st, min(en, float(w.get("start", st)))),
                    "end": max(st, min(en, float(w.get("end", en)))),
                    "word": w.get("word", ""),
                } for w in cleaned_sw if (w.get("word") or "").strip()]
        if not words and twords:
            cand = [w for w in twords if (w["start"] + w["end"]) / 2.0 >= st - 0.15 and (w["start"] + w["end"]) / 2.0 <= en + 0.15]
            if cand and _norm_text(" ".join(w["word"] for w in cand)) == _norm_text(txt):
                words = [{"start": max(st, w["start"]), "end": min(en, max(w["end"], w["start"] + 0.05)), "word": w["word"]} for w in cand]
        if not words:
            words = _split_words_proportional(txt, st, en)
        words = _clean_word_items(words, word_key="word")
        for w in words:
            out.append(w)
    out = _clean_word_items(out, word_key="word")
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
    # Seimbangkan grup 1 kata yang menggantung setelah grup 3-4 kata bila jedanya rapat -> jadi 2-4 kata/baris
    for i in range(1, len(groups)):
        if len(groups[i]) == 1 and len(groups[i - 1]) >= 3:
            gap = groups[i][0]["start"] - groups[i - 1][-1]["end"]
            if gap <= 0.45 and not re.search(r"[.!?]$", groups[i - 1][-1]["word"]):
                moved = groups[i - 1].pop()
                groups[i].insert(0, moved)
    return groups


def _parse_bool_flag(val, default: bool = True) -> bool:
    if val is None:
        return default
    if isinstance(val, bool):
        return val
    s = str(val).strip().lower()
    if s in ("1", "true", "yes", "on"):
        return True
    if s in ("0", "false", "no", "off"):
        return False
    return default


def compress_transcript_for_ai(segments: list, max_chars: int = 24000) -> str:
    """
    Bersihkan transkrip dari tag non-ucapan ([Tertawa], [Musik], dll.) dan kompres
    menjadi baris segmen ber-timestamp ringkas '[12-28s] teks...' yang hemat token
    dan tidak melebihi batas karakter aman max_chars.
    """
    clean_segs = sanitize_transcript_segments(segments or [])
    if not clean_segs:
        return ""

    max_chars = max(200, int(max_chars or 24000))
    lines: list[str] = []
    cur_start: float | None = None
    cur_end: float = 0.0
    cur_texts: list[str] = []
    cur_len = 0

    def flush():
        nonlocal cur_start, cur_end, cur_texts, cur_len
        if cur_start is None or not cur_texts:
            return
        body = re.sub(r"\s+", " ", " ".join(cur_texts)).strip()
        if body:
            s_i = max(0, int(round(cur_start)))
            e_i = max(s_i, int(round(cur_end)))
            lines.append(f"[{s_i}-{e_i}s] {body}")
        cur_start = None
        cur_end = 0.0
        cur_texts = []
        cur_len = 0

    for seg in clean_segs:
        txt = strip_non_speech_tags(seg.get("text") or "")
        if not txt:
            continue
        st = max(0.0, float(seg.get("start", 0.0)))
        en = max(st, float(seg.get("end", st)))
        if cur_start is None:
            cur_start = st
            cur_end = en
            cur_texts = [txt]
            cur_len = len(txt)
            continue
        gap = st - cur_end
        new_span = en - cur_start
        if gap > 2.0 or new_span > 18.0 or (cur_len + 1 + len(txt)) > 240:
            flush()
            cur_start = st
            cur_end = en
            cur_texts = [txt]
            cur_len = len(txt)
        else:
            cur_end = max(cur_end, en)
            cur_texts.append(txt)
            cur_len += 1 + len(txt)
    flush()

    if not lines:
        return ""

    full = "\n".join(lines)
    if len(full) <= max_chars:
        return full

    # Sampel merata di sepanjang timeline video agar bagian awal-tengah-akhir tetap terwakili
    selected_indices: list[int] = []
    n = len(lines)
    avg_len = max(1.0, len(full) / float(n))
    est_keep = max(1, min(n, int(max_chars / avg_len)))
    if est_keep >= n:
        selected_indices = list(range(n))
    elif est_keep == 1:
        selected_indices = [0]
    else:
        step = (n - 1) / float(est_keep - 1)
        seen = set()
        for k in range(est_keep):
            idx = min(n - 1, int(round(k * step)))
            if idx not in seen:
                seen.add(idx)
                selected_indices.append(idx)

    out_lines: list[str] = []
    total = 0
    for idx in selected_indices:
        ln = lines[idx]
        add = len(ln) + (1 if out_lines else 0)
        if total + add > max_chars:
            rem = max_chars - total - (1 if out_lines else 0)
            if rem >= 24:
                out_lines.append(ln[: rem - 3].rstrip() + "...")
            break
        out_lines.append(ln)
        total += add

    return "\n".join(out_lines)[:max_chars]


def _parse_gemini_json(raw_text: str):
    """Parse JSON dari respons Gemini secara aman, termasuk membersihkan markdown code fence."""
    s = (raw_text or "").strip()
    if not s:
        return None
    # Bersihkan markdown fence ```json ... ``` atau ``` ... ```
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", s, flags=re.IGNORECASE)
    if fence:
        s = fence.group(1).strip()
    try:
        return json.loads(s)
    except Exception:
        pass
    # Coba ambil blok JSON terluar { ... } atau [ ... ]
    for open_ch, close_ch in (("{", "}"), ("[", "]")):
        i0 = s.find(open_ch)
        i1 = s.rfind(close_ch)
        if i0 != -1 and i1 > i0:
            try:
                return json.loads(s[i0 : i1 + 1])
            except Exception:
                continue
    return None


def _clean_ai_title(raw_title: str) -> str:
    """Bersihkan tag non-ucapan dan tanda kutip pembungkus pada judul AI sambil menjaga *kata aksen*."""
    s = strip_non_speech_tags(raw_title or "")
    s = re.sub(r"\s+", " ", s).strip()
    s = s.strip(" \"'“”‘’")
    # Jika jumlah tanda * ganjil (rusak), hapus * agar tidak tampil mentah
    if s.count("*") % 2 != 0:
        s = s.replace("*", "")
    s = re.sub(r"\*\s+\*", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _slugify_niche_id(raw) -> str:
    s = re.sub(r"[^a-z0-9_-]+", "_", str(raw or "").strip().lower()).strip("_-")[:32]
    return s


def normalize_active_niches(raw_niches=None) -> list[dict]:
    """Normalisasi daftar niche aktif [{id, label}], selalu pastikan 'umum' tersedia."""
    if not isinstance(raw_niches, (list, tuple)) or len(raw_niches) == 0:
        return [dict(n) for n in DEFAULT_MUSIC_NICHES]

    built_in_labels = {n["id"]: n["label"] for n in DEFAULT_MUSIC_NICHES}
    out = []
    seen = set()
    for item in raw_niches:
        if isinstance(item, str):
            nid = _slugify_niche_id(item)
            label = built_in_labels.get(nid, item.strip() or nid)
        elif isinstance(item, dict):
            nid = _slugify_niche_id(item.get("id") or item.get("label"))
            label = re.sub(r"\s+", " ", str(item.get("label") or "")).strip()[:60] or built_in_labels.get(nid, nid)
        else:
            continue
        if not nid or nid in seen:
            continue
        seen.add(nid)
        out.append({"id": nid, "label": label})

    if "umum" not in seen:
        out.insert(0, {"id": "umum", "label": "Umum / Default"})
    return out


def _score_keywords_in_text(text_low: str, word_set: set[str], keywords: tuple[str, ...] | list[str]) -> float:
    score = 0.0
    for kw in keywords:
        k = (kw or "").strip().lower()
        if not k:
            continue
        if " " in k or "-" in k:
            if k in text_low:
                score += 1.5
        else:
            if k in word_set:
                score += 1.0
    return score


def classify_niche_local(
    text: str,
    title: str = "",
    source_title: str = "",
    active_niches: list | None = None,
) -> str:
    """Klasifikasi niche lokal berbasis kata kunci (fallback jika mode lokal / Gemini tidak mengembalikan niche)."""
    niches = normalize_active_niches(active_niches)
    active_ids = [n["id"] for n in niches]
    fallback_id = "umum" if "umum" in active_ids else active_ids[0]

    clean_title = strip_non_speech_tags(title or "").replace("*", " ").lower()
    clean_text = strip_non_speech_tags(text or "").lower()
    clean_src = strip_non_speech_tags(source_title or "").lower()

    if not (clean_title or clean_text or clean_src):
        return fallback_id

    title_words = set(re.findall(r"[a-z0-9]+", clean_title))
    text_words = set(re.findall(r"[a-z0-9]+", clean_text))
    src_words = set(re.findall(r"[a-z0-9]+", clean_src))

    best_id = fallback_id
    best_score = 0.0

    for n in niches:
        nid = n["id"]
        if nid == "umum":
            continue
        kws = list(NICHE_KEYWORDS.get(nid, ()))
        if not kws:
            # Niche kustom: pakai token dari id & label
            extra = re.findall(r"[a-z0-9]{3,}", f"{nid} {n.get('label', '')}".lower())
            kws = [w for w in dict.fromkeys(extra) if w not in ACCENT_STOPWORDS]
        if not kws:
            continue

        sc = (
            2.5 * _score_keywords_in_text(clean_title, title_words, kws)
            + 1.5 * _score_keywords_in_text(clean_text, text_words, kws)
            + 0.6 * _score_keywords_in_text(clean_src, src_words, kws)
        )
        if sc > best_score:
            best_score = sc
            best_id = nid

    return best_id if best_score >= 1.0 else fallback_id


def _resolve_highlight_niche(
    raw_niche,
    text: str,
    title: str = "",
    source_title: str = "",
    active_niches: list | None = None,
) -> str:
    niches = normalize_active_niches(active_niches)
    by_id = {n["id"]: n["id"] for n in niches}
    by_label = {re.sub(r"\s+", " ", n["label"]).strip().lower(): n["id"] for n in niches}

    if raw_niche is not None:
        raw_str = str(raw_niche).strip().lower()
        if raw_str in by_id:
            return by_id[raw_str]
        slug = _slugify_niche_id(raw_str)
        if slug in by_id:
            return by_id[slug]
        if raw_str in by_label:
            return by_label[raw_str]

    return classify_niche_local(text=text, title=title, source_title=source_title, active_niches=niches)


def _validate_gemini_highlights(
    raw_items,
    clean_segments: list,
    video_duration: float,
    focus_topics: str = "",
    max_highlights: int = 6,
    source_title: str = "",
    active_niches: list | None = None,
) -> list:
    """Validasi ketat output highlight Gemini: clamp waktu, durasi >=8d, filter overlap >65%, rakit subtitle bersih."""
    if not isinstance(raw_items, list) or not raw_items:
        return []
    dur_limit = max(0.0, float(video_duration or 0.0))
    if dur_limit < 8.0:
        return []

    topics = [t.strip().lower() for t in re.split(r"[,;\n]+", focus_topics or "") if t.strip()]
    max_h = max(1, int(max_highlights or 6))

    candidates = []
    for idx, item in enumerate(raw_items):
        if not isinstance(item, dict):
            continue
        try:
            start_s = float(item.get("startSec"))
            end_s = float(item.get("endSec"))
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(start_s) and math.isfinite(end_s)):
            continue

        start_s = max(0.0, min(dur_limit, start_s))
        end_s = max(0.0, min(dur_limit, end_s))
        clip_dur = end_s - start_s
        if clip_dur < 8.0 or clip_dur > dur_limit + 1e-3:
            continue

        try:
            raw_score = float(item.get("score", 82))
            if not math.isfinite(raw_score):
                raw_score = 82.0
        except (TypeError, ValueError):
            raw_score = 82.0
        score = int(round(max(0.0, min(100.0, raw_score))))

        excerpt_segs = [
            sg for sg in clean_segments
            if float(sg.get("end", 0.0)) > start_s and float(sg.get("start", 0.0)) < end_s
        ]
        full_excerpt = strip_non_speech_tags(" ".join(str(sg.get("text") or "") for sg in excerpt_segs))
        excerpt_short = full_excerpt[:220] + ("..." if len(full_excerpt) > 220 else "")

        title = _clean_ai_title(str(item.get("title") or ""))
        if not title:
            title = make_hook_title(full_excerpt, source_title=source_title, use_llm=False)

        reason = strip_non_speech_tags(str(item.get("reason") or "")).strip(" \"'“”‘’")
        if not reason:
            reason = "Momen menarik pilihan AI Gemini"
        reason = reason[:140]

        low_ex = full_excerpt.lower()
        matched = []
        for tp in topics:
            if tp in low_ex:
                matched.append(tp)
            else:
                tp_words = [w for w in tp.split() if len(w) >= 3]
                if tp_words and all(w in low_ex for w in tp_words):
                    matched.append(tp)

        niche_slug = _resolve_highlight_niche(
            item.get("niche"),
            text=full_excerpt,
            title=title,
            source_title=source_title,
            active_niches=active_niches,
        )

        candidates.append({
            "origIdx": idx,
            "startSec": round(start_s, 2),
            "endSec": round(end_s, 2),
            "durationSec": round(clip_dur, 2),
            "score": score,
            "title": title,
            "reason": reason,
            "niche": niche_slug,
            "matchedTopics": matched,
            "excerpt": excerpt_short,
        })

    if not candidates:
        return []

    # Urutkan skor tertinggi dulu (stabil untuk skor sama) lalu buang yang tumpang tindih >65%
    candidates.sort(key=lambda c: (-c["score"], c["origIdx"]))
    selected = []
    for cand in candidates:
        if len(selected) >= max_h:
            break
        overlaps = False
        for s in selected:
            inter = max(0.0, min(cand["endSec"], s["endSec"]) - max(cand["startSec"], s["startSec"]))
            min_len = min(cand["durationSec"], s["durationSec"])
            if min_len > 0 and (inter / min_len) > 0.65:
                overlaps = True
                break
        if not overlaps:
            selected.append(cand)

    highlights = []
    for idx, c in enumerate(selected, start=1):
        highlights.append({
            "id": f"clip-{idx}",
            "title": c["title"],
            "reason": c["reason"],
            "niche": c["niche"],
            "score": c["score"],
            "startSec": c["startSec"],
            "endSec": c["endSec"],
            "durationSec": c["durationSec"],
            "matchedTopics": c["matchedTopics"],
            "excerpt": c["excerpt"],
            "subtitles": build_clip_subtitles(clean_segments, c["startSec"], c["endSec"]),
        })
    return highlights


def _gemini_usage_path() -> str:
    env_path = (os.environ.get("URUS_KLIP_GEMINI_USAGE_PATH") or "").strip()
    if env_path:
        return env_path
    return str(Path(__file__).resolve().parent.parent / "worker" / "gemini-usage.json")


def _usage_count(value) -> int:
    return value if isinstance(value, int) and value >= 0 else 0


def record_gemini_usage(data, model: str, source: str = "analisis") -> None:
    """Catat usageMetadata asli. Gagal mencatat tidak boleh menggagalkan analisis."""
    try:
        meta = data.get("usageMetadata") if isinstance(data, dict) else None
        if not isinstance(meta, dict) or not isinstance(meta.get("promptTokenCount"), int):
            return
        if source not in ("chat", "analisis", "auto-posting"):
            return
        prompt = _usage_count(meta.get("promptTokenCount"))
        candidates = _usage_count(meta.get("candidatesTokenCount"))
        thoughts = _usage_count(meta.get("thoughtsTokenCount"))
        cached = _usage_count(meta.get("cachedContentTokenCount"))
        total = meta.get("totalTokenCount")
        total = _usage_count(total) if isinstance(total, int) else prompt + candidates + thoughts
        safe_model = re.sub(r"[^a-zA-Z0-9._-]", "", str(model or ""))[:80] or "unknown"
        record = {
            "id": f"py-{os.getpid()}-{time.time_ns()}",
            "at": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + f".{int(time.time() * 1000) % 1000:03d}Z",
            "source": source,
            "model": safe_model,
            "promptTokenCount": prompt,
            "candidatesTokenCount": candidates,
            "thoughtsTokenCount": thoughts,
            "cachedContentTokenCount": cached,
            "totalTokenCount": total,
        }
        path = _gemini_usage_path()
        folder = os.path.dirname(path)
        if folder:
            os.makedirs(folder, exist_ok=True)
        lock_path = path + ".lock"
        deadline = time.time() + 2.0
        fd = None
        while fd is None:
            try:
                fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                try:
                    if time.time() - os.path.getmtime(lock_path) > 8:
                        os.unlink(lock_path)
                except OSError:
                    pass
                if time.time() > deadline:
                    return
                time.sleep(0.02)
        try:
            store = {"startedAt": None, "records": []}
            if os.path.isfile(path):
                try:
                    with open(path, "r", encoding="utf-8") as fh:
                        loaded = json.load(fh)
                    if isinstance(loaded, dict) and isinstance(loaded.get("records"), list):
                        store = loaded
                except Exception:
                    store = {"startedAt": None, "records": []}
            if not store.get("startedAt"):
                store["startedAt"] = record["at"]
            store.setdefault("records", []).append(record)
            if len(store["records"]) > 8000:
                store["records"] = store["records"][-8000:]
            tmp = f"{path}.{os.getpid()}.tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(store, fh, ensure_ascii=False)
                fh.write("\n")
            os.replace(tmp, path)
        finally:
            try:
                os.close(fd)
            except OSError:
                pass
            try:
                os.unlink(lock_path)
            except OSError:
                pass
    except Exception:
        return


def _run_with_deadline(fn, timeout_sec: float):
    """Jalankan fungsi dengan batas waktu wall-clock ketat (bukan hanya timeout socket urllib)."""
    import threading

    wait_sec = float(timeout_sec)
    if wait_sec <= 0.0:
        raise TimeoutError("Batas waktu analisis Gemini tercapai")
    done = threading.Event()
    outcome = {}

    def _runner():
        try:
            outcome["value"] = fn()
        except BaseException as exc:
            outcome["error"] = exc
        finally:
            done.set()

    t = threading.Thread(target=_runner, name="gemini-analysis-req", daemon=True)
    t.start()
    if not done.wait(timeout=max(0.01, wait_sec)):
        raise TimeoutError("Batas waktu percobaan Gemini terlampaui")
    if "error" in outcome:
        raise outcome["error"]
    return outcome.get("value")


def _call_gemini_generate_content(prompt: str, api_key: str, model: str, timeout: float = DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SEC) -> str:
    """Panggil REST API Gemini dengan header x-goog-api-key (tidak pernah menaruh key di URL)."""
    import urllib.request

    safe_model = re.sub(r"[^a-zA-Z0-9._-]", "", str(model or DEFAULT_GEMINI_MODEL)) or DEFAULT_GEMINI_MODEL
    url = GEMINI_API_URL_TEMPLATE.format(model=safe_model)
    payload = json.dumps({
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.4,
        },
    }).encode("utf-8")

    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body_raw = resp.read().decode("utf-8", errors="replace")
    data = json.loads(body_raw)
    record_gemini_usage(data, safe_model, "analisis")
    candidates = data.get("candidates") or []
    if not candidates:
        raise ValueError("Respons Gemini tidak memiliki candidates")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    text_chunks = [str(p.get("text") or "") for p in parts if isinstance(p, dict) and p.get("text")]
    out = "\n".join(text_chunks).strip()
    if not out:
        raise ValueError("Respons Gemini kosong")
    return out


def analyze_highlights_with_gemini(
    segments: list,
    video_duration: float,
    focus_topics: str = "",
    target_duration: int = 60,
    max_highlights: int = 6,
    source_title: str = "",
    api_key: str | None = None,
    model: str | None = None,
    timeout: float = DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SEC,
    total_timeout: float = DEFAULT_GEMINI_TOTAL_TIMEOUT_SEC,
    niches: list | None = None,
) -> list | None:
    """
    Analisis highlight + judul hook editorial dalam 1 panggilan REST API Gemini (hemat token).
    Fallback otomatis berurutan ke gemini-3.5-flash-lite, gemini-3.5-flash, dan gemini-flash-latest
    bila model utama error/404, dengan batas waktu wall-clock gabungan ketat.
    Return daftar highlights tervalidasi atau None agar pemanggil bisa fallback mulus ke mode lokal.
    """
    import urllib.error

    key = (api_key if api_key is not None else os.environ.get("GEMINI_API_KEY") or "").strip()
    if not key:
        return None

    clean_segments = sanitize_transcript_segments(segments or [])
    if not clean_segments:
        return None

    compact_transcript = compress_transcript_for_ai(clean_segments, max_chars=24000)
    if not compact_transcript:
        return None

    dur_sec = max(0.0, float(video_duration or 0.0))
    if dur_sec <= 0.0:
        dur_sec = max(float(s.get("end", 0.0)) for s in clean_segments)
    target_dur = max(15, min(300, int(target_duration or 60)))
    max_h = max(1, min(15, int(max_highlights or 6)))
    clean_src_title = strip_non_speech_tags(source_title or "")[:160]
    clean_topics = strip_non_speech_tags(focus_topics or "")[:200]
    active_niches = normalize_active_niches(niches)
    niche_list_str = ", ".join(f"{n['id']} ({n['label']})" for n in active_niches)

    topic_line = f"Fokus topik/kata kunci prioritas: {clean_topics}\n" if clean_topics else ""
    prompt = (
        "Kamu adalah editor video pendek (Reels/TikTok/Shorts) profesional berbahasa Indonesia.\n"
        "Analisis transkrip ber-timestamp berikut dan pilih momen paling viral, bernilai, dan utuh.\n"
        f"Judul video sumber: {clean_src_title or '(tidak diketahui)'}\n"
        f"Durasi total video: {round(dur_sec, 1)} detik\n"
        f"{topic_line}"
        f"Daftar niche aktif: {niche_list_str}\n"
        f"Target durasi per klip: sekitar {target_dur} detik (minimal 8 detik, ikuti batas kalimat alami)\n"
        f"Jumlah maksimal highlight: {max_h}\n\n"
        "Kembalikan HANYA JSON valid dengan skema persis berikut:\n"
        '{ "highlights": [ { "startSec": number, "endSec": number, "score": number, "reason": string, "title": string, "niche": string } ] }\n\n'
        "Aturan ketat:\n"
        f"- Maksimal {max_h} momen terbaik, tidak saling tumpang tindih, startSec & endSec di dalam rentang 0 sampai {round(dur_sec, 1)}.\n"
        "- score: angka 0 sampai 100.\n"
        "- reason: alasan singkat 4-8 kata Bahasa Indonesia kenapa momen ini menarik.\n"
        "- niche: wajib isi 1 slug persis dari daftar niche aktif di atas yang paling cocok dengan isi klip (pakai \"umum\" jika netral/campuran).\n"
        "- title: judul hook editorial 4-8 kata Bahasa Indonesia yang tajam & natural seperti editor manusia, "
        "BUKAN potongan mentah transkrip atau kata filler, dengan 1-2 frasa poin inti diapit tanda bintang *...* "
        "untuk warna aksen (contoh: Bahaya Tidur Cuma *2-3 Jam* Sehari atau Pembersihan *Ribuan Polisi* Terkait *Kasus Makar*).\n"
        "- Jangan masukkan tag non-ucapan seperti [Tertawa], [Musik], (tertawa) di title maupun reason.\n\n"
        "Transkrip ringkas:\n"
        f"{compact_transcript}"
    )

    primary_model = (model if model is not None else os.environ.get("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    models_to_try = []
    for cand in (primary_model, *FALLBACK_GEMINI_MODELS):
        if cand and cand not in models_to_try:
            models_to_try.append(cand)

    total_budget = max(0.05, float(total_timeout if total_timeout is not None else DEFAULT_GEMINI_TOTAL_TIMEOUT_SEC))
    per_attempt_cap = max(0.05, float(timeout if timeout is not None else DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SEC))
    deadline = time.monotonic() + total_budget
    min_fallback_remaining = min(1.0, total_budget * 0.25)

    for m_idx, mdl in enumerate(models_to_try):
        remaining = deadline - time.monotonic()
        if remaining <= 0.0 or (m_idx > 0 and remaining < min_fallback_remaining):
            log("Batas waktu total analisis Gemini tercapai; menghentikan percobaan model cadangan.")
            break
        attempt_timeout = min(per_attempt_cap, remaining)
        fail_reason = None
        try:
            raw_text = _run_with_deadline(
                lambda m=mdl, to=attempt_timeout: _call_gemini_generate_content(prompt, api_key=key, model=m, timeout=to),
                attempt_timeout,
            )
            parsed = _parse_gemini_json(raw_text)
            if isinstance(parsed, dict):
                raw_items = parsed.get("highlights")
            elif isinstance(parsed, list):
                raw_items = parsed
            else:
                raw_items = None

            validated = _validate_gemini_highlights(
                raw_items=raw_items,
                clean_segments=clean_segments,
                video_duration=dur_sec,
                focus_topics=focus_topics,
                max_highlights=max_h,
                source_title=clean_src_title,
                active_niches=active_niches,
            )
            if validated:
                log(f"Analisis AI Gemini ({mdl}) berhasil menghasilkan {len(validated)} highlight.")
                return validated
            fail_reason = "respons tidak valid"
            log(f"Respons AI Gemini ({mdl}) tidak berisi highlight valid.")
        except urllib.error.HTTPError as e:
            fail_reason = f"HTTP {e.code}"
            log(f"AI Gemini ({mdl}) gagal ({fail_reason}).")
        except TimeoutError:
            fail_reason = "waktu habis"
            log(f"AI Gemini ({mdl}) gagal (TimeoutError).")
        except Exception as e:
            err_name = type(e).__name__
            fail_reason = err_name
            log(f"AI Gemini ({mdl}) gagal ({err_name}).")
        if m_idx + 1 < len(models_to_try):
            next_mdl = models_to_try[m_idx + 1]
            rem_after = deadline - time.monotonic()
            if rem_after < min_fallback_remaining:
                log("Batas waktu total analisis Gemini tercapai; menghentikan percobaan model cadangan.")
                break
            log(f"Mencoba model cadangan Gemini ({next_mdl})...")
            emit_progress(
                min(95, 92 + m_idx + 1),
                f"Gemini {mdl} gagal ({fail_reason}), mencoba model cadangan {next_mdl} ({m_idx + 2}/{len(models_to_try)})...",
            )

    return None


def analyze_highlights(
    segments: list,
    video_duration: float,
    focus_topics: str = "",
    target_duration: int = 60,
    max_highlights: int = 6,
    source_title: str = "",
    ai_enabled: bool | None = None,
    api_key: str | None = None,
    model: str | None = None,
    niches: list | None = None,
    gemini_total_timeout: float = DEFAULT_GEMINI_TOTAL_TIMEOUT_SEC,
    gemini_attempt_timeout: float = DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SEC,
) -> tuple[list, str]:
    """
    Orkestrasi deteksi highlight: pakai AI Gemini jika aktif & key tersedia,
    dan fallback mulus ke heuristik lokal tanpa pernah gagal.
    Return (highlights, analysis_source) dengan analysis_source in ('gemini', 'local').
    """
    if ai_enabled is None:
        use_ai = _parse_bool_flag(os.environ.get("URUS_KLIP_AI_ENABLED"), default=True)
    else:
        use_ai = _parse_bool_flag(ai_enabled, default=True)

    active_niches = normalize_active_niches(niches)
    key = (api_key if api_key is not None else os.environ.get("GEMINI_API_KEY") or "").strip()
    if use_ai and key:
        ai_highlights = analyze_highlights_with_gemini(
            segments=segments,
            video_duration=video_duration,
            focus_topics=focus_topics,
            target_duration=target_duration,
            max_highlights=max_highlights,
            source_title=source_title,
            api_key=key,
            model=model,
            timeout=gemini_attempt_timeout,
            total_timeout=gemini_total_timeout,
            niches=active_niches,
        )
        if ai_highlights:
            return ai_highlights, "gemini"
        log("Fallback ke analisis heuristik lokal.")
        emit_progress(96, "Gemini tidak tersedia, beralih ke analisis lokal...")

    local_highlights = detect_highlights(
        segments=segments,
        video_duration=video_duration,
        focus_topics=focus_topics,
        target_duration=target_duration,
        max_highlights=max_highlights,
        source_title=source_title,
        use_llm=False,
        niches=active_niches,
    )
    return local_highlights, "local"


def detect_highlights(
    segments: list,
    video_duration: float,
    focus_topics: str = "",
    target_duration: int = 60,
    max_highlights: int = 6,
    source_title: str = "",
    use_llm: bool = False,
    niches: list | None = None,
) -> list:
    segments = sanitize_transcript_segments(segments)
    active_niches = normalize_active_niches(niches)
    topics = [t.strip().lower() for t in re.split(r"[,;\n]+", focus_topics or "") if t.strip()]
    target_dur = max(15, min(300, int(target_duration or 60)))

    if not segments:
        # Fallback: single clip covering start of video
        end_s = min(video_duration, float(target_dur))
        return [{
            "id": "clip-1",
            "title": "Klip Utama",
            "reason": "Tidak ada transkrip terdeteksi — klip otomatis dari awal video",
            "niche": classify_niche_local("", title="", source_title=source_title, active_niches=active_niches),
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
        hook_title = make_hook_title(c["text"], source_title=source_title, use_llm=use_llm)
        niche_slug = classify_niche_local(
            text=c["text"],
            title=hook_title,
            source_title=source_title,
            active_niches=active_niches,
        )
        highlights.append({
            "id": f"clip-{idx}",
            "title": hook_title,
            "reason": " • ".join(dict.fromkeys(c["reasons"]))[:120],
            "niche": niche_slug,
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
    if cv2 is None:
        return [(0.0, center_x)], {"facesDetectedFrames": 0, "multiSpeakerFrames": 0, "mode": "fallback_center_no_cv2"}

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


def _detect_faces(frame, detector, haar, orig_w: int | None = None, orig_h: int | None = None) -> list:
    """Return list of (cx, cy, w, h, score) in original pixels."""
    h, w = frame.shape[:2]
    sx = float(orig_w) / max(1, w) if orig_w else 1.0
    sy = float(orig_h) / max(1, h) if orig_h else 1.0
    out = []
    if detector is not None:
        try:
            detector.setInputSize((w, h))
            _, faces = detector.detect(frame)
            if faces is not None:
                for f in faces:
                    out.append((
                        float(f[0] + f[2] / 2.0) * sx,
                        float(f[1] + f[3] / 2.0) * sy,
                        float(f[2]) * sx,
                        float(f[3]) * sy,
                        float(f[-1]),
                    ))
            return out
        except Exception:
            pass
    if haar is not None:
        scale = min(1.0, 480.0 / max(1, w))
        small = cv2.resize(frame, (int(w * scale), int(h * scale))) if scale < 1.0 else frame
        ge = cv2.equalizeHist(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY))
        for (fx, fy, fw, fh) in haar.detectMultiScale(ge, scaleFactor=1.12, minNeighbors=6, minSize=(26, 26)):
            out.append((
                ((fx + fw / 2.0) / scale) * sx,
                ((fy + fh / 2.0) / scale) * sy,
                (fw / scale) * sx,
                (fh / scale) * sy,
                0.8,
            ))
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


def _analysis_frames_timeout(dur_sec: float) -> int:
    """Skalakan batas waktu pipe FFmpeg deteksi adegan terhadap durasi klip (min 300s, maks 1800s)."""
    return int(max(300, min(1800, 120 + max(0.0, float(dur_sec or 0.0)) * 3.0)))


def _iter_analysis_frames_ffmpeg(
    video_path: Path,
    start_sec: float,
    dur_sec: float,
    det_w: int,
    det_h: int,
    analysis_fps: float = 10.0,
    timeout: int | None = None,
):
    """Stream frame ter-decode dan ter-scale dari FFmpeg rawvideo pipe (jauh lebih cepat di AV1/CPU rendah)."""
    eff_timeout = _analysis_frames_timeout(dur_sec) if timeout is None else timeout
    frame_bytes = det_w * det_h * 3
    cmd = [
        "ffmpeg", "-v", "error",
        "-ss", f"{start_sec:.3f}",
        "-t", f"{dur_sec + 0.1:.3f}",
        "-i", str(video_path),
        "-vf", f"fps={analysis_fps:g},scale={det_w}:{det_h}:flags=fast_bilinear",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1",
    ]
    import threading

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    timed_out = {"flag": False}

    def on_timeout():
        timed_out["flag"] = True
        _kill_proc_tree(proc)

    timer = threading.Timer(eff_timeout, on_timeout)
    timer.daemon = True
    timer.start()
    idx = 0
    try:
        while True:
            buf = bytearray()
            while len(buf) < frame_bytes:
                chunk = proc.stdout.read(frame_bytes - len(buf))
                if not chunk:
                    break
                buf.extend(chunk)
            if len(buf) < frame_bytes:
                break
            frame = np.frombuffer(buf, dtype=np.uint8).reshape((det_h, det_w, 3))
            yield idx / analysis_fps, frame
            idx += 1
    finally:
        timer.cancel()
        if proc.stdout:
            try:
                proc.stdout.close()
            except Exception:
                pass
        _kill_proc_tree(proc)
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
    if timed_out["flag"]:
        raise RuntimeError("Deteksi adegan melebihi batas waktu.")


def plan_shots(
    video_path: Path,
    start_sec: float,
    end_sec: float,
    in_w: int,
    in_h: int,
    allow_split: bool = True,
    sample_interval: float = 0.4,
    detect_width: int = 640,
    analysis_fps: float = 10.0,
    on_progress=None,
) -> tuple[list, dict]:
    """
    Deteksi pergantian adegan + analisis wajah per shot.
    Dioptimalkan: decode via FFmpeg pipe fps=10 + skala 640px (YuNet ~4.7x lebih cepat, akurasi ~98%).
    Fallback otomatis ke OpenCV bila pipe FFmpeg tidak menghasilkan frame.
    Return (shots, stats); tiap shot: {t0, t1, layout: 'single'|'split_2', cx | left_cx/right_cx} (waktu relatif klip).
    """
    dur = max(0.1, end_sec - start_sec)
    det_w = min(in_w, max(320, int(detect_width)))
    det_w -= det_w % 2
    det_h = max(2, int(round(det_w * in_h / max(1, in_w))))
    det_h -= det_h % 2
    scene_w = min(det_w, 320)
    scene_h = max(2, int(round(scene_w * in_h / max(1, in_w))))

    if cv2 is None:
        shot = {"t0": 0.0, "t1": round(dur, 3), "layout": "single", "cx": in_w / 2.0, "faces": 0}
        return [shot], {
            "mode": "fallback_center_no_cv2",
            "sceneCuts": 0,
            "shots": 1,
            "splitShots": 0,
            "sampledFrames": 0,
            "analyzedFrames": 0,
            "facesDetectedFrames": 0,
            "detector": "none",
            "detectSize": f"{det_w}x{det_h}",
            "preferredThumbRelT": round(dur * 0.25, 3),
            "plan": [{"t0": 0.0, "t1": round(dur, 3), "layout": "single", "cx": round(in_w / 2.0, 1), "faces": 0}],
        }
    detector = None
    haar = None
    if YUNET_PATH.is_file():
        try:
            detector = cv2.FaceDetectorYN.create(str(YUNET_PATH), "", (det_w, det_h), 0.6, 0.3, 500)
        except Exception:
            detector = None
    if detector is None:
        haar = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")

    # Target waktu kandidat thumbnail agar generate_clip_thumbnail cukup 1 seek.
    thumb_targets = [dur * frac for frac in (0.18, 0.35, 0.55)]
    best_thumb_t = None
    best_thumb_sharp = -1.0

    prev = None
    cuts = []
    samples = []  # (t_rel, [faces])
    next_sample = 0.0
    last_prog_emit = 0.0
    frames_seen = 0

    def process_frame(t: float, frame):
        nonlocal prev, next_sample, last_prog_emit, best_thumb_t, best_thumb_sharp
        if t > dur + 0.001:
            return False
        small = cv2.resize(frame, (scene_w, scene_h), interpolation=cv2.INTER_AREA) if frame.shape[1] != scene_w else frame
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

        # Skor ketajaman di sekitar titik kandidat thumbnail (biaya sangat kecil di 320px).
        if any(abs(t - tt) <= max(0.15, 1.0 / max(1.0, analysis_fps)) for tt in thumb_targets):
            sharp = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            if sharp > best_thumb_sharp:
                best_thumb_sharp = sharp
                best_thumb_t = t

        if t + 1e-6 >= next_sample:
            det_frame = frame if (frame.shape[1] == det_w and frame.shape[0] == det_h) else cv2.resize(frame, (det_w, det_h), interpolation=cv2.INTER_AREA)
            faces = _filter_faces(_detect_faces(det_frame, detector, haar, orig_w=in_w, orig_h=in_h), in_w, in_h)
            samples.append((t, faces))
            next_sample += sample_interval

        if on_progress is not None:
            now_ts = time.time()
            if now_ts - last_prog_emit >= 0.5 or t >= dur - 0.1:
                last_prog_emit = now_ts
                try:
                    on_progress(max(0.0, min(1.0, t / dur)))
                except Exception:
                    pass
        return True

    pipe_ok = False
    try:
        for t, frame in _iter_analysis_frames_ffmpeg(
            video_path, start_sec, dur, det_w, det_h, analysis_fps=analysis_fps
        ):
            frames_seen += 1
            pipe_ok = True
            if not process_frame(t, frame):
                break
    except Exception as e:
        log(f"Pipe FFmpeg deteksi adegan fallback ke OpenCV ({e}).")
        pipe_ok = False

    if not pipe_ok or frames_seen == 0:
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            return [{"t0": 0.0, "t1": dur, "layout": "single", "cx": in_w / 2.0, "faces": 0}], {"mode": "fallback_center"}
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        step = max(1, int(round(fps / max(1.0, analysis_fps))))
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(start_sec * fps)))
        prev = None
        cuts = []
        samples = []
        next_sample = 0.0
        i = 0
        try:
            while True:
                if i % step == 0:
                    ok, frame = cap.read()
                    if not ok or frame is None:
                        break
                    t = i / fps
                    frames_seen += 1
                    if not process_frame(t, frame):
                        break
                else:
                    if not cap.grab():
                        break
                i += 1
                if i / fps > dur + 0.05:
                    break
        finally:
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
        "analyzedFrames": frames_seen,
        "facesDetectedFrames": faces_frames,
        "detector": "yunet" if detector is not None else "haar",
        "detectSize": f"{det_w}x{det_h}",
        "preferredThumbRelT": round(best_thumb_t, 3) if best_thumb_t is not None else None,
        "plan": [
            {k: (round(v, 1) if isinstance(v, float) else v) for k, v in s.items()} for s in compact
        ],
    }
    return compact, stats


def _clamp_crop_x(cx: float, crop_w: int, in_w: int) -> int:
    max_x = max(0, in_w - crop_w)
    return int(round(max(0.0, min(float(max_x), cx - crop_w / 2.0))))


def build_subtitles_filter(ass_path: Path) -> str:
    return f"subtitles='{ffmpeg_escape_path(ass_path)}':fontsdir='{ffmpeg_escape_path(FONTS_DIR)}'"


def build_shot_filter_complex(
    shots: list,
    in_w: int,
    in_h: int,
    out_w: int,
    out_h: int,
    crop_w: int,
    dur_sec: float,
    ass_path: Path | None,
    overlay_input_idx: int | None = None,
) -> str:
    """filter_complex per shot: trim + crop (single) / split+crop+vstack (2 orang) -> concat -> overlay PNG -> libass subtitles."""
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
            parts.append(f"[sa{i}]crop={sp_w}:{sp_h}:{lx}:{sy},scale={out_w}:{half_h}:flags=bilinear,setsar=1[tp{i}]")
            parts.append(f"[sb{i}]crop={sp_w}:{sp_h}:{rx}:{sy},scale={out_w}:{out_h - half_h}:flags=bilinear,setsar=1[bt{i}]")
            parts.append(f"[tp{i}][bt{i}]vstack=inputs=2,drawbox=x=0:y={half_h - 1}:w={out_w}:h=3:color=0x111111:t=fill[v{i}]")
        else:
            x = _clamp_crop_x(sh.get("cx", in_w / 2.0), crop_w, in_w)
            parts.append(f"[0:v]{trim},crop={crop_w}:{in_h}:{x}:0,scale={out_w}:{out_h}:flags=bilinear,setsar=1[v{i}]")
        labels.append(f"[v{i}]")
    if n > 1:
        parts.append(f"{''.join(labels)}concat=n={n}:v=1:a=0[vcat]")
        last = "[vcat]"
    else:
        last = labels[0]
    if overlay_input_idx is not None:
        parts.append(f"{last}[{overlay_input_idx}:v]overlay=0:0:format=auto[vov]")
        last = "[vov]"
    if ass_path is not None:
        parts.append(f"{last}{build_subtitles_filter(ass_path)}[vout]")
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
    title_bg_color: str = DEFAULT_TITLE_BG_COLOR,
    title_text_color: str = DEFAULT_TITLE_TEXT_COLOR,
    overlay_metrics: dict | None = None,
):
    base_scale = min(out_w / 720.0, out_h / 1280.0)
    size_mult = {"sm": 0.82, "md": 1.0, "lg": 1.2}.get(subtitle_size or "md", 1.0)
    sub_font = max(24, int(round(56 * base_scale * size_mult)))
    margin_h = max(32, int(round(out_w * 0.06)))

    om = overlay_metrics or {}
    title_fmt = str(om.get("titleFormat") or ("none" if not show_title else DEFAULT_TITLE_FORMAT))
    bottom_occ = int(om.get("bottomOccupiedPx") or 0)
    top_occ = int(om.get("topOccupiedPx") or 0)

    if subtitle_position == "middle":
        if title_fmt == "top_quote" and top_occ > 0:
            # Pastikan subtitle tengah tidak pernah menabrak blok Quote Atas
            safe_top = max(int(round(out_h * 0.46)), top_occ + max(36, int(round(48 * base_scale))))
            align_sub = 8
            margin_v_sub = min(int(round(out_h * 0.68)), safe_top)
        else:
            margin_v_sub = int(round(out_h * 0.46))
            align_sub = 5
    else:
        default_bottom = int(round(out_h * 0.24))
        if title_fmt == "bottom_white_card" and bottom_occ > 0:
            safe_gap = max(36, int(round(40 * base_scale)))
            margin_v_sub = max(default_bottom, bottom_occ + safe_gap)
        else:
            margin_v_sub = default_bottom
        align_sub = 2

    style_key = (subtitle_style or "hijau").lower()
    if style_key == "minimal":
        font_name = "Montserrat ExtraBold"
        border_style = 3
        outline = max(6, int(round(10 * base_scale)))
        shadow = 0
        outline_col = "&H90000000"
        back_col = "&H90000000"
    elif style_key == "tegas":
        font_name = "Montserrat Black"
        border_style = 1
        outline = max(4, int(round(6 * base_scale)))
        shadow = max(2, int(round(3 * base_scale)))
        outline_col = "&H00000000"
        back_col = "&H90000000"
    else:
        # "hijau" & "kasual": Montserrat Black tebal KAPITAL + outline hitam tegas + shadow halus
        font_name = "Montserrat Black"
        border_style = 1
        outline = max(3, int(round(5 * base_scale)))
        shadow = max(1, int(round(2 * base_scale)))
        outline_col = "&H00000000"
        back_col = "&H80000000"

    sub_style = (
        f"Style: Sub,{font_name},{sub_font},&H00FFFFFF,&H00FFFFFF,{outline_col},{back_col},"
        f"0,0,0,0,100,100,0,0,{border_style},{outline},{shadow},{align_sub},{margin_h},{margin_h},{margin_v_sub},1"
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
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]

    if subtitle_enabled and subtitles:
        active = ACTIVE_WORD_COLORS.get(style_key, "0055FF22")
        if clip_end is None:
            clip_end = clip_start + duration_sec
        words = resolve_subtitle_words(subtitles, transcript_segs or [], clip_start, clip_end)
        groups = group_words_for_display(words, max_words=4, max_chars=22)
        events = []
        for gi, g in enumerate(groups):
            g_start = max(0.0, g[0]["start"])
            g_end = max(g_start + 0.2, g[-1]["end"])
            if gi + 1 < len(groups):
                nxt = groups[gi + 1][0]["start"]
                if nxt > g_end and nxt - g_end < 0.6:
                    g_end = nxt
                g_end = min(g_end, nxt) if nxt > g_start else g_end
            g_end = min(g_end, duration_sec)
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

    transcript["segments"] = sanitize_transcript_segments(transcript.get("segments") or [])

    emit_progress(92, "Menganalisis poin penting & rekomendasi klip...")
    cfg_ai_enabled = cfg.get("aiEnabled") if "aiEnabled" in cfg else None
    highlights, analysis_source = analyze_highlights(
        transcript["segments"],
        video_duration=vinfo["duration"],
        focus_topics=cfg.get("focusTopics", ""),
        target_duration=int(cfg.get("targetDuration", 60)),
        max_highlights=int(cfg.get("maxHighlights", 6)),
        source_title=str(meta.get("title") or ""),
        ai_enabled=cfg_ai_enabled,
        niches=cfg.get("niches"),
    )

    (job_dir / "transcript.json").write_text(
        json.dumps(transcript, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    result = {
        "ok": True,
        "sourcePath": str(source_path),
        "sourceType": source_type,
        "analysisSource": analysis_source,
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
            "analysisSource": analysis_source,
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
    timer = threading.Timer(timeout, lambda: _kill_proc_tree(proc))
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


def clamp_music_volume(val, default: int = DEFAULT_MUSIC_VOLUME) -> float:
    try:
        v = float(val)
        if not math.isfinite(v):
            return float(default)
        return max(0.0, min(100.0, v))
    except Exception:
        return float(default)


def build_music_audio_filter(
    music_input_idx: int,
    duration_sec: float,
    music_volume: float = DEFAULT_MUSIC_VOLUME,
    has_source_audio: bool = True,
    fade_in_sec: float = 0.6,
    fade_out_sec: float = 0.8,
) -> tuple[str, str]:
    """Bangun filter_complex audio untuk musik latar (loop, volume, afade in/out, amix + alimiter)."""
    dur = max(0.1, float(duration_sec or 0.1))
    vol_pct = clamp_music_volume(music_volume, DEFAULT_MUSIC_VOLUME)
    vol_gain = round(vol_pct / 100.0, 4)
    vol_str = f"{vol_gain:.4f}".rstrip("0").rstrip(".") or "0"

    fi = min(float(fade_in_sec), round(dur * 0.45, 3)) if dur < 1.2 else float(fade_in_sec)
    fo = min(float(fade_out_sec), max(0.15, round(dur - fi, 3))) if dur > fi else min(0.3, round(dur * 0.45, 3))
    fo_start = max(0.0, round(dur - fo, 3))

    fi_str = f"{fi:.3f}".rstrip("0").rstrip(".") or "0"
    fo_str = f"{fo:.3f}".rstrip("0").rstrip(".") or "0"
    fo_start_str = f"{fo_start:.3f}".rstrip("0").rstrip(".") or "0"
    dur_str = f"{dur:.3f}".rstrip("0").rstrip(".") or "0.1"

    music_chain = (
        f"[{music_input_idx}:a]"
        f"atrim=0:{dur_str},asetpts=PTS-STARTPTS,"
        f"volume={vol_str},"
        f"afade=t=in:st=0:d={fi_str},"
        f"afade=t=out:st={fo_start_str}:d={fo_str}"
        f"[bgmusic]"
    )

    if has_source_audio:
        mix_chain = (
            "[0:a][bgmusic]"
            "amix=inputs=2:duration=first:dropout_transition=2:normalize=0,"
            "alimiter=limit=0.95[aout]"
        )
        return f"{music_chain};{mix_chain}", "[aout]"
    solo_chain = "[bgmusic]alimiter=limit=0.95[aout]"
    return f"{music_chain};{solo_chain}", "[aout]"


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
            raw_t = json.loads(t_path.read_text(encoding="utf-8")).get("segments", [])
            transcript_segs = sanitize_transcript_segments(raw_t)
        except Exception:
            transcript_segs = []

    source_title = ""
    analysis_path = job_dir / "analysis.json"
    if analysis_path.is_file():
        try:
            source_title = str(json.loads(analysis_path.read_text(encoding="utf-8")).get("meta", {}).get("title") or "")
        except Exception:
            source_title = ""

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
        out_w -= out_w % 2
        out_h -= out_h % 2

        face_focus = clip.get("faceFocus", "auto")

        # Resolve titleFormat dengan backward compatibility terhadap showTitle / showTitleOverlay
        raw_show_title = clip.get("showTitleOverlay") if "showTitleOverlay" in clip and clip.get("showTitleOverlay") is not None else clip.get("showTitle", True)
        raw_title_format = clip.get("titleFormat") or cfg.get("titleFormat")
        if raw_title_format in VALID_TITLE_FORMATS:
            title_format = str(raw_title_format)
            if raw_show_title is False and "titleFormat" not in clip:
                title_format = "none"
        else:
            title_format = DEFAULT_TITLE_FORMAT if bool(raw_show_title) else "none"
        show_title = title_format != "none"

        title_bg_color = str(clip.get("titleBgColor") or cfg.get("titleBgColor") or DEFAULT_TITLE_BG_COLOR)
        title_text_color = str(clip.get("titleTextColor") or cfg.get("titleTextColor") or DEFAULT_TITLE_TEXT_COLOR)
        default_accent = DEFAULT_ACCENT_COLORS.get(title_format, "#C81E1E")
        title_accent_color = str(clip.get("titleAccentColor") or cfg.get("titleAccentColor") or default_accent)
        raw_title_size = str(clip.get("titleSize") or cfg.get("titleSize") or DEFAULT_TITLE_SIZE).strip().lower()
        title_size = raw_title_size if raw_title_size in VALID_TITLE_SIZES else DEFAULT_TITLE_SIZE

        if "frameEnabled" in clip and clip.get("frameEnabled") is not None:
            frame_enabled = bool(clip.get("frameEnabled"))
        elif "frameEnabled" in cfg and cfg.get("frameEnabled") is not None:
            frame_enabled = bool(cfg.get("frameEnabled"))
        else:
            frame_enabled = True
        frame_color = str(clip.get("frameColor") or cfg.get("frameColor") or DEFAULT_FRAME_COLOR)

        subtitle_enabled = bool(clip.get("subtitleEnabled", True))
        subtitle_style = str(clip.get("subtitleStyle") or "hijau")
        subtitle_size = str(clip.get("subtitleSize") or "md")
        subtitle_position = str(clip.get("subtitlePosition") or "bottom")

        raw_music_enabled = (
            clip.get("musicEnabled")
            if "musicEnabled" in clip and clip.get("musicEnabled") is not None
            else cfg.get("musicEnabled", False)
        )
        music_enabled = bool(raw_music_enabled)
        raw_music_path = str(clip.get("musicPath") or cfg.get("musicPath") or "").strip()
        music_volume = clamp_music_volume(
            clip.get("musicVolume")
            if "musicVolume" in clip and clip.get("musicVolume") is not None
            else cfg.get("musicVolume", DEFAULT_MUSIC_VOLUME),
            DEFAULT_MUSIC_VOLUME,
        )
        music_path_obj = Path(raw_music_path) if raw_music_path else None
        use_music = bool(music_enabled and music_path_obj and music_path_obj.is_file())

        subtitles = clip.get("customSubtitles")
        if subtitles is None:
            subtitles = build_clip_subtitles(transcript_segs, start_sec, end_sec)
        else:
            subtitles = sanitize_subtitle_entries(subtitles)

        # Dukung customTitle dari user apa adanya (jangan pernah ditimpa!)
        custom_title = str(clip.get("customTitle") or cfg.get("customTitle") or "").strip()
        user_edited_title = bool(clip.get("isCustomTitle", False))
        if custom_title:
            title = custom_title
            user_edited_title = True
        else:
            title = str(clip.get("title") or "").strip()

        # Jika bukan judul kustom user dan masih berupa potongan/filler mentah, perbaiki otomatis
        if not user_edited_title and _title_is_fragment(title):
            src_text = " ".join(
                sg.get("text", "")
                for sg in transcript_segs
                if (sg.get("start", 0) + sg.get("end", 0)) / 2.0 >= start_sec
                and (sg.get("start", 0) + sg.get("end", 0)) / 2.0 <= end_sec
            )
            if not src_text.strip() and isinstance(subtitles, list):
                src_text = " ".join((x.get("text") or "") for x in subtitles)
            if src_text.strip():
                new_title = make_hook_title(src_text, source_title=source_title)
                log(f"[{clip_id}] Judul '{title}' dibersihkan menjadi hook: '{new_title}'")
                title = new_title

        # Render Pillow RGBA PNG Overlay (Bingkai Warna + Judul)
        overlay_path = clips_dir / f"{clip_id}_overlay.png"
        need_overlay = frame_enabled or (show_title and bool(title.strip()))
        overlay_metrics = {"titleFormat": title_format, "bottomOccupiedPx": 0, "topOccupiedPx": 0}
        if need_overlay:
            _, overlay_metrics = render_clip_overlay_png(
                out_path=overlay_path,
                width=out_w,
                height=out_h,
                frame_enabled=frame_enabled,
                frame_color=frame_color,
                title=title if show_title else "",
                title_format=title_format,
                title_bg_color=title_bg_color,
                title_text_color=title_text_color,
                title_accent_color=title_accent_color,
                title_size=title_size,
            )
        elif overlay_path.exists():
            try:
                overlay_path.unlink(missing_ok=True)
            except Exception:
                pass

        ass_path = clips_dir / f"{clip_id}.ass"
        need_ass = subtitle_enabled and len(subtitles) > 0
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
                overlay_metrics=overlay_metrics,
            )

        target_ar = out_w / float(out_h)
        in_ar = in_w / float(max(1, in_h))

        tracking_stats = {"mode": face_focus}
        shots_for_thumb = None
        overlay_idx = 1 if need_overlay else None
        sub_filter = build_subtitles_filter(ass_path) if need_ass else ""

        if face_focus == "blur_bg":
            parts = [
                "[0:v]split=2[bg][fg]",
                f"[bg]scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},boxblur=24:4[bgb]",
                f"[fg]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[fgb]",
                "[bgb][fgb]overlay=(W-w)/2:(H-h)/2,setsar=1[vbase]",
            ]
            last = "[vbase]"
            if overlay_idx is not None:
                parts.append(f"{last}[{overlay_idx}:v]overlay=0:0:format=auto[vov]")
                last = "[vov]"
            if need_ass:
                parts.append(f"{last}{sub_filter}[vout]")
            else:
                parts.append(f"{last}null[vout]")
            vf = ";".join(parts)
            use_filter_complex = True
        else:
            use_filter_complex = False
            if in_ar > target_ar + 0.02:
                crop_h = in_h
                crop_w = int(round(in_h * target_ar))
                crop_w -= crop_w % 2
                crop_w = max(2, min(in_w, crop_w))
                max_x = max(0, in_w - crop_w)
                if face_focus == "auto":
                    log(f"[{clip_id}] Deteksi pergantian adegan + wajah per shot ({start_sec:.1f}s - {end_sec:.1f}s)...")
                    emit_progress(clip_pct(0.05), f"Klip {idx}/{total_clips}: mendeteksi adegan & wajah (0%)...")

                    def on_det(frac: float, _i=idx, _b=clip_pct):
                        emit_progress(
                            _b(0.05 + frac * 0.33),
                            f"Klip {_i}/{total_clips}: mendeteksi adegan & wajah ({frac * 100:.0f}%)...",
                        )

                    shots, tracking_stats = plan_shots(
                        source_path, start_sec, end_sec, in_w, in_h,
                        allow_split=ratio in ("9:16", "4:5"),
                        on_progress=on_det,
                    )
                    shots_for_thumb = shots
                    log(f"[{clip_id}] Shot plan ({tracking_stats.get('detectSize', 'full')}): {tracking_stats.get('plan')}")
                    vf = build_shot_filter_complex(
                        shots, in_w, in_h, out_w, out_h, crop_w, dur_sec,
                        ass_path if need_ass else None,
                        overlay_input_idx=overlay_idx,
                    )
                    use_filter_complex = True
                    crop_filter = None
                else:
                    x_expr = str(max_x // 2)
                    crop_filter = f"crop={crop_w}:{crop_h}:x='{x_expr}':y=0"
            elif in_ar < target_ar - 0.02:
                crop_w = in_w
                crop_h = int(round(in_w / target_ar))
                crop_h -= crop_h % 2
                crop_h = max(2, min(in_h, crop_h))
                y_val = max(0, (in_h - crop_h) // 2)
                crop_filter = f"crop={crop_w}:{crop_h}:x=0:y={y_val}"
            else:
                crop_filter = None

            if not use_filter_complex:
                base_chain = []
                if crop_filter:
                    base_chain.append(crop_filter)
                base_chain.append(f"scale={out_w}:{out_h}:flags=bilinear,setsar=1")
                if overlay_idx is not None:
                    parts = [
                        f"[0:v]{','.join(base_chain)}[vbase]",
                        f"[vbase][{overlay_idx}:v]overlay=0:0:format=auto[vov]",
                    ]
                    if need_ass:
                        parts.append(f"[vov]{sub_filter}[vout]")
                    else:
                        parts.append("[vov]null[vout]")
                    vf = ";".join(parts)
                    use_filter_complex = True
                else:
                    if need_ass:
                        base_chain.append(sub_filter)
                    vf = ",".join(base_chain)

        stamp = int(time.time())
        file_name = f"{clip_id}_{ratio.replace(':', 'x')}_{quality}_{stamp}.mp4"
        out_path = clips_dir / file_name

        cmd = [
            "ffmpeg", "-y",
            "-ss", f"{start_sec:.2f}",
            "-t", f"{dur_sec:.2f}",
            "-i", str(source_path),
        ]
        if need_overlay:
            cmd += ["-i", str(overlay_path)]

        if use_music:
            music_input_idx = 2 if need_overlay else 1
            audio_fc, audio_map = build_music_audio_filter(
                music_input_idx=music_input_idx,
                duration_sec=dur_sec,
                music_volume=music_volume,
                has_source_audio=bool(vinfo["hasAudio"]),
            )
            cmd += ["-stream_loop", "-1", "-i", str(music_path_obj)]
            if use_filter_complex:
                full_fc = f"{vf};{audio_fc}"
            else:
                full_fc = f"[0:v]{vf}[vout];{audio_fc}"
            cmd += ["-filter_complex", full_fc, "-map", "[vout]", "-map", audio_map]
        elif use_filter_complex:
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

        log(
            f"[{clip_id}] Merender {out_w}x{out_h} ({ratio} {quality}, focus={face_focus}, "
            f"title={title_format}/{title_size}, frame={frame_enabled}, "
            f"music={'on:' + str(int(round(music_volume))) + '%' if use_music else 'off'})..."
        )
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

        # Buat thumbnail JPG (frame terbaik + bingkai warna jika aktif, tanpa teks tambahan pada bingkai)
        thumb_name = f"{clip_id}_thumb.jpg"
        thumb_path = clips_dir / thumb_name
        has_thumb = False
        try:
            has_thumb = generate_clip_thumbnail(
                source_path=source_path,
                thumb_path=thumb_path,
                start_sec=start_sec,
                end_sec=end_sec,
                out_w=out_w,
                out_h=out_h,
                face_focus=face_focus,
                shots=shots_for_thumb,
                frame_enabled=frame_enabled,
                frame_color=frame_color,
                preferred_rel_t=tracking_stats.get("preferredThumbRelT"),
            )
        except Exception as te:
            log(f"[{clip_id}] Gagal membuat thumbnail ({te})")

        out_info = ffprobe_info(str(out_path))
        clip_res = {
            "id": clip_id,
            "fileName": file_name,
            "filePath": str(out_path),
            "title": title,
            "titleFormat": title_format,
            "titleSize": title_size,
            "frameEnabled": frame_enabled,
            "frameColor": frame_color,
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
            "musicEnabled": use_music,
            "musicVolume": int(round(music_volume)) if use_music else 0,
            "tracking": tracking_stats,
        }
        if has_thumb:
            clip_res["thumbnailFileName"] = thumb_name
        rendered.append(clip_res)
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
    p_an.add_argument("--ai-enabled", dest="ai_enabled", default=None)

    p_rn = sub.add_parser("render")
    p_rn.add_argument("--config", required=True)
    p_rn.add_argument("--title-format", dest="title_format", choices=list(VALID_TITLE_FORMATS), default=None)
    p_rn.add_argument("--title-size", dest="title_size", choices=list(VALID_TITLE_SIZES), default=None)
    p_rn.add_argument("--title-bg-color", dest="title_bg_color", default=None)
    p_rn.add_argument("--title-text-color", dest="title_text_color", default=None)
    p_rn.add_argument("--title-accent-color", dest="title_accent_color", default=None)
    p_rn.add_argument("--custom-title", dest="custom_title", default=None)
    p_rn.add_argument("--frame-enabled", dest="frame_enabled", default=None)
    p_rn.add_argument("--frame-color", dest="frame_color", default=None)

    args = parser.parse_args()
    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    if args.cmd == "analyze":
        if args.ai_enabled is not None:
            cfg["aiEnabled"] = _parse_bool_flag(args.ai_enabled, default=True)
    if args.cmd == "render":
        if args.title_format is not None:
            cfg.setdefault("titleFormat", args.title_format)
        if args.title_size is not None:
            cfg.setdefault("titleSize", args.title_size)
        if args.title_bg_color is not None:
            cfg.setdefault("titleBgColor", args.title_bg_color)
        if args.title_text_color is not None:
            cfg.setdefault("titleTextColor", args.title_text_color)
        if args.title_accent_color is not None:
            cfg.setdefault("titleAccentColor", args.title_accent_color)
        if args.custom_title is not None:
            cfg.setdefault("customTitle", args.custom_title)
        if args.frame_enabled is not None:
            cfg.setdefault("frameEnabled", str(args.frame_enabled).strip().lower() not in ("0", "false", "no", "off"))
        if args.frame_color is not None:
            cfg.setdefault("frameColor", args.frame_color)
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
