#!/usr/bin/env python3
"""Unit tests for Urus Klip visual overlays, TTF fonts, hook titles, emphasis, and FFmpeg/libass pipeline."""

import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image, ImageFont

import sys

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import clipper


class TestClipperFonts(unittest.TestCase):
    def test_required_ttf_fonts_valid_and_loadable(self):
        fonts_dir = clipper.FONTS_DIR
        self.assertTrue(fonts_dir.is_dir(), f"Folder font tidak ditemukan: {fonts_dir}")
        ttf_files = sorted(fonts_dir.glob("*.ttf"))
        self.assertGreaterEqual(len(ttf_files), 3, "Minimal 3 file TTF harus tersedia di engine/fonts/")

        valid_headers = {b"\x00\x01\x00\x00", b"OTTO", b"true", b"typ1"}
        for p in ttf_files:
            size = p.stat().st_size
            self.assertGreater(size, 30_000, f"Ukuran font terlalu kecil (kemungkinan korup): {p.name}")
            header = p.read_bytes()[:4]
            self.assertIn(header, valid_headers, f"Header biner TTF/OTF tidak valid pada {p.name}: {header!r}")
            font = ImageFont.truetype(str(p), 40)
            self.assertIsNotNone(font.getname())

        # Pastikan ketiga loader utama berhasil memuat dari engine/fonts
        f_anton = clipper.load_font(clipper.ANTON_FONT_CANDIDATES, 48)
        f_black = clipper.load_font(clipper.MONTSERRAT_BLACK_CANDIDATES, 48)
        f_ebold = clipper.load_font(clipper.MONTSERRAT_EXTRABOLD_CANDIDATES, 36)
        self.assertIsNotNone(f_anton)
        self.assertIsNotNone(f_black)
        self.assertIsNotNone(f_ebold)


class TestHookTitleAndEmphasis(unittest.TestCase):
    def test_make_hook_title_removes_raw_fillers(self):
        t1 = clipper.make_hook_title("E aku takut lupa kan ini apa tadi?")
        words1 = t1.split()
        self.assertGreaterEqual(len(words1), 4)
        self.assertLessEqual(len(words1), 9)
        self.assertNotIn("takut lupa", t1.lower())
        self.assertNotIn("apa tadi", t1.lower())
        self.assertFalse(t1.lower().startswith("e "))

        t1_ctx = clipper.make_hook_title(
            "E aku takut lupa kan ini apa tadi?",
            source_title="Rahasia Bisnis Kopi Omzet Ratusan Juta",
        )
        self.assertIn("kopi", t1_ctx.lower())
        self.assertNotIn("takut lupa", t1_ctx.lower())

        t2 = clipper.make_hook_title(
            "E aku takut lupa kan ini apa tadi? Ternyata rahasia sukses bisnis kopi itu di konsistensi rasa."
        )
        self.assertGreaterEqual(len(t2.split()), 4)
        self.assertLessEqual(len(t2.split()), 9)
        self.assertNotIn("takut lupa", t2.lower())
        self.assertIn("kopi", t2.lower())

        t3 = clipper.make_hook_title("16 gr proteinnya. Dok, kalau bisulan gimana, Dok?")
        self.assertGreaterEqual(len(t3.split()), 4)
        self.assertLessEqual(len(t3.split()), 9)
        self.assertNotIn("dok", t3.lower())
        self.assertNotIn("16 gr proteinnya.", t3.lower())
        self.assertIn("bisulan", t3.lower())

        t4 = clipper.make_hook_title("Nah jadi gini, banyak orang rugi besar karena salah pilih lokasi usaha.")
        self.assertFalse(t4.lower().startswith("nah"))
        self.assertFalse(t4.lower().startswith("jadi"))
        self.assertGreaterEqual(len(t4.split()), 4)
        self.assertLessEqual(len(t4.split()), 9)

    def test_make_hook_title_natural_sleep_and_number_range(self):
        t = clipper.make_hook_title("Tidurnya kurang terus hanya 3 sampai 2 jam")
        low = t.lower()
        words = t.split()
        self.assertGreaterEqual(len(words), 4)
        self.assertLessEqual(len(words), 8)
        self.assertNotIn("terus", low)
        self.assertNotIn("hanya", low)
        self.assertNotIn("3 sampai 2", low)
        self.assertIn("tidur kurang", low)
        self.assertIn("2-3 jam", low)

        # Pastikan tag non-ucapan juga hilang sebelum pembuatan judul
        t_tagged = clipper.make_hook_title("[TERTAWA] (musik) Tidurnya kurang terus hanya 3 sampai 2 jam \u266a")
        self.assertNotIn("tertawa", t_tagged.lower())
        self.assertNotIn("musik", t_tagged.lower())
        self.assertNotIn("\u266a", t_tagged)
        self.assertIn("2-3 jam", t_tagged.lower())

    def test_strip_non_speech_tags_and_subtitle_pipelines(self):
        import json

        # 1. Pembersihan langsung berbagai tag non-ucapan & simbol nada
        self.assertEqual(clipper.strip_non_speech_tags("[TERTAWA] KAYAK GUE DI"), "KAYAK GUE DI")
        self.assertEqual(clipper.strip_non_speech_tags("[Tertawa]"), "")
        self.assertEqual(clipper.strip_non_speech_tags("[Musik]"), "")
        self.assertEqual(clipper.strip_non_speech_tags("[Tepuk tangan]"), "")
        self.assertEqual(clipper.strip_non_speech_tags("[Music] Halo [Laughter] [Applause]"), "Halo")
        self.assertEqual(clipper.strip_non_speech_tags("(tertawa) iya bener (musik)"), "iya bener")
        self.assertEqual(clipper.strip_non_speech_tags("\u266a Selamat pagi \u266b"), "Selamat pagi")
        self.assertEqual(clipper.strip_non_speech_tags("\u266a \u266b \u266c"), "")
        self.assertEqual(clipper.strip_non_speech_tags("[Suara pintu terbuka] Masuk dulu"), "Masuk dulu")
        # Ucapan biasa yang memakai tanda kurung tetap aman
        normal_paren = "Vitamin D (sekitar 1000 IU) sangat penting"
        self.assertEqual(clipper.strip_non_speech_tags(normal_paren), normal_paren)

        # 2. Jalur json3 (termasuk tag multi-token '[Tepuk' + 'tangan]') & VTT
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            j3 = tmp_dir / "sample.id.json3"
            j3.write_text(
                json.dumps({
                    "events": [
                        {
                            "tStartMs": 0,
                            "dDurationMs": 2000,
                            "segs": [
                                {"utf8": "[TERTAWA]"},
                                {"utf8": " kayak", "tOffsetMs": 300},
                                {"utf8": " gue", "tOffsetMs": 600},
                                {"utf8": " di", "tOffsetMs": 900},
                            ],
                        },
                        {
                            "tStartMs": 2200,
                            "dDurationMs": 1500,
                            "segs": [
                                {"utf8": "[Tepuk"},
                                {"utf8": " tangan]", "tOffsetMs": 400},
                            ],
                        },
                        {
                            "tStartMs": 4000,
                            "dDurationMs": 1500,
                            "segs": [{"utf8": "\u266a [Musik] \u266b"}],
                        },
                    ]
                }),
                encoding="utf-8",
            )
            j3_segs = clipper._parse_json3(j3)
            j3_text = " ".join(s["text"] for s in j3_segs)
            self.assertEqual(j3_text, "kayak gue di")

            vtt = tmp_dir / "sample.id.vtt"
            vtt.write_text(
                "WEBVTT\n\n"
                "00:00:00.000 --> 00:00:01.500\n[Musik]\n\n"
                "00:00:01.500 --> 00:00:03.000\n(tertawa) Halo semua \u266a\n\n"
                "00:00:03.000 --> 00:00:04.500\n(musik)\n",
                encoding="utf-8",
            )
            vtt_segs = clipper._parse_vtt_srt(vtt)
            self.assertEqual(len(vtt_segs), 1)
            self.assertEqual(vtt_segs[0]["text"], "Halo semua")

            # 3. Jalur customSubtitles + generate_ass_file (baris kosong hilang & tag tidak ikut dirender)
            custom_subs = [
                {"start": 0.0, "end": 1.0, "text": "[Tertawa]"},
                {"start": 1.0, "end": 2.0, "text": "[Musik] \u266a"},
                {"start": 2.0, "end": 3.5, "text": "[TERTAWA] KAYAK GUE DI (musik)"},
                {"start": 3.5, "end": 4.5, "text": "(tertawa)"},
            ]
            sanitized = clipper.sanitize_subtitle_entries(custom_subs)
            self.assertEqual(len(sanitized), 1)
            self.assertEqual(sanitized[0]["text"], "KAYAK GUE DI")

            ass_path = tmp_dir / "clean.ass"
            clipper.generate_ass_file(
                ass_path=ass_path,
                out_w=720,
                out_h=1280,
                duration_sec=5.0,
                title="JUDUL",
                show_title=True,
                subtitle_enabled=True,
                subtitle_style="hijau",
                subtitle_size="md",
                subtitle_position="bottom",
                subtitles=custom_subs,
            )
            ass_content = ass_path.read_text(encoding="utf-8")
            self.assertIn("KAYAK", ass_content)
            self.assertIn("GUE", ass_content)
            self.assertNotIn("TERTAWA", ass_content)
            self.assertNotIn("MUSIK", ass_content)
            self.assertNotIn("\u266a", ass_content)
            self.assertNotIn("[", ass_content.split("[Events]", 1)[1])

    def test_parse_title_emphasis_explicit_asterisks(self):
        tokens = clipper.parse_title_emphasis("PEMBERSIHAN *RIBUAN POLISI* TERKAIT *KASUS MAKAR*")
        self.assertEqual(
            tokens,
            [
                ("PEMBERSIHAN", False),
                ("RIBUAN", True),
                ("POLISI", True),
                ("TERKAIT", False),
                ("KASUS", True),
                ("MAKAR", True),
            ],
        )
        for word, _ in tokens:
            self.assertNotIn("*", word)

    def test_parse_title_emphasis_auto_avoids_stopwords(self):
        forbidden = {"yang", "dan", "di", "ke", "dari", "terkait", "kalau", "ini", "itu", "untuk", "akan", "bisa", "ada"}
        samples = [
            "PEMBERSIHAN RIBUAN POLISI TERKAIT KASUS MAKAR",
            "16 GR PROTEIN YANG PENTING UNTUK TUBUH",
            "RAHASIA SUKSES BISNIS KOPI DI ERA DIGITAL",
            "KESALAHAN FATAL YANG SERING TERJADI PADA PEMULA",
        ]
        for s in samples:
            tokens = clipper.parse_title_emphasis(s)
            accented = [w for w, acc in tokens if acc]
            self.assertGreater(len(accented), 0, f"Harus ada kata aksen pada: {s}")
            self.assertLess(len(accented), len(tokens), f"Tidak boleh menyorot semua kata pada: {s}")
            for w in accented:
                norm = clipper._norm_word(w)
                self.assertNotIn(norm, forbidden, f"Stopword '{w}' tidak boleh dipilih sebagai aksen pada: {s}")

        # Cek khusus frasa angka dipilih
        t_num = clipper.parse_title_emphasis("16 GR PROTEIN YANG PENTING UNTUK TUBUH")
        acc_num = {w for w, acc in t_num if acc}
        self.assertIn("16", acc_num)
        self.assertIn("GR", acc_num)
        self.assertIn("PROTEIN", acc_num)


class TestOverlayRendering(unittest.TestCase):
    def test_color_frame_layer_dimensions_and_gradient(self):
        img = clipper.render_color_frame_layer(720, 1280, frame_color="#047857")
        self.assertEqual(img.mode, "RGBA")
        self.assertEqual(img.size, (720, 1280))
        arr = np.array(img)
        # Bagian paling bawah pekat (~225)
        self.assertGreaterEqual(int(arr[1279, 360, 3]), 210)
        # Tengah frame (y=640, x=360) transparan penuh (0)
        self.assertEqual(int(arr[640, 360, 3]), 0)
        # Tepi kiri/kanan/atas memiliki tint lembut (~35-50)
        self.assertGreaterEqual(int(arr[300, 0, 3]), 30)
        self.assertLessEqual(int(arr[300, 0, 3]), 60)
        self.assertGreaterEqual(int(arr[0, 360, 3]), 30)
        self.assertLessEqual(int(arr[0, 360, 3]), 60)
        # Warna RGB sesuai #047857 (4, 120, 87)
        self.assertEqual(tuple(int(x) for x in arr[1279, 360, :3]), (4, 120, 87))

    def test_bottom_white_card_overlay_png(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_png = Path(tmp) / "bottom_card.png"
            img, metrics = clipper.render_clip_overlay_png(
                out_path=out_png,
                width=720,
                height=1280,
                frame_enabled=True,
                frame_color="#047857",
                title="PEMBERSIHAN *RIBUAN POLISI* TERKAIT *KASUS MAKAR*",
                title_format="bottom_white_card",
                title_bg_color="#FFFFFF",
                title_text_color="#111111",
                title_accent_color="#C81E1E",
            )
            self.assertTrue(out_png.is_file())
            self.assertEqual(img.mode, "RGBA")
            self.assertEqual(img.size, (720, 1280))
            self.assertGreater(metrics["bottomOccupiedPx"], 120)
            self.assertGreaterEqual(metrics["lineCount"], 1)
            self.assertLessEqual(metrics["lineCount"], 3)

            arr = np.array(img)
            # Pastikan ada piksel kartu putih (#FFFFFF) di area bawah
            bottom_area = arr[900:1240, 40:680]
            white_mask = (
                (bottom_area[:, :, 0] > 245)
                & (bottom_area[:, :, 1] > 245)
                & (bottom_area[:, :, 2] > 245)
                & (bottom_area[:, :, 3] > 245)
            )
            self.assertGreater(int(white_mask.sum()), 10_000)

            # Pastikan ada piksel aksen merah (#C81E1E) dan piksel teks hitam (#111111) di dalam kartu
            red_mask = (
                (bottom_area[:, :, 0] > 170)
                & (bottom_area[:, :, 1] < 60)
                & (bottom_area[:, :, 2] < 60)
                & (bottom_area[:, :, 3] > 200)
            )
            dark_mask = (
                (bottom_area[:, :, 0] < 45)
                & (bottom_area[:, :, 1] < 45)
                & (bottom_area[:, :, 2] < 45)
                & (bottom_area[:, :, 3] > 200)
            )
            self.assertGreater(int(red_mask.sum()), 200, "Teks aksen merah harus tergambar pada kotak putih bawah")
            self.assertGreater(int(dark_mask.sum()), 200, "Teks hitam utama harus tergambar pada kotak putih bawah")

    def test_top_quote_overlay_png(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_png = Path(tmp) / "top_quote.png"
            img, metrics = clipper.render_clip_overlay_png(
                out_path=out_png,
                width=720,
                height=1280,
                frame_enabled=True,
                frame_color="#1E3A8A",
                title="Rahasia Sukses Bisnis Kopi Ada di Konsistensi Rasa",
                title_format="top_quote",
                title_bg_color="#FFFFFF",
                title_text_color="#111111",
                title_accent_color="#FFD600",
            )
            self.assertTrue(out_png.is_file())
            self.assertEqual(img.mode, "RGBA")
            self.assertEqual(img.size, (720, 1280))
            self.assertGreater(metrics["topOccupiedPx"], 200)
            self.assertLessEqual(metrics["lineCount"], 3)

            arr = np.array(img)
            # Pastikan badge kutip kuning (#FFD600) ada di area kiri atas
            top_left = arr[90:220, 30:140]
            yellow_mask = (
                (top_left[:, :, 0] > 235)
                & (top_left[:, :, 1] > 195)
                & (top_left[:, :, 2] < 40)
                & (top_left[:, :, 3] > 240)
            )
            self.assertGreater(int(yellow_mask.sum()), 1_500, "Badge kutip kuning harus tergambar di kiri atas")

            # Pastikan strip teks di bawah badge berwarna PUTIH (#FFFFFF), BUKAN kuning!
            strip_area = arr[185:360, 40:660]
            strip_white_mask = (
                (strip_area[:, :, 0] > 245)
                & (strip_area[:, :, 1] > 245)
                & (strip_area[:, :, 2] > 245)
                & (strip_area[:, :, 3] > 245)
            )
            strip_yellow_mask = (
                (strip_area[:, :, 0] > 235)
                & (strip_area[:, :, 1] > 195)
                & (strip_area[:, :, 2] < 40)
                & (strip_area[:, :, 3] > 240)
            )
            self.assertGreater(int(strip_white_mask.sum()), 8_000, "Strip teks top_quote harus putih #FFFFFF")
            self.assertEqual(
                int(strip_yellow_mask.sum()),
                0,
                "Strip teks top_quote tidak boleh kuning jika titleBgColor=#FFFFFF",
            )

    def test_top_quote_respects_explicit_yellow_bg_when_user_chooses_it(self):
        img, metrics = clipper.render_clip_overlay_png(
            out_path=None,
            width=720,
            height=1280,
            frame_enabled=False,
            title="Tidur Kurang 2-3 Jam Berbahaya",
            title_format="top_quote",
            title_bg_color="#FFD600",
            title_text_color="#111111",
            title_accent_color="#FFD600",
        )
        self.assertGreater(metrics["topOccupiedPx"], 200)
        arr = np.array(img)
        strip_area = arr[185:360, 40:660]
        strip_yellow_mask = (
            (strip_area[:, :, 0] > 235)
            & (strip_area[:, :, 1] > 195)
            & (strip_area[:, :, 2] < 40)
            & (strip_area[:, :, 3] > 240)
        )
        self.assertGreater(
            int(strip_yellow_mask.sum()),
            5_000,
            "Strip teks top_quote harus kuning saat user memang memilih titleBgColor=#FFD600",
        )

    def test_bottom_white_card_has_white_bottom_card_and_no_top_yellow_quote(self):
        img, metrics = clipper.render_clip_overlay_png(
            out_path=None,
            width=720,
            height=1280,
            frame_enabled=False,
            title="Tidur Kurang *2-3 Jam* Berbahaya Untuk Tubuh",
            title_format="bottom_white_card",
            title_size="medium",
            title_bg_color="#FFFFFF",
            title_text_color="#111111",
            title_accent_color="#C81E1E",
        )
        self.assertEqual(metrics["titleFormat"], "bottom_white_card")
        self.assertGreater(metrics["bottomOccupiedPx"], 120)
        self.assertEqual(metrics["topOccupiedPx"], 0)

        arr = np.array(img)
        # Area atas harus sepenuhnya transparan (tidak ada badge/strip Quote Atas kuning)
        top_area = arr[0:450, :]
        self.assertEqual(int(top_area[:, :, 3].max()), 0, "Format bottom_white_card tidak boleh menggambar di area atas")

        # Area bawah harus memiliki kartu putih (#FFFFFF) + teks hitam + aksen merah, tanpa kuning
        bottom_area = arr[900:1240, 40:680]
        white_mask = (
            (bottom_area[:, :, 0] > 245)
            & (bottom_area[:, :, 1] > 245)
            & (bottom_area[:, :, 2] > 245)
            & (bottom_area[:, :, 3] > 245)
        )
        yellow_mask = (
            (bottom_area[:, :, 0] > 235)
            & (bottom_area[:, :, 1] > 195)
            & (bottom_area[:, :, 2] < 40)
            & (bottom_area[:, :, 3] > 240)
        )
        self.assertGreater(int(white_mask.sum()), 10_000)
        self.assertEqual(int(yellow_mask.sum()), 0)

    def test_none_format_with_frame_has_no_title_pixels(self):
        img_frame_only, metrics = clipper.render_clip_overlay_png(
            out_path=None,
            width=720,
            height=1280,
            frame_enabled=True,
            frame_color="#047857",
            title="Judul Ini Tidak Boleh Muncul",
            title_format="none",
        )
        self.assertEqual(metrics["titleFormat"], "none")
        self.assertEqual(metrics["bottomOccupiedPx"], 0)
        self.assertEqual(metrics["topOccupiedPx"], 0)
        arr = np.array(img_frame_only)
        # Tidak ada kartu putih atau badge kuning di mana pun
        white_mask = (
            (arr[:, :, 0] > 240) & (arr[:, :, 1] > 240) & (arr[:, :, 2] > 240) & (arr[:, :, 3] > 200)
        )
        yellow_mask = (
            (arr[:, :, 0] > 235) & (arr[:, :, 1] > 195) & (arr[:, :, 2] < 40) & (arr[:, :, 3] > 200)
        )
        self.assertEqual(int(white_mask.sum()), 0)
        self.assertEqual(int(yellow_mask.sum()), 0)

    def test_none_format_without_frame_is_transparent(self):
        img, metrics = clipper.render_clip_overlay_png(
            out_path=None,
            width=720,
            height=1280,
            frame_enabled=False,
            title="Judul Tidak Tampil",
            title_format="none",
        )
        self.assertEqual(img.mode, "RGBA")
        self.assertEqual(img.size, (720, 1280))
        self.assertEqual(metrics["bottomOccupiedPx"], 0)
        self.assertEqual(int(np.array(img)[:, :, 3].max()), 0)

    def test_title_size_scales_bottom_white_card_and_top_quote(self):
        # 1. Kotak Putih Bawah: small < medium < large (fontSize & bottomOccupiedPx)
        bottom_metrics = {}
        for sz in ("small", "medium", "large"):
            img, m = clipper.render_clip_overlay_png(
                out_path=None,
                width=720,
                height=1280,
                frame_enabled=False,
                title="PEMBERSIHAN *RIBUAN POLISI* TERKAIT *KASUS MAKAR*",
                title_format="bottom_white_card",
                title_size=sz,
            )
            self.assertEqual(img.size, (720, 1280))
            self.assertEqual(m["titleSize"], sz)
            self.assertLessEqual(m["lineCount"], 3)
            self.assertLessEqual(m["bottomOccupiedPx"], int(1280 * 0.45))
            bottom_metrics[sz] = m

        self.assertLess(bottom_metrics["small"]["fontSize"], bottom_metrics["medium"]["fontSize"])
        self.assertLess(bottom_metrics["medium"]["fontSize"], bottom_metrics["large"]["fontSize"])
        self.assertLess(bottom_metrics["small"]["bottomOccupiedPx"], bottom_metrics["medium"]["bottomOccupiedPx"])
        self.assertLess(bottom_metrics["medium"]["bottomOccupiedPx"], bottom_metrics["large"]["bottomOccupiedPx"])

        # 2. Quote Atas: small < medium < large (fontSize & topOccupiedPx), strip tetap putih #FFFFFF
        quote_metrics = {}
        for sz in ("small", "medium", "large"):
            img, m = clipper.render_clip_overlay_png(
                out_path=None,
                width=720,
                height=1280,
                frame_enabled=False,
                title="Rahasia Sukses Bisnis Kopi Ada di Konsistensi Rasa",
                title_format="top_quote",
                title_bg_color="#FFFFFF",
                title_text_color="#111111",
                title_accent_color="#FFD600",
                title_size=sz,
            )
            self.assertEqual(img.size, (720, 1280))
            self.assertEqual(m["titleSize"], sz)
            self.assertLessEqual(m["lineCount"], 3)
            self.assertLessEqual(m["topOccupiedPx"], int(1280 * 0.46))
            quote_metrics[sz] = m

        self.assertLess(quote_metrics["small"]["fontSize"], quote_metrics["medium"]["fontSize"])
        self.assertLess(quote_metrics["medium"]["fontSize"], quote_metrics["large"]["fontSize"])
        self.assertLess(quote_metrics["small"]["topOccupiedPx"], quote_metrics["medium"]["topOccupiedPx"])
        self.assertLess(quote_metrics["medium"]["topOccupiedPx"], quote_metrics["large"]["topOccupiedPx"])

    def test_ass_subtitle_lifts_above_white_card_and_uses_montserrat(self):
        with tempfile.TemporaryDirectory() as tmp:
            ass_path = Path(tmp) / "test.ass"
            overlay_metrics = {"titleFormat": "bottom_white_card", "bottomOccupiedPx": 240, "topOccupiedPx": 0}
            clipper.generate_ass_file(
                ass_path=ass_path,
                out_w=720,
                out_h=1280,
                duration_sec=5.0,
                title="JUDUL TES",
                show_title=True,
                subtitle_enabled=True,
                subtitle_style="hijau",
                subtitle_size="md",
                subtitle_position="bottom",
                subtitles=[{"start": 0.0, "end": 2.5, "text": "Ini poin penting sekali"}],
                overlay_metrics=overlay_metrics,
            )
            content = ass_path.read_text(encoding="utf-8")
            self.assertIn("Style: Sub,Montserrat Black,", content)
            self.assertNotIn("TitleHook", content)
            self.assertIn("&H0055FF22&", content)  # Hijau neon #22FF55
            m = re.search(r"Style: Sub,[^\n]+", content)
            self.assertIsNotNone(m)
            fields = m.group(0).split(",")
            margin_v = int(fields[21])
            self.assertGreaterEqual(margin_v, 240 + 36, f"MarginV ({margin_v}) harus di atas kartu putih + jarak aman")

    def test_ffmpeg_overlay_and_libass_fontsdir_smoke(self):
        """Verifikasi FFmpeg dapat mengompositkan overlay PNG + subtitle libass fontsdir=engine/fonts tanpa error."""
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src = tmp_dir / "src.mp4"
            overlay_png = tmp_dir / "overlay.png"
            ass_path = tmp_dir / "sub.ass"
            out_mp4 = tmp_dir / "out.mp4"
            thumb_jpg = tmp_dir / "clip-1_thumb.jpg"

            # Buat video sumber sintetis 1 detik 1280x720
            mk = subprocess.run(
                [
                    "ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=1280x720:rate=25",
                    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "1",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", str(src),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            self.assertEqual(mk.returncode, 0, f"Gagal membuat video uji: {mk.stderr[-300:]}")

            _, metrics = clipper.render_clip_overlay_png(
                out_path=overlay_png,
                width=720,
                height=1280,
                frame_enabled=True,
                frame_color="#047857",
                title="PEMBERSIHAN *RIBUAN POLISI* TERKAIT *KASUS MAKAR*",
                title_format="bottom_white_card",
            )
            clipper.generate_ass_file(
                ass_path=ass_path,
                out_w=720,
                out_h=1280,
                duration_sec=1.0,
                title="PEMBERSIHAN RIBUAN POLISI",
                show_title=True,
                subtitle_enabled=True,
                subtitle_style="hijau",
                subtitle_size="md",
                subtitle_position="bottom",
                subtitles=[{"start": 0.0, "end": 1.0, "text": "Fakta penting hari ini"}],
                overlay_metrics=metrics,
            )
            sub_filter = clipper.build_subtitles_filter(ass_path)
            fc = (
                f"[0:v]crop=404:720:438:0,scale=720:1280:flags=lanczos,setsar=1[vbase];"
                f"[vbase][1:v]overlay=0:0:format=auto[vov];"
                f"[vov]{sub_filter}[vout]"
            )
            rn = subprocess.run(
                [
                    "ffmpeg", "-y", "-i", str(src), "-i", str(overlay_png),
                    "-filter_complex", fc, "-map", "[vout]", "-map", "0:a?",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", str(out_mp4),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            self.assertEqual(rn.returncode, 0, f"FFmpeg overlay+libass gagal: {rn.stderr[-500:]}")
            self.assertTrue(out_mp4.is_file() and out_mp4.stat().st_size > 10_000)

            ok_thumb = clipper.generate_clip_thumbnail(
                source_path=src,
                thumb_path=thumb_jpg,
                start_sec=0.0,
                end_sec=1.0,
                out_w=720,
                out_h=1280,
                face_focus="center",
                frame_enabled=True,
                frame_color="#047857",
            )
            self.assertTrue(ok_thumb and thumb_jpg.is_file())
            with Image.open(thumb_jpg) as ti:
                self.assertEqual(ti.size, (720, 1280))


if __name__ == "__main__":
    unittest.main()
