# Urus Klip

AI Video Clipper mandiri (pengganti KlipAja tanpa batas kredit) dengan:
- **3 Sumber Input:** Link YouTube (`yt-dlp` paralel + cookie otomatis), Link Google Drive (`gdown`), dan Upload Video Langsung.
- **Auto-Fokus Pembicara Aktif:** Deteksi wajah OpenCV + aktivitas gerak mulut/wajah + hysteresis + EMA smoothing untuk crop vertikal/kotak yang halus.
- **Deteksi Poin Penting:** Transkrip otomatis (`faster-whisper` int8) + pemilihan momen penting otomatis atau diarahkan topik/kata kunci.
- **Kustomisasi Penuh:** Durasi, judul/hook overlay, gaya & edit subtitle ASS (`kasual`, `tegas`, `minimal`), rasio (`9:16`, `16:9`, `1:1`, `4:5`), dan kualitas (`480p`, `720p`, `1080p`).
- **Sinkronisasi Cookies YouTube:** Endpoint `/api/cookies/status`, `/api/cookies` (auto-deteksi JSON Cookie-Editor & Netscape), dan `/api/cookies` (DELETE) tersinkron dengan Urus Potong.
- **Worker API & MCP:** `https://klip-api.sabaksentral.com/health` dan `https://klip-api.sabaksentral.com/mcp` (5 tool: `urus_klip_analyze`, `urus_klip_render`, `urus_klip_status`, `urus_klip_list`, `urus_klip_delete`).

## CLI Windows
```powershell
powershell -File C:\kerja\urus-klip\buat-klip.ps1 -Url "https://www.youtube.com/watch?v=..." -Topik "tips jualan" -Durasi 60 -Ratio 9:16 -Kualitas 720p -FokusWajah auto -GayaSubtitle kasual -Json
```
