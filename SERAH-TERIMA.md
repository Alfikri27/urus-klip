# Serah Terima — Urus Klip (AI Video Clipper)

Tanggal: 24 Desember 2026 (WIB)

## Link
- **Web App PWA:** https://urus-klip.vercel.app
- **Worker API:** https://klip-api.sabaksentral.com (health: https://klip-api.sabaksentral.com/health)
- **MCP:** https://klip-api.sabaksentral.com/mcp (terdaftar di Urus Brankas sebagai `urus-klip`)
- **GitHub:** https://github.com/Alfikri27/urus-klip (commit `d4bd5b4`)
- **Vercel:** tim `sidiq-grup`, proyek `urus-klip` (deploy manual via CLI; integrasi Git Vercel↔GitHub belum tersambung karena akun Vercel belum punya Login Connection GitHub)

## Fitur Web
- Tema coklat-krem modern Urus + toggle Dark Mode, logo & manifest PWA.
- Status worker Online/Offline real-time.
- Panel **Cookies YouTube**: status (Cookies Aktif · jumlah), tempel JSON Cookie-Editor / cookies.txt Netscape, unggah .txt/.json, Simpan & Hapus — keduanya dengan dialog konfirmasi. Tersinkron otomatis dengan Urus Potong. Isi cookie tidak pernah ditampilkan ulang.
- 3 tab sumber: Link YouTube, Link Google Drive, Upload Lokal (drag & drop).
- Fokus Poin/Topik, Durasi Target (30/60/90/120 d + kustom), kualitas unduhan, jumlah rekomendasi, bahasa ucapan.
- Tombol **Analisis & Cari Poin Penting** + progres & log tahap real-time.
- Daftar rekomendasi klip: skor AI, judul hook yang bisa diedit, alasan, rentang waktu mulai/selesai yang bisa diubah, cuplikan transkrip.
- Editor per klip: edit baris subtitle, rasio 9:16 / 16:9 / 1:1 / 4:5, kualitas 480p / 720p / 1080p, fokus pembicara (Otomatis Fokus Wajah / Tengah / Latar Blur), gaya subtitle (Kasual / Tegas / Minimal), ukuran & posisi subtitle, judul overlay.
- Tambah Klip Manual dari transkrip (pencarian kata) atau rentang waktu.
- Render Klip Ini / Render Semua Terpilih + opsi hapus video sumber setelah render.
- Hasil klip: pemutar video, badge rasio/resolusi/durasi/ukuran/tracking wajah, Download MP4, Download Semua (ZIP).
- Riwayat Job (buka ulang / hapus dengan dialog konfirmasi).
- Pengaturan Default tersimpan di perangkat (dengan dialog konfirmasi).

## Verifikasi
- `npm run build`: lulus, 0 error TypeScript. Unit test `npm test`: 6/6 lulus.
- HTTP 200: https://urus-klip.vercel.app, /manifest.webmanifest, /logo-mark.png, /icon-192.png, dan https://klip-api.sabaksentral.com/health.
- Playwright live 390px & 1280px: 0 console error, 0 horizontal overflow, worker **Online**, badge **Cookies · 24**, 3 kartu rekomendasi + editor subtitle + 1 video hasil pada job contoh `klip-a087db98`, dialog konfirmasi muncul untuk Simpan Cookies, Hapus Cookies, Simpan Pengaturan, Hapus Job.

## Catatan
- `NEXT_PUBLIC_WORKER_URL` tidak diset di Vercel, sehingga memakai default `https://klip-api.sabaksentral.com`.
- Berkas uji lokal ada di `C:\kerja\urus-klip\uji-lokal`, `uji-live`, `uji-ui.cjs` (diabaikan git).
