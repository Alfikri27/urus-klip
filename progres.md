# Progres Urus Klip

- [x] **Tahap 1:** Riset referensi best-practice (OpusClip, Vizard, Klap, Submagic), pembuatan logo coklat modern & paket ikon PWA, dan pembuatan repo `Alfikri27/urus-klip`.
- [x] **Tahap 2:** Engine AI Clipper `engine/clipper.py` (YouTube + cookie otomatis, Google Drive, Upload lokal, `faster-whisper`, deteksi poin penting + fokus topik, active-speaker OpenCV tracking, ASS subtitle & judul overlay, multi-ratio & kualitas) + CLI `buat-klip.ps1` / `buat-klip.mjs`.
- [x] **Tahap 3:** Worker HTTP API + MCP Server (`worker/server.mjs` port 3891), panel API Cookies YouTube tersinkron dengan Urus Potong, Cloudflare Tunnel `https://klip-api.sabaksentral.com`, Scheduled Task `UrusKlipWorker`, uji nyata end-to-end lulus, dan MCP terdaftar di Urus Brankas (Terhubung, 5 tool).
- [ ] **Tahap 4:** Build & deploy frontend Web App PWA Next.js (`app/`) lewat Antigravity — scaffold & `agy-prompt.txt` sudah 100% siap, menunggu klik login OAuth `sabaksentrals@gmail.com` di Chrome CPU Box.
