/** Urus Klip — daftar video terbaru sebuah channel YouTube (yt-dlp, tanpa mengunduh). */
export function parseFlatPlaylist(stdout) {
  const data = JSON.parse(stdout);
  return (Array.isArray(data?.entries) ? data.entries : [])
    .filter((e) => e && /^[A-Za-z0-9_-]{11}$/.test(String(e.id)))
    .map((e) => ({
      id: e.id,
      title: String(e.title || e.id).slice(0, 200),
      url: `https://www.youtube.com/watch?v=${e.id}`,
      liveStatus: e.live_status || null,
    }));
}

export async function listChannelVideos({ exe, run, sourceUrl, limit }) {
  const args = ["--flat-playlist", "--dump-single-json", "--no-warnings", "--playlist-end", String(limit), "--", sourceUrl];
  const res = await run(exe, args, 120000);
  if (res.code !== 0) throw new Error(`yt-dlp gagal membaca channel: ${String(res.stderr).trim().slice(-200)}`);
  return parseFlatPlaylist(res.stdout);
}
