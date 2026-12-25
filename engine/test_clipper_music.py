#!/usr/bin/env python3
"""Unit tests & FFmpeg smoke tests for permanent background music mixing in engine/clipper.py."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import clipper


class TestMusicAudioFilter(unittest.TestCase):
    def test_clamp_music_volume(self):
        self.assertEqual(clipper.clamp_music_volume(18), 18.0)
        self.assertEqual(clipper.clamp_music_volume(-10), 0.0)
        self.assertEqual(clipper.clamp_music_volume(150), 100.0)
        self.assertEqual(clipper.clamp_music_volume("bad", default=18), 18.0)

    def test_filter_with_source_audio_default_volume(self):
        fc, amap = clipper.build_music_audio_filter(
            music_input_idx=2,
            duration_sec=30.0,
            music_volume=18,
            has_source_audio=True,
        )
        self.assertEqual(amap, "[aout]")
        self.assertIn("[2:a]", fc)
        self.assertIn("atrim=0:30", fc)
        self.assertIn("volume=0.18", fc)
        self.assertIn("afade=t=in:st=0:d=0.6", fc)
        self.assertIn("afade=t=out:st=29.2:d=0.8", fc)
        self.assertIn("[0:a][bgmusic]amix=inputs=2:duration=first:dropout_transition=2:normalize=0", fc)
        self.assertIn("alimiter=limit=0.95[aout]", fc)

    def test_filter_without_source_audio_uses_music_only(self):
        fc, amap = clipper.build_music_audio_filter(
            music_input_idx=1,
            duration_sec=12.0,
            music_volume=40,
            has_source_audio=False,
        )
        self.assertEqual(amap, "[aout]")
        self.assertIn("[1:a]", fc)
        self.assertIn("volume=0.4", fc)
        self.assertIn("afade=t=in:st=0:d=0.6", fc)
        self.assertIn("afade=t=out:st=11.2:d=0.8", fc)
        self.assertNotIn("amix=", fc)
        self.assertIn("[bgmusic]alimiter=limit=0.95[aout]", fc)

    def test_filter_clamps_out_of_bounds_volume_and_short_clip(self):
        fc_hi, _ = clipper.build_music_audio_filter(1, duration_sec=0.8, music_volume=250, has_source_audio=True)
        self.assertIn("volume=1,", fc_hi)
        self.assertIn("afade=t=in:st=0:", fc_hi)
        self.assertIn("afade=t=out:st=", fc_hi)

        fc_lo, _ = clipper.build_music_audio_filter(1, duration_sec=5.0, music_volume=-20, has_source_audio=True)
        self.assertIn("volume=0,", fc_lo)


class TestMusicRenderSmoke(unittest.TestCase):
    def _make_test_audio(self, path: Path, dur: float = 0.6):
        proc = subprocess.run(
            [
                "ffmpeg", "-y", "-f", "lavfi", "-i", f"sine=frequency=440:duration={dur}",
                "-c:a", "libmp3lame", "-b:a", "96k", str(path),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, f"Gagal membuat audio uji: {proc.stderr[-300:]}")

    def _make_test_video(self, path: Path, dur: float = 2.0, with_audio: bool = True):
        cmd = ["ffmpeg", "-y", "-f", "lavfi", "-i", f"testsrc=duration={dur}:size=640x360:rate=25"]
        if with_audio:
            cmd += ["-f", "lavfi", "-i", f"sine=frequency=220:duration={dur}", "-c:a", "aac"]
        cmd += ["-t", str(dur), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(path)]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertEqual(proc.returncode, 0, f"Gagal membuat video uji: {proc.stderr[-300:]}")

    def test_cmd_render_mixes_looped_music_with_overlay_and_subtitle(self):
        """Smoke test render penuh: video 2s (dengan audio) + musik 0.6s (looped) + bingkai + judul + subtitle."""
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src = tmp_dir / "src.mp4"
            bgm = tmp_dir / "bgm_tiny.mp3"
            self._make_test_video(src, dur=2.2, with_audio=True)
            self._make_test_audio(bgm, dur=0.6)

            res = clipper.cmd_render({
                "jobDir": str(tmp_dir / "job1"),
                "sourcePath": str(src),
                "deleteSourceAfter": False,
                "clips": [
                    {
                        "id": "clip-bgm-1",
                        "startSec": 0.0,
                        "endSec": 2.0,
                        "title": "TES *MUSIK LATAR* HALUS",
                        "titleFormat": "bottom_white_card",
                        "titleSize": "medium",
                        "frameEnabled": True,
                        "frameColor": "#047857",
                        "subtitleEnabled": True,
                        "subtitleStyle": "hijau",
                        "customSubtitles": [{"start": 0.0, "end": 1.8, "text": "Halo tes musik latar"}],
                        "ratio": "9:16",
                        "quality": "480p",
                        "faceFocus": "center",
                        "musicEnabled": True,
                        "musicPath": str(bgm),
                        "musicVolume": 18,
                    }
                ],
            })
            self.assertTrue(res["ok"])
            self.assertEqual(len(res["clips"]), 1)
            clip_out = res["clips"][0]
            self.assertTrue(clip_out["musicEnabled"])
            self.assertEqual(clip_out["musicVolume"], 18)
            out_path = Path(clip_out["filePath"])
            self.assertTrue(out_path.is_file() and out_path.stat().st_size > 10_000)
            info = clipper.ffprobe_info(str(out_path))
            self.assertTrue(info["hasAudio"])
            self.assertGreaterEqual(info["duration"], 1.5)

    def test_cmd_render_video_without_source_audio_uses_music_only(self):
        """Smoke test: video tanpa audio + musik latar (dan tanpa overlay) menghasilkan video beraudio."""
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src = tmp_dir / "silent.mp4"
            bgm = tmp_dir / "bgm_tiny.mp3"
            self._make_test_video(src, dur=2.0, with_audio=False)
            self._make_test_audio(bgm, dur=0.6)
            self.assertFalse(clipper.ffprobe_info(str(src))["hasAudio"])

            res = clipper.cmd_render({
                "jobDir": str(tmp_dir / "job2"),
                "sourcePath": str(src),
                "deleteSourceAfter": False,
                "clips": [
                    {
                        "id": "clip-bgm-silent",
                        "startSec": 0.0,
                        "endSec": 1.8,
                        "title": "",
                        "titleFormat": "none",
                        "frameEnabled": False,
                        "subtitleEnabled": False,
                        "ratio": "16:9",
                        "quality": "480p",
                        "faceFocus": "center",
                        "musicEnabled": True,
                        "musicPath": str(bgm),
                        "musicVolume": 22,
                    }
                ],
            })
            self.assertTrue(res["ok"])
            out_path = Path(res["clips"][0]["filePath"])
            self.assertTrue(out_path.is_file())
            info = clipper.ffprobe_info(str(out_path))
            self.assertTrue(info["hasAudio"], "Video tanpa audio sumber harus memiliki audio dari musik latar")
            self.assertGreaterEqual(info["duration"], 1.4)


class TestLocalNicheClassification(unittest.TestCase):
    def test_classifies_built_in_niches(self):
        self.assertEqual(
            clipper.classify_niche_local(
                "Cerita penampakan hantu pocong di rumah kosong yang angker dan menyeramkan.",
                title="Kisah Horor Rumah Angker",
            ),
            "horor",
        )
        self.assertEqual(
            clipper.classify_niche_local(
                "Strategi bisnis online untuk menaikkan omzet jualan dan profit UMKM dengan modal kecil.",
                title="Cara Cuan Bisnis UMKM",
            ),
            "bisnis",
        )
        self.assertEqual(
            clipper.classify_niche_local(
                "Kurang tidur kronis merusak metabolisme dan meningkatkan risiko diabetes serta tekanan darah.",
                title="Bahaya Tidur Kurang 3 Jam",
            ),
            "kesehatan",
        )
        self.assertEqual(
            clipper.classify_niche_local(
                "Pembersihan ribuan polisi terkait kasus makar dan investigasi korupsi di pengadilan.",
                title="Kasus Makar dan Pengawasan Aparat",
            ),
            "berita",
        )
        self.assertEqual(
            clipper.classify_niche_local(
                "Tutorial belajar coding dan algoritma pemrograman untuk mahasiswa kuliah.",
                title="Belajar Algoritma Dasar",
            ),
            "edukasi",
        )
        self.assertEqual(
            clipper.classify_niche_local(
                "Pasangan yang selingkuh bikin patah hati dan hubungan pacaran berujung putus.",
                title="Tanda Pasangan Mulai Selingkuh",
            ),
            "cinta",
        )
        self.assertEqual(
            clipper.classify_niche_local(
                "Jangan menyerah saat gagal, bangun disiplin konsisten dan mindset pemenang demi impian.",
                title="Bangkit dari Kegagalan",
            ),
            "motivasi",
        )
        self.assertEqual(
            clipper.classify_niche_local(
                "Standup komedi receh yang kocak banget bikin penonton ngakak karena lawak absurd.",
                title="Momen Lucu Komika",
            ),
            "komedi",
        )
        self.assertEqual(
            clipper.classify_niche_local(
                "Curhatan sedih soal konflik warisan keluarga dengan mertua dan pengkhianatan ipar.",
                title="Drama Konflik Keluarga",
            ),
            "drama",
        )

    def test_neutral_text_and_substring_guard_falls_back_to_umum(self):
        # 'rajin' tidak boleh salah cocok dengan kata kunci 'jin' (horor)
        self.assertEqual(
            clipper.classify_niche_local("Hari ini cuaca cerah sekali dan dia sangat rajin menyapu halaman."),
            "umum",
        )
        self.assertEqual(clipper.classify_niche_local(""), "umum")

    def test_custom_niche_supported_and_umum_always_present(self):
        custom_niches = [
            {"id": "horor", "label": "Horor / Misteri"},
            {"id": "gaming", "label": "Gaming / Esports"},
        ]
        normalized = clipper.normalize_active_niches(custom_niches)
        self.assertEqual(normalized[0]["id"], "umum")
        self.assertEqual(
            clipper.classify_niche_local(
                "Turnamen esports gaming tahun ini makin seru untuk para pemain.",
                title="Tips Gaming Pro",
                active_niches=custom_niches,
            ),
            "gaming",
        )


if __name__ == "__main__":
    unittest.main()
