const STREAMING_LINK_RE = /^https:\/\/urusstreaming\.online\/v\/[A-Za-z0-9]{6,24}$/;

export function streamingCaptionHoldReason(packed: {
  caption?: string | null;
  streamingLink?: string | null;
  required?: boolean;
}): string | null {
  if (!packed.required) return null;
  const link = String(packed.streamingLink || "").trim();
  if (!STREAMING_LINK_RE.test(link)) {
    return "Link versi lengkap belum tersedia. Penjadwalan ditahan.";
  }
  const lines = String(packed.caption || "").split(/\r?\n/);
  if (lines[0] !== link || !String(lines[1] || "").trim() || lines.length !== 2) {
    return "Caption harus dua baris: link versi lengkap di baris pertama, judul singkat di baris kedua. Penjadwalan ditahan.";
  }
  return null;
}
