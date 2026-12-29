#!/usr/bin/env python3
"""Unit tests for Urus Klip Gemini AI highlight & editorial title integration."""

import io
import json
import os
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import clipper


def _make_sample_segments():
    return [
        {"id": 1, "start": 0.0, "end": 4.0, "text": "[Musik]"},
        {
            "id": 2,
            "start": 4.0,
            "end": 12.0,
            "text": "[Tertawa] Banyak orang tidur cuma 2 sampai 3 jam sehari dan mengira itu biasa saja.",
        },
        {
            "id": 3,
            "start": 12.0,
            "end": 22.0,
            "text": "Padahal kuncinya kurang tidur kronis bikin fokus anjlok dan metabolisme rusak parah.",
        },
        {
            "id": 4,
            "start": 22.0,
            "end": 35.0,
            "text": "Solusi terbaiknya jaga jadwal tidur minimal 7 jam setiap malam tanpa kompromi.",
        },
        {"id": 5, "start": 35.0, "end": 38.0, "text": "(tepuk tangan) \u266a"},
        {
            "id": 6,
            "start": 40.0,
            "end": 55.0,
            "text": "Poin kedua yang sangat penting adalah pembersihan ribuan polisi terkait kasus makar.",
        },
        {
            "id": 7,
            "start": 55.0,
            "end": 75.0,
            "text": "Fakta terbaru menunjukkan strategi pengawasan internal harus diperketat sejak dini.",
        },
        {
            "id": 8,
            "start": 75.0,
            "end": 100.0,
            "text": "Kesalahan terbesar pemula adalah memulai bisnis tanpa riset pasar dan modal cadangan.",
        },
    ]


class _FakeHttpResponse:
    def __init__(self, payload: dict):
        self._data = json.dumps(payload).encode("utf-8")

    def read(self):
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


def _gemini_response_with_text(text: str) -> _FakeHttpResponse:
    return _FakeHttpResponse(
        {
            "candidates": [
                {
                    "content": {
                        "parts": [{"text": text}],
                    }
                }
            ]
        }
    )


class TestGeminiTranscriptCompression(unittest.TestCase):
    def test_compress_transcript_strips_non_speech_and_formats_timestamps(self):
        segs = _make_sample_segments()
        compact = clipper.compress_transcript_for_ai(segs, max_chars=4000)
        self.assertTrue(len(compact) > 0)
        # Tidak boleh ada tag non-ucapan atau simbol nada
        self.assertNotIn("[Tertawa]", compact)
        self.assertNotIn("[Musik]", compact)
        self.assertNotIn("tepuk tangan", compact.lower())
        self.assertNotIn("\u266a", compact)
        # Format timestamp ringkas [start-ends]
        self.assertRegex(compact, r"\[\d+-\d+s\] ")
        # Teks ucapan inti tetap hadir
        self.assertIn("kurang tidur kronis", compact)
        self.assertIn("pembersihan ribuan polisi", compact)

    def test_compress_transcript_respects_max_chars_on_long_video(self):
        long_segs = [
            {
                "id": i + 1,
                "start": float(i * 10),
                "end": float(i * 10 + 9),
                "text": f"[Musik] Segmen ke-{i + 1} membahas strategi bisnis digital dan tips jualan efektif.",
            }
            for i in range(400)
        ]
        compact = clipper.compress_transcript_for_ai(long_segs, max_chars=1200)
        self.assertLessEqual(len(compact), 1200)
        self.assertNotIn("[Musik]", compact)
        self.assertIn("Segmen ke-1", compact)
        # Bagian akhir video tetap terwakili karena sampling merata
        self.assertIn("Segmen ke-400", compact)


class TestGeminiAnalyzeSuccessAndValidation(unittest.TestCase):
    def test_valid_gemini_response_clamps_dedupes_preserves_accent_and_uses_header_key(self):
        segs = _make_sample_segments()
        fake_key = "TEST_FAKE_GEMINI_KEY_1234567890"
        gemini_json = json.dumps(
            {
                "highlights": [
                    {
                        # Out of bounds startSec (<0) -> clamp ke 0; tag non-ucapan dibuang, *aksen* dijaga
                        "startSec": -5.0,
                        "endSec": 34.0,
                        "score": 96,
                        "reason": "[Tertawa] Fakta penting soal bahaya kurang tidur (musik)",
                        "title": "[Musik] Bahaya Tidur Cuma *2-3 Jam* Sehari",
                        "niche": "kesehatan",
                    },
                    {
                        # Overlap > 65% dengan highlight pertama -> harus dibuang
                        "startSec": 2.0,
                        "endSec": 32.0,
                        "score": 82,
                        "reason": "Duplikat momen kurang tidur",
                        "title": "Dampak *Kurang Tidur* Bagi Tubuh",
                    },
                    {
                        # Durasi terlalu pendek (<8 detik) -> harus dibuang
                        "startSec": 36.0,
                        "endSec": 41.0,
                        "score": 91,
                        "reason": "Klip terlalu singkat",
                        "title": "Klip *Sangat Singkat* Sekali",
                    },
                    {
                        # EndSec melampaui durasi video (100.0) -> clamp ke 100.0
                        "startSec": 40.0,
                        "endSec": 150.0,
                        "score": 110,
                        "reason": "Sorotan besar terkait pengawasan internal",
                        "title": "Pembersihan *Ribuan Polisi* Terkait *Kasus Makar*",
                    },
                ]
            }
        )
        # Bungkus dalam markdown code fence untuk menguji parser aman
        fenced_text = f"```json\n{gemini_json}\n```"
        captured_requests = []

        def fake_urlopen(req, timeout=None):
            captured_requests.append((req, timeout))
            return _gemini_response_with_text(fenced_text)

        with mock.patch.dict(os.environ, {"GEMINI_MODEL": ""}, clear=False):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                highlights, source = clipper.analyze_highlights(
                    segments=segs,
                    video_duration=100.0,
                    focus_topics="polisi, makar",
                    target_duration=45,
                    max_highlights=5,
                    source_title="Podcast Kesehatan & Hukum",
                    ai_enabled=True,
                    api_key=fake_key,
                )

        self.assertEqual(clipper.DEFAULT_GEMINI_MODEL, "gemini-3.5-flash-lite")
        self.assertEqual(source, "gemini")
        # Hanya 1 panggilan API per video (hemat token)
        self.assertEqual(len(captured_requests), 1)
        req, _timeout = captured_requests[0]
        # Key WAJIB di header x-goog-api-key dan TIDAK PERNAH di URL
        self.assertNotIn(fake_key, req.full_url)
        self.assertIn("models/gemini-3.5-flash-lite:generateContent", req.full_url)
        self.assertEqual(req.get_header("X-goog-api-key"), fake_key)

        # Cek generationConfig JSON mode & bagian transkrip tidak mengirim [Tertawa]/[Musik]
        req_body = json.loads(req.data.decode("utf-8"))
        self.assertEqual(req_body["generationConfig"]["responseMimeType"], "application/json")
        self.assertEqual(req_body["generationConfig"]["temperature"], 0.4)
        prompt_text = req_body["contents"][0]["parts"][0]["text"]
        transcript_section = prompt_text.split("Transkrip ringkas:", 1)[1]
        self.assertNotIn("[Tertawa]", transcript_section)
        self.assertNotIn("[Musik]", transcript_section)
        self.assertNotIn("tepuk tangan", transcript_section.lower())

        # Hanya 2 highlight lolos (overlap >65% & durasi <8d dibuang)
        self.assertEqual(len(highlights), 2)
        # Urut skor tertinggi (110 -> clamped 100 dulu, lalu 96)
        h1, h2 = highlights[0], highlights[1]
        self.assertEqual(h1["score"], 100)
        self.assertEqual(h1["startSec"], 40.0)
        self.assertEqual(h1["endSec"], 100.0)
        self.assertEqual(h1["title"], "Pembersihan *Ribuan Polisi* Terkait *Kasus Makar*")
        # Highlight pertama tidak punya field niche dari Gemini -> fallback klasifikasi lokal ke 'berita'
        self.assertEqual(h1["niche"], "berita")
        self.assertIn("polisi", h1["matchedTopics"])
        self.assertGreater(len(h1["subtitles"]), 0)

        self.assertEqual(h2["score"], 96)
        self.assertEqual(h2["startSec"], 0.0)
        self.assertEqual(h2["endSec"], 34.0)
        self.assertEqual(h2["title"], "Bahaya Tidur Cuma *2-3 Jam* Sehari")
        # Highlight kedua memakai niche yang dikembalikan Gemini
        self.assertEqual(h2["niche"], "kesehatan")
        self.assertIn("Daftar niche aktif:", prompt_text)
        self.assertIn('"niche": string', prompt_text)
        self.assertNotIn("[Musik]", h2["title"])
        self.assertNotIn("[Tertawa]", h2["reason"])
        self.assertNotIn("(musik)", h2["reason"].lower())
        # Subtitle harus bersih dari tag non-ucapan
        for sub in h2["subtitles"]:
            self.assertNotIn("[Tertawa]", sub["text"])
            self.assertNotIn("[Musik]", sub["text"])

    def test_fallback_from_gemini_25_flash_404_to_gemini_35_flash_lite(self):
        segs = _make_sample_segments()
        called_requests = []
        fake_key = "TEST_FAKE_GEMINI_KEY_FALLBACK"
        valid_json = json.dumps(
            {
                "highlights": [
                    {
                        "startSec": 4.0,
                        "endSec": 35.0,
                        "score": 88,
                        "reason": "Tips kesehatan tidur yang langsung bisa dipraktikkan",
                        "title": "Bahaya Tidur Cuma *2-3 Jam* Sehari",
                    }
                ]
            }
        )

        def fake_urlopen(req, timeout=None):
            called_requests.append(req)
            if "gemini-2.5-flash" in req.full_url:
                raise urllib.error.HTTPError(
                    req.full_url, 404, "Not Found", hdrs=None, fp=io.BytesIO(b"model not found")
                )
            return _gemini_response_with_text(valid_json)

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            highlights, source = clipper.analyze_highlights(
                segments=segs,
                video_duration=100.0,
                target_duration=30,
                max_highlights=3,
                ai_enabled=True,
                api_key=fake_key,
                model="gemini-2.5-flash",
            )

        self.assertEqual(source, "gemini")
        self.assertEqual(len(highlights), 1)
        self.assertEqual(len(called_requests), 2)
        self.assertIn("models/gemini-2.5-flash:generateContent", called_requests[0].full_url)
        self.assertIn("models/gemini-3.5-flash-lite:generateContent", called_requests[1].full_url)
        for req in called_requests:
            self.assertEqual(req.get_header("X-goog-api-key"), fake_key)
            self.assertNotIn(fake_key, req.full_url)

    def test_fallback_chain_deduplication_and_order(self):
        segs = _make_sample_segments()
        called_urls = []
        fake_key = "TEST_FAKE_GEMINI_KEY_CHAIN"
        valid_json = json.dumps(
            {
                "highlights": [
                    {
                        "startSec": 4.0,
                        "endSec": 35.0,
                        "score": 90,
                        "reason": "Tips tidur sehat setiap malam",
                        "title": "Bahaya Tidur Cuma *2-3 Jam* Sehari",
                    }
                ]
            }
        )

        def fake_urlopen_all_until_latest(req, timeout=None):
            called_urls.append(req.full_url)
            self.assertEqual(req.get_header("X-goog-api-key"), fake_key)
            if "gemini-flash-latest" not in req.full_url:
                raise urllib.error.HTTPError(
                    req.full_url, 404, "Not Found", hdrs=None, fp=io.BytesIO(b"not found")
                )
            return _gemini_response_with_text(valid_json)

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen_all_until_latest):
            highlights, source = clipper.analyze_highlights(
                segments=segs,
                video_duration=100.0,
                target_duration=30,
                max_highlights=3,
                ai_enabled=True,
                api_key=fake_key,
                model="gemini-3.5-flash-lite",
            )

        self.assertEqual(source, "gemini")
        self.assertEqual(len(highlights), 1)
        # Deduplicated: gemini-3.5-flash-lite tidak dipanggil dua kali
        self.assertEqual(
            [u.split("/models/")[1].split(":")[0] for u in called_urls],
            ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-flash-latest"],
        )


class TestGeminiFallbackToLocal(unittest.TestCase):
    def test_http_429_falls_back_smoothly_to_local(self):
        segs = _make_sample_segments()

        def raise_429(req, timeout=None):
            raise urllib.error.HTTPError(
                req.full_url, 429, "Too Many Requests", hdrs=None, fp=io.BytesIO(b"quota exceeded")
            )

        with mock.patch("urllib.request.urlopen", side_effect=raise_429):
            highlights, source = clipper.analyze_highlights(
                segments=segs,
                video_duration=100.0,
                target_duration=35,
                max_highlights=3,
                ai_enabled=True,
                api_key="TEST_FAKE_KEY_429",
            )

        self.assertEqual(source, "local")
        self.assertGreater(len(highlights), 0)
        for h in highlights:
            self.assertIn("niche", h)
            self.assertTrue(bool(h["niche"]))

    def test_network_error_falls_back_smoothly_to_local(self):
        segs = _make_sample_segments()

        with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError("connection timed out")):
            highlights, source = clipper.analyze_highlights(
                segments=segs,
                video_duration=100.0,
                target_duration=35,
                max_highlights=3,
                ai_enabled=True,
                api_key="TEST_FAKE_KEY_NET",
            )

        self.assertEqual(source, "local")
        self.assertGreater(len(highlights), 0)
        for h in highlights:
            self.assertIn("niche", h)
            self.assertTrue(bool(h["niche"]))

    def test_corrupt_json_falls_back_smoothly_to_local(self):
        segs = _make_sample_segments()

        with mock.patch(
            "urllib.request.urlopen",
            return_value=_gemini_response_with_text("{not valid json ::: ["),
        ):
            highlights, source = clipper.analyze_highlights(
                segments=segs,
                video_duration=100.0,
                target_duration=35,
                max_highlights=3,
                ai_enabled=True,
                api_key="TEST_FAKE_KEY_BADJSON",
            )

        self.assertEqual(source, "local")
        self.assertGreater(len(highlights), 0)
        for h in highlights:
            self.assertIn("niche", h)
            self.assertTrue(bool(h["niche"]))

    def test_empty_key_uses_local_without_network_call(self):
        segs = _make_sample_segments()
        with mock.patch.dict(os.environ, {"GEMINI_API_KEY": ""}, clear=False):
            with mock.patch("urllib.request.urlopen") as mocked_open:
                highlights, source = clipper.analyze_highlights(
                    segments=segs,
                    video_duration=100.0,
                    target_duration=35,
                    max_highlights=3,
                    ai_enabled=True,
                    api_key="",
                )

        mocked_open.assert_not_called()
        self.assertEqual(source, "local")
        self.assertGreater(len(highlights), 0)
        for h in highlights:
            self.assertIn("niche", h)
            self.assertTrue(bool(h["niche"]))

    def test_ai_enabled_false_uses_local_without_network_call(self):
        segs = _make_sample_segments()
        with mock.patch("urllib.request.urlopen") as mocked_open:
            highlights, source = clipper.analyze_highlights(
                segments=segs,
                video_duration=100.0,
                target_duration=35,
                max_highlights=3,
                ai_enabled=False,
                api_key="TEST_FAKE_KEY_DISABLED",
            )

        mocked_open.assert_not_called()
        self.assertEqual(source, "local")
        self.assertGreater(len(highlights), 0)
        for h in highlights:
            self.assertIn("niche", h)
            self.assertTrue(bool(h["niche"]))


class TestGeminiUsageRecording(unittest.TestCase):
    def test_records_usage_metadata_and_ignores_missing(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "gemini-usage.json")
            with mock.patch.dict(os.environ, {"URUS_KLIP_GEMINI_USAGE_PATH": path}, clear=False):
                clipper.record_gemini_usage({"candidates": []}, "gemini-3.5-flash-lite")
                self.assertFalse(Path(path).exists())
                clipper.record_gemini_usage(
                    {
                        "usageMetadata": {
                            "promptTokenCount": 12,
                            "candidatesTokenCount": 4,
                            "thoughtsTokenCount": 1,
                            "totalTokenCount": 17,
                        }
                    },
                    "gemini-3.5-flash-lite",
                    "analisis",
                )
            data = json.loads(Path(path).read_text(encoding="utf-8"))
            self.assertEqual(len(data["records"]), 1)
            self.assertEqual(data["records"][0]["source"], "analisis")
            self.assertEqual(data["records"][0]["totalTokenCount"], 17)
            self.assertNotIn("api_key", json.dumps(data))
            self.assertTrue(data["startedAt"])


class TestGeminiProgressAndDeadline(unittest.TestCase):
    def test_progress_reports_fallback_models_and_local_switch_without_leaking_key(self):
        segs = _make_sample_segments()
        fake_key = "TEST_SECRET_KEY_MUST_NOT_LEAK_XYZ"
        emitted = []

        def fake_emit(pct, stage):
            emitted.append((pct, stage))

        def fake_urlopen(req, timeout=None):
            if "gemini-3.5-flash-lite" in req.full_url:
                raise urllib.error.HTTPError(
                    req.full_url, 503, "Service Unavailable", hdrs=None, fp=io.BytesIO(b"overloaded")
                )
            raise TimeoutError("timed out")

        with mock.patch.object(clipper, "emit_progress", side_effect=fake_emit):
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                highlights, source = clipper.analyze_highlights(
                    segments=segs,
                    video_duration=100.0,
                    target_duration=35,
                    max_highlights=3,
                    ai_enabled=True,
                    api_key=fake_key,
                    model="gemini-3.5-flash-lite",
                    gemini_total_timeout=5.0,
                    gemini_attempt_timeout=2.0,
                )

        self.assertEqual(source, "local")
        self.assertGreater(len(highlights), 0)
        stages = [s for _, s in emitted]
        self.assertTrue(any("gemini-3.5-flash" in s and "HTTP 503" in s for s in stages), stages)
        self.assertTrue(any("gemini-flash-latest" in s and "waktu habis" in s for s in stages), stages)
        self.assertTrue(any("beralih ke analisis lokal" in s.lower() for s in stages), stages)
        for _, stage in emitted:
            self.assertNotIn(fake_key, stage)

    def test_wall_clock_deadline_caps_hung_urlopen_and_stops_extra_calls(self):
        import time as _time

        segs = _make_sample_segments()
        called_models = []
        emitted = []

        def hung_urlopen(req, timeout=None):
            # Simulasikan socket urllib yang mengabaikan parameter timeout dan menggantung lama.
            called_models.append(req.full_url.split("/models/")[1].split(":")[0])
            _time.sleep(2.0)
            raise TimeoutError("late")

        t0 = _time.monotonic()
        with mock.patch.object(clipper, "emit_progress", side_effect=lambda p, s: emitted.append((p, s))):
            with mock.patch("urllib.request.urlopen", side_effect=hung_urlopen):
                highlights, source = clipper.analyze_highlights(
                    segments=segs,
                    video_duration=100.0,
                    target_duration=35,
                    max_highlights=3,
                    ai_enabled=True,
                    api_key="TEST_FAKE_KEY_DEADLINE",
                    model="gemini-3.5-flash-lite",
                    gemini_total_timeout=0.35,
                    gemini_attempt_timeout=0.25,
                )
        elapsed = _time.monotonic() - t0

        self.assertEqual(source, "local")
        self.assertGreater(len(highlights), 0)
        # Harus selesai dekat dengan deadline 0.35 detik (jauh di bawah 2.0 detik per call).
        self.assertLess(elapsed, 1.0, f"deadline wall-clock tidak bekerja: {elapsed:.2f}s")
        # Tidak boleh memanggil semua 3 model jika sisa waktu sudah habis.
        self.assertLessEqual(len(called_models), 2, called_models)
        self.assertTrue(any("beralih ke analisis lokal" in s.lower() for _, s in emitted), emitted)

    def test_default_gemini_timeouts_are_strictly_bounded(self):
        self.assertGreaterEqual(clipper.DEFAULT_GEMINI_TOTAL_TIMEOUT_SEC, 60.0)
        self.assertLessEqual(clipper.DEFAULT_GEMINI_TOTAL_TIMEOUT_SEC, 75.0)
        self.assertLess(clipper.DEFAULT_GEMINI_ATTEMPT_TIMEOUT_SEC, clipper.DEFAULT_GEMINI_TOTAL_TIMEOUT_SEC)


if __name__ == "__main__":
    unittest.main()
