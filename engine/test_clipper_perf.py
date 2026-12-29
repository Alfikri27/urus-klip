#!/usr/bin/env python3
"""Tests for AC-122c performance optimizations in clipper.py."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import clipper


class TestClipperPerf(unittest.TestCase):
    def test_format_dl_size_and_parse(self):
        self.assertAlmostEqual(clipper._parse_size_mb("2.0", "GiB"), 2048.0, places=1)
        self.assertAlmostEqual(clipper._parse_size_mb("10.5", "MiB"), 10.5, places=1)
        self.assertEqual(
            clipper._format_dl_size("[download]  50.0% of   40.00MiB at    2.00MiB/s ETA 00:10"),
            " · 20.0/40.0 MB",
        )
        self.assertEqual(
            clipper._format_dl_size("[download]  25.0% of ~100.00MiB at 1.50MiB/s"),
            " · 25.0/100.0 MB",
        )
        self.assertEqual(clipper._format_dl_size("[download]  10.0%"), "")

    def test_detect_faces_scales_coordinates_to_original_size(self):
        class FakeDetector:
            def setInputSize(self, sz):
                self.sz = sz

            def detect(self, frame):
                # face at x=100, y=50, w=80, h=100 inside 640x360 frame
                return 1, np.array([[100, 50, 80, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.95]], dtype=np.float32)

        dummy = np.zeros((360, 640, 3), dtype=np.uint8)
        faces = clipper._detect_faces(dummy, FakeDetector(), None, orig_w=1280, orig_h=720)
        self.assertEqual(len(faces), 1)
        cx, cy, fw, fh, sc = faces[0]
        self.assertAlmostEqual(cx, 280.0, places=1)  # (100+40)*2
        self.assertAlmostEqual(cy, 200.0, places=1)  # (50+50)*2
        self.assertAlmostEqual(fw, 160.0, places=1)
        self.assertAlmostEqual(fh, 200.0, places=1)
        self.assertAlmostEqual(sc, 0.95, places=2)

    def test_build_shot_filter_complex_uses_bilinear(self):
        shots = [
            {"t0": 0.0, "t1": 2.0, "layout": "single", "cx": 640.0},
            {"t0": 2.0, "t1": 5.0, "layout": "split_2", "left_cx": 360.0, "right_cx": 900.0},
        ]
        fc = clipper.build_shot_filter_complex(shots, 1280, 720, 720, 1280, 404, 5.0, None, None)
        self.assertIn("flags=bilinear", fc)
        self.assertNotIn("flags=lanczos", fc)
        self.assertIn("vstack=inputs=2", fc)

    def test_analysis_frames_timeout_scales_with_duration(self):
        self.assertEqual(clipper._analysis_frames_timeout(15), 300)
        self.assertEqual(clipper._analysis_frames_timeout(60), 300)
        self.assertEqual(clipper._analysis_frames_timeout(120), 480)
        self.assertEqual(clipper._analysis_frames_timeout(300), 1020)
        self.assertEqual(clipper._analysis_frames_timeout(1000), 1800)

    def test_plan_shots_and_thumbnail_with_preferred_rel_t(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src = tmp_dir / "src.mp4"
            thumb = tmp_dir / "thumb.jpg"
            mk = subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error",
                    "-f", "lavfi", "-i", "testsrc=duration=3:size=1280x720:rate=30",
                    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "3",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", str(src),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            self.assertEqual(mk.returncode, 0)
            prog = []
            shots, stats = clipper.plan_shots(
                src, 0.0, 3.0, 1280, 720, allow_split=True, on_progress=lambda f: prog.append(f)
            )
            self.assertGreaterEqual(len(shots), 1)
            self.assertEqual(stats.get("detectSize"), "640x360")
            self.assertIsNotNone(stats.get("preferredThumbRelT"))
            self.assertGreaterEqual(len(prog), 1)
            ok = clipper.generate_clip_thumbnail(
                src, thumb, 0.0, 3.0, 720, 1280, "auto", shots, True, "#047857",
                preferred_rel_t=stats.get("preferredThumbRelT"),
            )
            self.assertTrue(ok and thumb.is_file() and thumb.stat().st_size > 1000)


if __name__ == "__main__":
    unittest.main()
