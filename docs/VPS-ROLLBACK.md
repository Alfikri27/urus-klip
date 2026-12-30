## [30 Dec 2026 10:32 WIB] AC-133 Urus Klip: web dipindah dari Vercel ke VPS Biznet — LIVE

### Status
- LIVE di https://klip.sabaksentral.com (alamat baru; urus-klip.vercel.app tidak bisa dipertahankan karena ikut Vercel sidiq-grup yang di-pause 402).
- Web Next.js dibangun di VPS dari commit origin/main e7b6723 (git archive), folder /opt/urus-klip-web, PM2 `urus-klip-web` di 127.0.0.1:3920.
- Caddy: blok baru `:3921 { bind 127.0.0.1 }` reverse_proxy ke 3920 + header keamanan (HSTS, nosniff, X-Frame-Options DENY, Referrer-Policy, Permissions-Policy). Reload saja, blok lain tidak diubah. Backup /etc/caddy/Caddyfile.bak-ac133-*.
- Publikasi lewat Cloudflare Tunnel baru `urus-klip-web` (id ab94b078-56b6-4bdd-99ad-925d55d58faa) yang jalan di VPS sebagai PM2 `urus-klip-web-tunnel`, ingress klip.sabaksentral.com -> http://127.0.0.1:3921. DNS: CNAME baru klip.sabaksentral.com ke tunnel tersebut (proxied). Tidak ada record lama yang diubah.
- Env produksi dari app/.env.local (email pemilik fixdrivetel) disalin ke /opt/urus-klip-web/.env.production.local mode 600. Secret tidak dicetak.
- API tetap di klip-api.sabaksentral.com (Cloudflare Tunnel urus-klip di CPU Box, worker 3891). Allowlist Origin worker sudah mencakup *.sabaksentral.com, jadi tidak perlu diubah.
- Bot @Urusclip_bot (PM2 urus-klip-tgbot) tidak memuat link ke urus-klip.vercel.app (tidak ada tombol web), jadi tidak diubah dan tidak direstart.
- MCP Urus Klip tetap di https://klip-api.sabaksentral.com/mcp. Dashboard Urus config/mcp-apps.json kolom url Urus Klip diganti ke https://klip.sabaksentral.com (belum di-commit karena file itu juga memuat perubahan pekerjaan lain yang belum di-commit).

### Verifikasi
- https://klip.sabaksentral.com/ 200, manifest + icon-192/512 + apple-touch-icon 200.
- Login pemilik benar 200, password salah 401, origin asing 403, tanpa Origin 403. Cookie sesi HttpOnly, Secure, SameSite=Strict.
- /api/owner/automation/* tanpa login 401; dengan login /api/owner/automation/status 200.
- MCP klip-api: GET/POST tanpa token 401, token salah 401.
- Playwright 390px dan 1280px: login pemilik, halaman utama klip, tab Urus Potong, strip token/biaya Gemini (gratis), overflow horizontal 0. Pengaturan default terbuka.
- Catatan: /api/owner/automation/channels dan watch/channels membalas 502 karena worker menerima 'Brankas MCP membalas HTTP 402' (efek Vercel pause pada Brankas), bukan karena pindahan.
- Keamanan: 4 secret server tidak ditemukan di 21 file client (.next/static + public). File env dan kredensial tunnel mode 600. Port 3920/3921 hanya di 127.0.0.1.
- Header publik: strict-transport-security, x-content-type-options nosniff, x-frame-options DENY, referrer-policy, permissions-policy. x-powered-by Next.js masih ada.
- Dampak VPS: urus-klip-web sekitar 175 MB RAM, tunnel sekitar 40 MB; folder /opt/urus-klip-web 520 MB. Disk 12G/58G (21%). Semua PM2 lain tetap online.

### Rollback
1. Setelah tagihan Vercel lunas, urus-klip.vercel.app aktif lagi tanpa perubahan DNS (alamat vercel.app).
2. Untuk mematikan versi VPS: pm2 stop urus-klip-web urus-klip-web-tunnel; hapus blok `:3921` AC-133 dari /etc/caddy/Caddyfile lalu sudo systemctl reload caddy.
3. DNS klip.sabaksentral.com boleh dibiarkan atau dihapus belakangan; tidak memengaruhi alamat lain.
4. Kembalikan url Urus Klip di Dashboard Urus ke alamat yang dipakai.
