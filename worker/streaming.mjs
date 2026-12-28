/**
 * Urus Klip — simpan versi lengkap video sumber ke Urus Streaming.
 * Token worker tidak pernah dicatat. originRef yt:<id> dipakai ulang, bukan diunggah ganda.
 */
import fs from "node:fs";
import path from "node:path";

export const STREAMING_PUBLIC_BASE = "https://urusstreaming.online";
export const STREAMING_LINK_RE = /^https:\/\/urusstreaming\.online\/v\/[A-Za-z0-9]{6,24}$/;
export const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const IMPORT_SINGLE_MAX = 40 * 1024 * 1024;
const CODE_RE = /^[A-Za-z0-9]{6,24}$/;

function fail(message, status = 502) {
  return Object.assign(new Error(message), { status });
}

export function parseEnvText(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return out;
}

export function loadStreamingConfig({ envPath, env = process.env } = {}) {
  let file = {};
  try {
    if (envPath && fs.existsSync(envPath)) file = parseEnvText(fs.readFileSync(envPath, "utf-8"));
  } catch {
    // file rusak: anggap belum dikonfigurasi
  }
  const token = String(env.URUS_STREAMING_WORKER_TOKEN || file.URUS_STREAMING_WORKER_TOKEN || "").trim();
  const base = String(env.URUS_STREAMING_BASE || file.URUS_STREAMING_BASE || STREAMING_PUBLIC_BASE)
    .trim()
    .replace(/\/+$/, "");
  return { token, base: base || STREAMING_PUBLIC_BASE, configured: Boolean(token) };
}

export function parseYoutubeId(raw) {
  const s = String(raw || "").trim();
  if (YT_ID_RE.test(s)) return s;
  try {
    const u = new URL(/^https?:/i.test(s) ? s : `https://${s}`);
    const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
    const parts = u.pathname.split("/").filter(Boolean);
    let id = null;
    if (host === "youtu.be") id = parts[0];
    else if (host === "youtube.com" || host === "youtube-nocookie.com") {
      if (parts[0] === "watch") id = u.searchParams.get("v");
      else if (["embed", "shorts", "live", "v"].includes(parts[0])) id = parts[1];
    }
    return id && YT_ID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function originRefForYoutube(videoId) {
  const id = parseYoutubeId(videoId);
  if (!id) throw fail("ID video YouTube tidak valid.", 400);
  return `yt:${id}`;
}

export function isYoutubeJob(job) {
  if (!job) return false;
  if (job.sourceType === "youtube") return true;
  return Boolean(parseYoutubeId(job.sourceUrl || job.url));
}

export function mustHoldSource(job) {
  return isYoutubeJob(job) && job.streamingSaved !== true;
}

export function isValidStreamingLink(link) {
  return STREAMING_LINK_RE.test(String(link || "").trim());
}

export function streamingLinkFromCode(code, base = STREAMING_PUBLIC_BASE) {
  const c = String(code || "").trim();
  if (!CODE_RE.test(c)) return null;
  return `${String(base || STREAMING_PUBLIC_BASE).replace(/\/+$/, "")}/v/${c}`;
}

export function clipTitleLine(raw, fallback = "Klip Urus Klip") {
  const first =
    String(raw || "")
      .replace(/\*/g, "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean) || "";
  const cleaned = first
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/#\S+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  if (cleaned) return cleaned;
  const fb = String(fallback || "Klip Urus Klip")
    .replace(/\*/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return fb || "Klip Urus Klip";
}

export function composeClipCaption(link, title) {
  const href = String(link || "").trim();
  if (!isValidStreamingLink(href)) throw fail("Link versi lengkap belum tersedia.", 409);
  return `${href}\n${clipTitleLine(title, title)}`;
}

export function captionHasStreamingLink(caption, link) {
  const href = String(link || "").trim();
  if (!isValidStreamingLink(href)) return false;
  const lines = String(caption || "").split(/\r?\n/);
  return lines[0] === href && Boolean(String(lines[1] || "").trim()) && lines.length === 2;
}

export const DEFAULT_CAPTION_FOOTER = `Tonton versi lengkapnya di ${STREAMING_PUBLIC_BASE}`;
export const CAPTION_FOOTER_MAX = 200;

/** Teks penutup Auto-Clipper. Link versi lengkap dibuang dari penutup agar tidak dobel. */
function captionFooterBlock(link, titleLine, footer) {
  const clean = (text) =>
    String(text || "")
      .split(/\r?\n/)
      .map((s) => s.split(link).join("").trim())
      .filter(Boolean)
      .join("\n")
      .slice(0, CAPTION_FOOTER_MAX)
      .trim();
  const block = clean(footer) || DEFAULT_CAPTION_FOOTER;
  return titleLine.includes(block) ? "" : block;
}

/** Caption Auto-Clipper: link versi lengkap, judul, lalu teks penutup. */
export function composeWatchCaption(link, title, footer) {
  const base = composeClipCaption(link, title);
  const [href, titleLine] = base.split("\n");
  const block = captionFooterBlock(href, titleLine, footer);
  return block ? `${base}\n${block}` : base;
}

export function captionHasWatchLinks(caption, link, footer) {
  const href = String(link || "").trim();
  if (!isValidStreamingLink(href)) return false;
  const text = String(caption || "");
  const [first, titleLine = ""] = text.split("\n");
  if (first !== href || !titleLine.trim()) return false;
  const block = captionFooterBlock(href, titleLine, footer);
  return text === [href, titleLine, block].filter(Boolean).join("\n");
}

/** Paksa format dua baris: link di atas, judul di bawah. */
export function enforceStreamingCaption(link, caption, fallbackTitle) {
  const href = String(link || "").trim();
  const lines = String(caption || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  let title = "";
  if (lines[0] === href) title = lines.slice(1).join(" ");
  else title = lines.filter((l) => l !== href && !isValidStreamingLink(l)).join(" ");
  return composeClipCaption(href, clipTitleLine(title, fallbackTitle));
}

export function scrubStreamingText(text, token = "") {
  let out = String(text || "");
  if (token) out = out.split(token).join("[disembunyikan]");
  return out.replace(/Bearer\s+\S+/gi, "Bearer [disembunyikan]").slice(0, 300);
}

function readSlice(filePath, start, length) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return n === length ? buf : buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

function mimeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".webm") return "video/webm";
  return "video/mp4";
}

export function createStreamingMap(mapPath) {
  function read() {
    try {
      if (!fs.existsSync(mapPath)) return {};
      const data = JSON.parse(fs.readFileSync(mapPath, "utf-8"));
      return data && typeof data === "object" && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }

  function write(data) {
    fs.mkdirSync(path.dirname(mapPath), { recursive: true });
    const tmp = `${mapPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf-8");
    fs.renameSync(tmp, mapPath);
  }

  return {
    get(originRef) {
      const row = read()[originRef];
      return row && isValidStreamingLink(row.link) ? row : null;
    },
    set(originRef, row) {
      const data = read();
      data[originRef] = {
        code: row.code,
        link: row.link,
        title: row.title || "",
        savedAt: row.savedAt || new Date().toISOString(),
        verifiedAt: row.verifiedAt || null,
      };
      write(data);
      return data[originRef];
    },
  };
}

export function createStreamingClient({
  getConfig,
  map,
  fetchImpl = fetch,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  function cfg() {
    const c = typeof getConfig === "function" ? getConfig() : getConfig;
    if (!c?.configured || !c.token) throw fail("Token worker Urus Streaming belum dikonfigurasi.", 503);
    return c;
  }

  async function api(method, route, body) {
    const c = cfg();
    let res;
    try {
      res = await fetchImpl(`${c.base}/api/worker/${route}`, {
        method,
        headers: {
          authorization: `Bearer ${c.token}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw fail(`Urus Streaming tidak bisa dihubungi (${scrubStreamingText(err.message, c.token)}).`);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = typeof data?.error === "string" ? data.error : `HTTP ${res.status}`;
      const err = fail(`Urus Streaming: ${scrubStreamingText(msg, c.token)}`, res.status >= 400 && res.status < 600 ? res.status : 502);
      err.payload = data;
      throw err;
    }
    return data;
  }

  async function verifyLink(link) {
    const href = String(link || "").trim();
    if (!isValidStreamingLink(href)) return false;
    try {
      const res = await fetchImpl(href, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return false;
      const text = await res.text();
      if (/Video tidak ditemukan/i.test(text) && !/Tonton video di Urus Streaming/i.test(text)) return false;
      return true;
    } catch {
      return false;
    }
  }

  function replyOf(data) {
    const code = String(data?.code || "").trim();
    const link = isValidStreamingLink(data?.link) ? data.link : streamingLinkFromCode(code);
    if (!link || !CODE_RE.test(code || link.split("/").pop())) return null;
    return { code: code || link.split("/").pop(), link, title: data?.title || "" };
  }

  async function lookupOrigin(originRef) {
    try {
      const data = await api("POST", "import-complete", { originRef });
      return replyOf(data);
    } catch (err) {
      if (err.status === 404 || err.status === 400) return null;
      throw err;
    }
  }

  async function putBytes(url, buf) {
    const res = await fetchImpl(url, {
      method: "PUT",
      body: buf,
      headers: { "content-type": "application/octet-stream" },
      signal: AbortSignal.timeout(15 * 60_000),
    });
    if (!res.ok) throw fail(`Unggah bagian video gagal (HTTP ${res.status}).`);
  }

  async function uploadFile({ filePath, title, duration, originRef }) {
    const stat = fs.statSync(filePath);
    const size = stat.size;
    if (!size) throw fail("File sumber kosong.", 400);
    const mime = mimeFor(filePath);
    const filename = path.basename(filePath);
    const multipart = size > IMPORT_SINGLE_MAX;
    const init = await api("POST", "import-init", { size, mime, filename, multipart });
    if (init.mode === "multipart" || multipart) {
      const partSize = Number(init.partSize) || 16 * 1024 * 1024;
      const parts = Number(init.partsCount) || Math.ceil(size / partSize);
      for (let n = 1; n <= parts; n++) {
        const start = (n - 1) * partSize;
        const len = Math.min(partSize, size - start);
        const signed = await api("POST", "import-part", { uploadId: init.uploadId, partNumber: n });
        await putBytes(signed.url, readSlice(filePath, start, len));
      }
      return api("POST", "import-complete", {
        mode: "multipart",
        uploadId: init.uploadId,
        originRef,
        title,
        duration,
        published: true,
      });
    }
    await putBytes(init.url, readSlice(filePath, 0, size));
    return api("POST", "import-complete", {
      mode: "single",
      uploadId: init.uploadId,
      originRef,
      title,
      duration,
      published: true,
    });
  }

  async function importFromUrl({ youtubeUrl, title, originRef }) {
    const conf = await api("GET", "config");
    const senderId = Array.isArray(conf?.owners) ? String(conf.owners[0] || "") : "";
    if (!senderId) throw fail("Pemilik Urus Streaming belum terdaftar; impor URL tidak bisa dijalankan.", 503);
    const started = await api("POST", "videos", {
      senderId,
      link: youtubeUrl,
      originRef,
      title,
    });
    const existing = replyOf(started);
    if (existing) return existing;
    if (!started?.importing || !started.jobId) throw fail("Impor URL Urus Streaming tidak dimulai.");
    const deadline = now() + 12 * 60_000;
    while (now() < deadline) {
      const st = await api("GET", `import/${encodeURIComponent(started.jobId)}`);
      if (st?.status === "done" && st.video) return replyOf(st.video) || replyOf({ ...st.video, link: st.video.link });
      if (st?.status === "error") throw fail(st.error || "Impor URL Urus Streaming gagal.");
      await sleep(4000);
    }
    throw fail("Impor URL Urus Streaming belum selesai.");
  }

  async function persist(originRef, video) {
    const link = video.link;
    const ok = await verifyLink(link);
    if (!ok) throw fail("Link versi lengkap belum bisa diverifikasi.");
    const row = {
      code: video.code,
      link,
      title: video.title || "",
      savedAt: new Date(now()).toISOString(),
      verifiedAt: new Date(now()).toISOString(),
    };
    map?.set(originRef, row);
    return { ...row, originRef, saved: true };
  }

  /**
   * Pastikan versi lengkap tersimpan. File lokal diutamakan; impor URL hanya bila file tidak ada.
   */
  async function ensureFullVideo({ originRef, filePath, youtubeUrl, title, duration } = {}) {
    const ref = String(originRef || "").trim();
    if (!ref || ref.length > 80) throw fail("originRef tidak valid.", 400);

    const cached = map?.get(ref);
    if (cached?.link && (await verifyLink(cached.link))) {
      return { ...cached, originRef: ref, saved: true, reused: true };
    }

    const remote = await lookupOrigin(ref);
    if (remote) return persist(ref, remote);

    let video = null;
    if (filePath && fs.existsSync(filePath)) {
      video = replyOf(await uploadFile({ filePath, title, duration, originRef: ref }));
    } else if (youtubeUrl && parseYoutubeId(youtubeUrl)) {
      video = await importFromUrl({ youtubeUrl, title, originRef: ref });
    } else {
      throw fail("File sumber lokal tidak ada dan URL YouTube tidak tersedia.", 409);
    }
    if (!video) throw fail("Urus Streaming tidak mengembalikan link versi lengkap.");
    return persist(ref, video);
  }

  return { ensureFullVideo, verifyLink, lookupOrigin, api };
}

export function applyStreamingToJob(job, saved) {
  if (!job || !saved?.link) return job;
  job.streamingSaved = true;
  job.streamingLink = saved.link;
  job.streamingCode = saved.code;
  job.streamingOriginRef = saved.originRef;
  job.streamingStatus = "saved";
  job.streamingError = null;
  job.streamingSavedAt = saved.savedAt || new Date().toISOString();
  return job;
}
