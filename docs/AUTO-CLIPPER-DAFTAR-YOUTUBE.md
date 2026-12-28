# Auto-Clipper Daftar YouTube

Fitur ini memantau banyak channel YouTube per akun tujuan (misalnya SSC3–SSC10 atau SSC15–SSC20), mengambil video yang baru tayang, memotong klip, lalu menjadwalkan ke ManyPage. Auto-posting rutin yang lama tetap berjalan terpisah.

Daftar baru selalu tersimpan **nonaktif**. Menyimpan atau mengaktifkan daftar tidak langsung menjadwalkan posting.

## Cara pakai

1. Buka menu titik tiga di Urus Klip, lalu pilih **Auto-Clipper Daftar YouTube**.
2. Login dengan akun pemilik yang sama seperti Auto-Posting.
3. Buat daftar: nama, topik (opsional), dan akun tujuan ManyPage.
4. Buka daftar itu, tempel banyak link channel, lalu konfirmasi **Tambah massal**.
5. Atur jendela hari (default 2), interval menit (default 60), jam cek harian WIB (default 08:00), jumlah klip per video, dan fokus topik.
6. Aktifkan daftar hanya jika siap posting sungguhan.
7. Biarkan cek harian berjalan, atau tekan **Cek Sekarang** untuk memantau semua daftar aktif saat itu juga.

### Tempel massal

Kotak tempel menerima:

- satu link per baris
- beberapa link dipisah koma
- beberapa link dipisah spasi

Yang diterima: `@handle`, ID `UC...`, URL channel, URL `/videos` atau `/shorts`, serta link video `youtube.com/watch` atau `youtu.be`. Untuk link video, sistem mengambil channel pemilik video. Jika channel tidak bisa diambil, baris itu ditolak.

Setelah konfirmasi, laporan menampilkan jumlah yang ditambah, duplikat yang dilewati, dan baris tidak valid beserta nomor barisnya. Duplikat dalam satu daftar dinormalkan ke URL channel yang sama.

Tidak ada batas kecil seperti 20 atau 50. Batas teknis satu daftar adalah 1000 link. Body permintaan tempel massal sampai 1 MB.

Setiap link bisa diubah atau dihapus. Jika daftar panjang, pakai kotak cari. Daftar link bisa digulir.

### Cek harian dan Cek Sekarang

Setiap daftar punya jam cek harian WIB. Worker memeriksa daftar aktif setelah jam itu lewat, sekali per tanggal WIB.

**Cek Sekarang** memantau semua channel di semua daftar aktif, tanpa menunggu jam harian.

Hanya video yang tayang dalam N hari terakhir (1–14, default 2) yang masuk antrean. Live dan upcoming dilewati. Video tanpa tanggal tayang yang pasti tidak dianggap baru.

### Kesehatan akun

Sebelum menjadwalkan, worker membaca akun tujuan di ManyPage:

- akun harus ada
- `isConnected` harus `true`
- field pembatasan/limit/status diperiksa bila ManyPage mengirimkannya
- kalender ManyPage dicek untuk posting `posted-error` milik akun itu dalam 3 hari terakhir

Jika akun terputus, tidak ditemukan, kena pembatasan, atau statusnya tidak bisa dipastikan, klip **ditahan**. Peringatan tampil per daftar/akun. Putaran berikutnya mencoba lagi.

Status yang ditampilkan: **Sehat**, **Terputus**, **Perlu dicek**, **Tidak diketahui**. Tombol **Cek ulang** membaca status lagi tanpa menjadwalkan.

### Interval jadwal

Default: 1 klip per 60 menit per akun tujuan. Interval bisa 15–1440 menit per daftar.

Slot berikutnya = setelah slot terakhir akun itu + interval, dan minimal jeda aman dari sekarang (`MIN_LEAD_MS`, 15 menit). Slot dihitung lintas daftar untuk akun tujuan yang sama, termasuk slot auto-posting lama bila ada. Zona waktu Asia/Jakarta.

### Konfirmasi

Setiap simpan, tempel massal, ubah link, ubah pengaturan, aktif/nonaktif, hapus daftar, hapus link, Cek Sekarang, dan cek ulang kesehatan memakai modal konfirmasi. Endpoint tulis di worker menolak permintaan tanpa `confirmed: true`.

## Penjelasan teknis

- Logika ada di `worker/channel-watch.mjs`. State di `worker/automation/channel-watch.json`, ditulis atomik. File rusak tidak direset diam-diam.
- HTTP pemilik: `/api/automation/watch/*`, diteruskan dari `/api/owner/automation/watch/*` setelah sesi pemilik dan pemeriksaan origin.
- Tanggal tayang **tidak** diambil dari `yt-dlp --flat-playlist`, karena field timestamp di situ kosong. Tanggal diambil dari feed RSS publik `https://www.youtube.com/feeds/videos.xml?channel_id=UC...` (`videoId`, `title`, `published`).
- Untuk `@handle` / `c/` / `user/`, `channel_id` di-resolve lewat yt-dlp (`--flat-playlist --playlist-items 0 --dump-single-json`, cadangan playlist 1 item atau HTML halaman channel) lalu di-cache.
- Klip memakai `produceClips`, caption, dan streaming yang sudah ada. Caption wajib memuat link versi lengkap di baris pertama.
- Penjadwalan ManyPage: `validate_post`, `create_draft`, `prepare_schedule`, `schedule_post`. Status disimpan sebelum panggilan tulis. Hasil tidak pasti menjadi `needs_check` dan tidak diulang otomatis.
- Tool baca baru di whitelist ManyPage: `manypage_get_content_calendar`.
- Loop Auto-Clipper terpisah dari loop auto-posting lama, setiap 5 menit, dan tidak berjalan bersamaan dengan dirinya sendiri. Satu putaran memproses paling banyak 2 video. Channel dicek dengan konkurensi 3.

## Referensi best-practice

Bagian ini merujuk halaman publik produk lain. Tidak ada kutipan yang dikarang; yang dicatat hanya kemampuan yang mereka tampilkan di situs masing-masing.

- **OpusClip.** Di blog “8 Best AI Tools for YouTube Automation in 2027”, OpusClip menulis bahwa Auto Import memantau channel yang terhubung untuk video panjang baru, lalu klip dijadwalkan. Halaman YouTube Scheduler menjelaskan kalender bersama, antrean Bulk Scheduler dengan urutan dan frekuensi, serta penjadwalan per channel. Urus Klip memakai pola yang sama: pantau sumber secara berkala, antrekan hasil, jadwalkan per akun tujuan, dan minta konfirmasi sebelum aksi yang mengubah data.
- **Vizard.** Halaman Livestream Clip Maker menjelaskan impor rekaman/URL, deteksi highlight, lalu terbit atau jadwal ke platform sosial. Vizard juga menulis bahwa akun sosial bisa dihubungkan untuk posting otomatis dan terjadwal. Urus Klip memisahkan pemantauan sumber, antrean, dan jadwal per akun, serta menahan posting jika akun tujuan tidak sehat.
- **Repurpose.io.** Situs Repurpose.io menampilkan alur “Set your schedule”: tentukan seberapa sering, jam berapa, dan urutan posting. Halaman kalender mereka menampilkan konten terjadwal dan terbit. Urus Klip memakai interval per akun, antrean, dan anti-dobel supaya video yang sama tidak dijadwalkan dua kali ke akun tujuan yang sama.

Yang diterapkan di fitur ini, selaras dengan pola di atas:

- pantau sumber secara berkala (cek harian + Cek Sekarang)
- anti-dobel per akun tujuan, lintas daftar, dan terhadap antrean auto-posting lama
- antrean dengan status jelas, termasuk **Ditahan**
- jadwal per akun dengan interval
- konfirmasi untuk aksi destruktif dan aksi yang mengubah pengaturan
