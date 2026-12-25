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

- 25 Des 2026 ~12.15 WIB - Urus Klip perbaikan bug "Padahal pilih kotak putih, tapi kok kuning" (commit 7a607ac):
  - Akar masalah: payload render dibangun dari draft per klip (d.settings), bukan dari panel global renderStyle yang dilihat user. Draft klip bisa tertinggal berisi Quote Atas + latar kuning #FFD600 bila klip pernah ditandai customized/musicCustomized (override musik per klip ikut menandai customized sehingga perubahan judul global berikutnya tidak sampai), atau setelah Simpan Pengaturan Default yang mengubah renderStyle tanpa menyinkronkan drafts. Bukti: job klip-8af080e8 (render 08:42 WIB, klip "Tidurnya kurang terus hanya 3 sampai 2 jam") menyimpan payload titleFormat top_quote, titleBgColor #FFD600. Worker & engine menggambar sesuai payload.
  - Perbaikan: modul baru app/src/lib/renderSync.ts menyatukan sinkronisasi draft: perubahan panel global, Simpan Pengaturan Default, dan perubahan renderStyle lain selalu diteruskan ke draft klip yang tidak punya override visual eksplisit; override musik per klip tidak lagi membekukan pengaturan judul/visual; buildRenderClipPayload selalu memakai renderStyle global untuk klip tanpa override visual. Override visual per klip tetap dihormati dan diberi badge "Tampilan kustom"; tombol Terapkan Tampilan ke Semua Klip tetap ada. Normalisasi titleFormat tidak valid -> bottom_white_card + #FFFFFF (frontend & worker), warna hex di-trim. Engine menghapus overlay lama bila klip tidak butuh overlay.
  - Verifikasi: npx tsc --noEmit 0 error, npm test 17/17, npm run build 0 error, engine unittest 35/35, worker music test 3/3. Worker 3891 direstart (PID baru), /health lokal & https://klip-api.sabaksentral.com/health ok. Tes render nyata job klip-7a94565b dengan bottom_white_card + Latar #FFFFFF + Teks #111111 + Aksen #C81E1E: frame hasil MP4 menampilkan Kotak Putih Bawah, tanpa Quote Atas kuning. Overlay top_quote + #FFFFFF: strip putih, kuning hanya badge kutip; none: transparan. Deploy produksi Vercel sidiq-grup https://urus-klip.vercel.app HTTP 200, bundle live memuat perbaikan.

