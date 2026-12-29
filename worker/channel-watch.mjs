/**
 * Urus Klip — Auto-Clipper Daftar YouTube.
 * Daftar channel per akun tujuan: cek harian, filter N hari via RSS, antrean klip, jadwal ManyPage.
 *
 * Aturan keamanan data (sama seperti auto-posting lama):
 * - Status klip disimpan SEBELUM memanggil create_draft / schedule_post.
 * - Hasil tidak pasti => "needs_check", tidak diulang otomatis.
 * - Daftar baru selalu NONAKTIF; simpan/aktifkan tidak langsung menjadwalkan.
 * - Akun tujuan wajib sehat sebelum dijadwalkan; jika tidak, klip ditahan.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_TIMEZONE, findDraftId } from "./manypage.mjs";
import {
  MIN_LEAD_MS,
  backoffMs,
  isDefiniteRejection,
  normalizeSource,
  scrubAutomationText,
} from "./automation-service.mjs";
import {
  CAPTION_FOOTER_MAX,
  DEFAULT_CAPTION_FOOTER,
  captionHasWatchLinks,
  composeWatchCaption,
  isValidStreamingLink,
} from "./streaming.mjs";
import {
  MAX_SEGMENTS_PER_VIDEO,
  MIN_SEGMENT_SECONDS,
  SEGMENT_BATCH,
  SEGMENT_SECONDS,
  isEvenPart,
  partTitle,
  splitSegments,
} from "./segment-cut.mjs";

export const MAX_SOURCES_PER_LIST = 1000;
export const MAX_LISTS = 200;
export const MAX_VIDEOS_PER_TICK = 2;
export const CHANNEL_CONCURRENCY = 3;
export const DEFAULT_LOOKBACK_DAYS = 2;
export const DEFAULT_INTERVAL_MIN = 60;
export const DEFAULT_CHECK_TIME = "08:00";
export const HEALTH_ERROR_DAYS = 3;
const DAY_MS = 24 * 60 * 60_000;
const WIB_MS = 7 * 60 * 60_000;
const MEDIA_RE = /^[a-f0-9]{32}\.mp4$/;
const LIST_ID_RE = /^list-[a-f0-9]{8}$/;
const SOURCE_ID_RE = /^src-[a-f0-9]{8}$/;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function pad(n) {
  return String(n).padStart(2, "0");
}

/** "YYYY-MM-DDTHH:mm:00" menurut jam dinding Asia/Jakarta. */
export function formatWibSlot(ms) {
  const d = new Date(ms + WIB_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00`;
}

export function wibDateKey(ms) {
  const d = new Date(ms + WIB_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function wibMinutes(ms) {
  const d = new Date(ms + WIB_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function parseCheckTime(input) {
  const t = String(input ?? DEFAULT_CHECK_TIME).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw fail("Jam cek harian harus format HH:mm (WIB).");
  return t;
}

export function extractVideoId(input) {
  const s = String(input ?? "").trim();
  let u;
  try {
    u = new URL(/^https?:/i.test(s) ? s : s.includes(".") ? `https://${s}` : "");
  } catch {
    return null;
  }
  if (!u.hostname) return null;
  const host = u.hostname.replace(/^www\./, "").replace(/^m\./, "");
  if (host === "youtu.be") {
    const id = u.pathname.split("/").filter(Boolean)[0] || "";
    return VIDEO_ID_RE.test(id) ? id : null;
  }
  if (host !== "youtube.com" && host !== "youtube-nocookie.com") return null;
  const v = u.searchParams.get("v");
  if (v && VIDEO_ID_RE.test(v)) return v;
  const parts = u.pathname.split("/").filter(Boolean);
  if ((parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live" || parts[0] === "v") && VIDEO_ID_RE.test(parts[1] || "")) {
    return parts[1];
  }
  return null;
}

/**
 * Terima @handle, UC..., URL channel, /videos /shorts, atau link video.
 * Video dikembalikan sebagai { kind:"video" } agar channel-nya di-resolve belakangan.
 */
export function classifyWatchInput(input) {
  const raw = String(input ?? "").trim();
  if (!raw) throw fail("Baris kosong.");
  const videoId = extractVideoId(raw);
  if (videoId) {
    return { kind: "video", raw, videoId, videoUrl: `https://www.youtube.com/watch?v=${videoId}` };
  }
  try {
    const sourceUrl = normalizeSource(raw);
    return { kind: "channel", raw, sourceUrl };
  } catch (err) {
    throw fail(err.message || "Sumber YouTube tidak valid.");
  }
}

/** Pecah tempelan massal: baris, koma, atau spasi. Nomor baris 1-indeks. */
export function parseBulkText(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const tokens = [];
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    for (const part of trimmed.split(/[,\s]+/).filter(Boolean)) {
      tokens.push({ line: idx + 1, raw: part });
    }
  });
  return tokens;
}

export function parseRssFeed(xml) {
  const text = String(xml || "");
  const entries = [];
  const blocks = text.split(/<entry[\s>]/i).slice(1);
  for (const block of blocks) {
    const videoId = (block.match(/<yt:videoId>\s*([^<\s]+)\s*<\/yt:videoId>/i) || [])[1] || "";
    if (!VIDEO_ID_RE.test(videoId)) continue;
    const title = decodeXml((block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || videoId).slice(0, 200);
    const published = (block.match(/<published>\s*([^<]+)\s*<\/published>/i) || [])[1] || "";
    const publishedMs = Date.parse(published);
    entries.push({
      id: videoId,
      title,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      published: Number.isFinite(publishedMs) ? new Date(publishedMs).toISOString() : null,
      publishedMs: Number.isFinite(publishedMs) ? publishedMs : null,
    });
  }
  return entries;
}

function decodeXml(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/** Video tanpa tanggal pasti TIDAK dianggap baru. Jendela: tayang dalam N hari terakhir. */
export function inLookbackWindow(publishedMs, nowMs, lookbackDays) {
  if (!Number.isFinite(publishedMs) || !Number.isFinite(nowMs)) return false;
  const days = Number(lookbackDays);
  if (!Number.isInteger(days) || days < 1) return false;
  const age = nowMs - publishedMs;
  return age >= 0 && age <= days * DAY_MS;
}

export function isLiveOrUpcoming(status) {
  return ["is_live", "is_upcoming", "live", "upcoming"].includes(String(status || "").toLowerCase());
}

/**
 * Slot berikutnya: setelah slot terakhir akun + interval, dan minimal MIN_LEAD_MS dari sekarang.
 * taken: iterable string "YYYY-MM-DDTHH:mm:00" (WIB).
 */
export function nextIntervalSlot(taken, intervalMin, nowMs, leadMs = MIN_LEAD_MS) {
  const interval = Number(intervalMin);
  if (!Number.isInteger(interval) || interval < 15 || interval > 1440) {
    throw fail("Interval harus 15-1440 menit.");
  }
  const takenSet = taken instanceof Set ? taken : new Set(taken || []);
  const takenMs = [...takenSet]
    .map((s) => Date.parse(`${s}+07:00`))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  let t = nowMs + leadMs;
  t = Math.ceil(t / 60_000) * 60_000;
  if (takenMs.length) t = Math.max(t, takenMs[takenMs.length - 1] + interval * 60_000);
  for (let i = 0; i < 20_000; i++) {
    const text = formatWibSlot(t);
    if (!takenSet.has(text)) return text;
    t += interval * 60_000;
  }
  throw new Error("Tidak menemukan slot posting kosong.");
}

function firstArray(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return null;
  for (const key of ["channels", "posts", "items", "events", "results", "calendar", "data", "docs"]) {
    const v = data[key];
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") {
      const nested = firstArray(v);
      if (nested) return nested;
    }
  }
  return null;
}

export function extractRawChannels(data) {
  const list = firstArray(data);
  if (!list) throw new Error("Format daftar channel ManyPage tidak dikenali.");
  return list.filter((c) => c && c.id !== undefined);
}

export function extractCalendarItems(data) {
  const list = firstArray(data);
  if (!list) throw new Error("Format kalender ManyPage tidak dikenali.");
  return list.filter((x) => x && typeof x === "object");
}

function truthyFlag(v) {
  if (v === true || v === 1) return true;
  const s = String(v ?? "").trim().toLowerCase();
  return ["true", "1", "yes", "restricted", "limited", "banned", "suspended", "blocked"].includes(s);
}

function statusLooksRestricted(status) {
  const s = String(status ?? "").trim().toLowerCase();
  if (!s) return false;
  return /restrict|limit|banned|suspend|block|disabled|locked|quota|exceed/.test(s);
}

/** Deteksi pembatasan dari field yang mungkin dikirim ManyPage. */
export function channelLooksRestricted(raw) {
  if (!raw || typeof raw !== "object") return false;
  for (const key of ["restricted", "isRestricted", "limited", "isLimited", "banned", "suspended", "blocked"]) {
    if (truthyFlag(raw[key])) return true;
  }
  if (statusLooksRestricted(raw.status) || statusLooksRestricted(raw.state) || statusLooksRestricted(raw.accountStatus)) return true;
  if (raw.limit && typeof raw.limit === "object") {
    if (truthyFlag(raw.limit.reached) || truthyFlag(raw.limit.exceeded) || raw.limit.remaining === 0) return true;
  }
  if (raw.limits && typeof raw.limits === "object") {
    if (truthyFlag(raw.limits.reached) || raw.limits.remaining === 0) return true;
  }
  if (raw.remainingPosts === 0 || raw.remaining === 0) return true;
  return false;
}

function collectIds(value, out) {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    for (const v of value) collectIds(v, out);
    return;
  }
  if (typeof value === "object") {
    for (const key of ["id", "channelId", "platformId", "accountId", "_id"]) {
      if (value[key] !== undefined && value[key] !== null) out.add(String(value[key]));
    }
    return;
  }
  const s = String(value).trim();
  if (s) out.add(s);
}

export function calendarItemChannelIds(item) {
  const ids = new Set();
  if (!item || typeof item !== "object") return ids;
  collectIds(item.platformId, ids);
  collectIds(item.channelId, ids);
  collectIds(item.accountId, ids);
  collectIds(item.channel, ids);
  collectIds(item.channels, ids);
  collectIds(item.channelIds, ids);
  collectIds(item.account, ids);
  collectIds(item.platform, ids);
  return ids;
}

export function calendarItemMatchesChannel(item, channel) {
  const ids = calendarItemChannelIds(item);
  if (ids.has(String(channel.id))) return true;
  const name = String(channel.name || "").trim().toLowerCase();
  if (!name) return false;
  const labels = [item.channelName, item.accountName, item.platformName, item.channel?.name, item.account?.name]
    .map((x) => String(x || "").trim().toLowerCase())
    .filter(Boolean);
  return labels.includes(name);
}

function itemTimeMs(item) {
  for (const key of ["postedAt", "publishedAt", "scheduledAt", "postTime", "date", "createdAt", "updatedAt", "time"]) {
    const v = item?.[key];
    if (!v) continue;
    const ms = typeof v === "number" ? v : Date.parse(String(v).includes("T") && !/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? `${v}+07:00` : v);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

export function isPostedErrorStatus(status) {
  const s = String(status ?? "").trim().toLowerCase().replace(/_/g, "-");
  return s === "posted-error" || s === "postederror" || s === "error" || s === "failed";
}

export function recentPostedErrors(items, channel, nowMs, days = HEALTH_ERROR_DAYS) {
  const since = nowMs - days * DAY_MS;
  return (items || []).filter((item) => {
    if (!isPostedErrorStatus(item.status || item.state || item.postStatus)) return false;
    if (!calendarItemMatchesChannel(item, channel)) return false;
    const at = itemTimeMs(item);
    if (at === null) return true; // tanpa tanggal: anggap perlu dicek, jangan abaikan
    return at >= since;
  });
}

/**
 * Sehat / Terputus / Perlu dicek / Tidak diketahui.
 * Fail closed: error ManyPage atau akun tidak ketemu = tidak dijadwalkan.
 */
export function evaluateAccountHealth({ found, raw, listError, calendarError, postedErrors }) {
  if (listError) {
    return { status: "tidak_diketahui", label: "Tidak diketahui", reason: `ManyPage tidak bisa dicek: ${listError}` };
  }
  if (!found || !raw) {
    return { status: "tidak_diketahui", label: "Tidak diketahui", reason: "Akun tujuan tidak ditemukan di ManyPage." };
  }
  if (raw.isConnected !== true) {
    return { status: "terputus", label: "Terputus", reason: "Akun tujuan terputus di ManyPage (isConnected bukan true)." };
  }
  if (channelLooksRestricted(raw)) {
    return { status: "perlu_dicek", label: "Perlu dicek", reason: "ManyPage menandai akun ini dibatasi atau kena limit." };
  }
  if (calendarError) {
    return { status: "tidak_diketahui", label: "Tidak diketahui", reason: `Kalender ManyPage tidak bisa dicek: ${calendarError}` };
  }
  if (postedErrors?.length) {
    return {
      status: "perlu_dicek",
      label: "Perlu dicek",
      reason: `Ada ${postedErrors.length} posting posted-error dalam ${HEALTH_ERROR_DAYS} hari terakhir.`,
    };
  }
  return { status: "sehat", label: "Sehat", reason: null };
}

export function channelIdFromYtDlpJson(stdout) {
  const data = JSON.parse(stdout);
  const id = data?.channel_id || data?.uploader_id || data?.channelId || "";
  if (CHANNEL_ID_RE.test(String(id))) return String(id);
  const url = String(data?.channel_url || data?.uploader_url || "");
  const m = url.match(/\/channel\/(UC[A-Za-z0-9_-]{22})/);
  if (m) return m[1];
  throw new Error("channel_id tidak ditemukan di metadata yt-dlp.");
}

export function channelIdFromHtml(html) {
  const text = String(html || "");
  const patterns = [
    /"channelId":"(UC[A-Za-z0-9_-]{22})"/,
    /"externalId":"(UC[A-Za-z0-9_-]{22})"/,
    /<meta itemprop="channelId" content="(UC[A-Za-z0-9_-]{22})"/,
    /\/channel\/(UC[A-Za-z0-9_-]{22})/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[1];
  }
  throw new Error("channel_id tidak ditemukan di halaman channel.");
}

export function sourceUrlChannelId(sourceUrl) {
  const m = String(sourceUrl || "").match(/\/channel\/(UC[A-Za-z0-9_-]{22})\//);
  return m ? m[1] : null;
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  const n = Math.max(1, Math.min(limit, items.length || 1));
  await Promise.all(Array.from({ length: items.length ? n : 0 }, () => worker()));
  return out;
}

export function createChannelWatch({
  dir,
  mediaDir,
  publicBase,
  produceClips,
  segments,
  caption,
  client,
  removeClipFiles,
  verifyStreaming,
  dryRun = false,
  now = () => Date.now(),
  fetchImpl = fetch,
  resolveChannelId,
  listLiveVideos,
  legacyOccupiedSlots = () => [],
  legacyKnownVideos = () => [],
}) {
  const statePath = path.join(dir, "channel-watch.json");
  const clipDir = mediaDir || path.join(dir, "media");
  let running = false;
  let lastTickAt = null;
  let loadError = null;
  let state = { lists: [], items: [], channelIds: {}, health: {}, errors: [] };

  if (fs.existsSync(statePath)) {
    try {
      const data = JSON.parse(fs.readFileSync(statePath, "utf-8"));
      if (!Array.isArray(data.lists) || !Array.isArray(data.items)) throw new Error("struktur tidak dikenali");
      state = {
        lists: data.lists,
        items: data.items,
        channelIds: data.channelIds && typeof data.channelIds === "object" ? data.channelIds : {},
        health: data.health && typeof data.health === "object" ? data.health : {},
        errors: Array.isArray(data.errors) ? data.errors : [],
      };
    } catch (err) {
      loadError = `File state Auto-Clipper rusak (${err.message}). Fitur dihentikan sampai diperbaiki.`;
    }
  }

  const iso = () => new Date(now()).toISOString();

  function assertLoaded() {
    if (loadError) throw fail(loadError, 500);
  }

  function save() {
    assertLoaded();
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf-8");
    fs.renameSync(tmp, statePath);
  }

  function addError(list, message) {
    state.errors.push({
      at: iso(),
      listId: list?.id || null,
      listName: list?.name || "-",
      message: scrubAutomationText(message),
    });
    state.errors = state.errors.slice(-50);
  }

  const findList = (id) => (LIST_ID_RE.test(String(id)) ? state.lists.find((l) => l.id === id) : null);

  function requireList(id) {
    const list = findList(id);
    if (!list) throw fail("Daftar tidak ditemukan.", 404);
    return list;
  }

  function cancelPending(listId, reason) {
    for (const item of state.items) {
      if (item.listId !== listId) continue;
      if (!["pending", "held"].includes(item.status)) continue;
      item.status = "cancelled";
      item.error = reason;
      item.updatedAt = iso();
      dropSegmentSource(item);
    }
  }

  function dropSegmentSource(item) {
    if (item.cutMode === "sequential") segments?.cleanup(item.id);
  }

  async function fetchText(url, timeoutMs = 20000) {
    const res = await fetchImpl(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": "UrusKlip-ChannelWatch/1.0", Accept: "application/atom+xml,text/html,application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} saat membaca ${url}`);
    return res.text();
  }

  async function resolveVideoChannel(videoUrl) {
    const oembed = `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`;
    try {
      const raw = await fetchText(oembed, 15000);
      const data = JSON.parse(raw);
      if (data?.author_url) return classifyWatchInput(data.author_url);
    } catch {
      // lanjut fallback
    }
    throw fail("Channel dari link video tidak bisa diambil.");
  }

  async function resolveChannelIdCached(sourceUrl) {
    const direct = sourceUrlChannelId(sourceUrl);
    if (direct) return direct;
    const cached = state.channelIds[sourceUrl];
    if (cached?.channelId && CHANNEL_ID_RE.test(cached.channelId)) return cached.channelId;
    if (typeof resolveChannelId !== "function") throw new Error("Resolver channel_id belum dipasang.");
    const channelId = await resolveChannelId(sourceUrl);
    if (!CHANNEL_ID_RE.test(String(channelId))) throw new Error("channel_id hasil resolve tidak valid.");
    state.channelIds[sourceUrl] = { channelId, resolvedAt: iso() };
    return channelId;
  }

  async function fetchRssVideos(channelId) {
    const xml = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`);
    return parseRssFeed(xml);
  }

  async function liveStatusMap(sourceUrl) {
    const map = new Map();
    if (typeof listLiveVideos !== "function") return map;
    try {
      const videos = await listLiveVideos(sourceUrl);
      for (const v of videos || []) {
        if (v?.id) map.set(v.id, v.liveStatus || null);
      }
    } catch {
      // tanpa live_status, RSS tetap dipakai; live tanpa tanggal sudah tertolak
    }
    return map;
  }

  async function rawChannels() {
    const all = [];
    for (let page = 1; page <= 5; page++) {
      const res = await client.callTool("manypage_list_channels", { page, limit: 100 });
      const list = extractRawChannels(res);
      all.push(...list);
      if (list.length < 100) break;
    }
    return all;
  }

  async function loadCalendarErrors() {
    const end = new Date(now());
    const start = new Date(now() - HEALTH_ERROR_DAYS * DAY_MS);
    const argsList = [
      { status: "posted-error", startDate: start.toISOString(), endDate: end.toISOString() },
      { status: "posted-error" },
    ];
    let lastErr = null;
    for (const args of argsList) {
      try {
        const data = await client.callTool("manypage_get_content_calendar", args);
        return { items: extractCalendarItems(data), error: null };
      } catch (err) {
        lastErr = err;
      }
    }
    return { items: [], error: scrubAutomationText(lastErr?.message || "kalender gagal") };
  }

  async function refreshHealth(channelIds = null) {
    assertLoaded();
    const wanted = channelIds ? new Set(channelIds.map(String)) : new Set(state.lists.map((l) => l.channelId));
    let listError = null;
    let channels = [];
    try {
      channels = await rawChannels();
    } catch (err) {
      listError = scrubAutomationText(err.message);
    }
    const calendar = listError ? { items: [], error: listError } : await loadCalendarErrors();
    const byId = new Map(channels.map((c) => [String(c.id), c]));
    for (const id of wanted) {
      const raw = byId.get(String(id)) || null;
      const postedErrors = raw && !calendar.error ? recentPostedErrors(calendar.items, { id, name: raw.name }, now()) : [];
      const health = evaluateAccountHealth({
        found: Boolean(raw),
        raw,
        listError,
        calendarError: calendar.error,
        postedErrors,
      });
      state.health[id] = {
        channelId: id,
        channelName: raw?.name || state.lists.find((l) => l.channelId === id)?.channelName || id,
        ...health,
        checkedAt: iso(),
      };
    }
    save();
    return Object.values(state.health);
  }

  function publicHealth(channelId) {
    return (
      state.health[channelId] || {
        channelId,
        channelName: state.lists.find((l) => l.channelId === channelId)?.channelName || channelId,
        status: "tidak_diketahui",
        label: "Tidak diketahui",
        reason: "Belum dicek.",
        checkedAt: null,
      }
    );
  }

  function occupiedSlots(channelId) {
    const taken = new Set(legacyOccupiedSlots(channelId) || []);
    for (const item of state.items) {
      if (item.channelId !== channelId) continue;
      for (const c of item.clips || []) {
        if (c.postTime && ["scheduling", "scheduled", "needs_check", "dry_run"].includes(c.status)) taken.add(c.postTime);
      }
    }
    return taken;
  }

  /** Interval jadwal akun menurut daftar Auto-Clipper (dipakai juga oleh bot Telegram). */
  function intervalFor(channelId) {
    return state.lists.find((l) => l.channelId === channelId)?.intervalMin || DEFAULT_INTERVAL_MIN;
  }

  function alreadyKnown(channelId, videoId) {
    if (state.items.some((i) => i.channelId === channelId && i.videoId === videoId && i.status !== "cancelled")) return true;
    const legacy = legacyKnownVideos(channelId) || [];
    return legacy.includes(videoId);
  }

  function normalizeSettings(input, existing) {
    const name = String(input?.name ?? existing?.name ?? "").trim();
    if (!name || name.length > 60) throw fail("Nama daftar wajib diisi (maksimal 60 karakter).");
    const topic = String(input?.topic ?? existing?.topic ?? "").trim().slice(0, 80);
    const lookbackDays = Number(input?.lookbackDays ?? existing?.lookbackDays ?? DEFAULT_LOOKBACK_DAYS);
    if (!Number.isInteger(lookbackDays) || lookbackDays < 1 || lookbackDays > 14) throw fail("Jendela hari harus 1-14.");
    const intervalMin = Number(input?.intervalMin ?? existing?.intervalMin ?? DEFAULT_INTERVAL_MIN);
    if (!Number.isInteger(intervalMin) || intervalMin < 15 || intervalMin > 1440) throw fail("Interval harus 15-1440 menit.");
    const checkTime = parseCheckTime(input?.checkTime ?? existing?.checkTime ?? DEFAULT_CHECK_TIME);
    const clipsPerVideo = Number(input?.clipsPerVideo ?? existing?.clipsPerVideo ?? 2);
    if (!Number.isInteger(clipsPerVideo) || clipsPerVideo < 1 || clipsPerVideo > 5) throw fail("Jumlah klip per video harus 1-5.");
    const focusTopics = String(input?.focusTopics ?? existing?.focusTopics ?? "").trim().slice(0, 200);
    const rawDuration =
      input?.targetDuration === undefined || input?.targetDuration === null || input?.targetDuration === ""
        ? existing?.targetDuration || 60
        : Number(input.targetDuration);
    if (!Number.isInteger(rawDuration) || rawDuration < 10 || rawDuration > 300) throw fail("Durasi klip harus 10-300 detik.");
    const cutMode = String(input?.cutMode ?? existing?.cutMode ?? "ai");
    if (!["ai", "sequential"].includes(cutMode)) throw fail("Mode pemotongan tidak dikenal.");
    // Aktif otomatis saat mode berurutan baru dipilih; hanya berlaku untuk mode berurutan.
    const evenDefault = existing?.cutMode === "sequential" ? existing.skipEvenParts === true : true;
    const skipRaw = input?.skipEvenParts ?? evenDefault;
    if (typeof skipRaw !== "boolean") throw fail("Nilai skipEvenParts harus true/false.");
    const captionFooter = String(input?.captionFooter ?? existing?.captionFooter ?? "").trim() || DEFAULT_CAPTION_FOOTER;
    if (captionFooter.length > CAPTION_FOOTER_MAX) throw fail(`Teks penutup caption maksimal ${CAPTION_FOOTER_MAX} karakter.`);
    return {
      name,
      topic,
      lookbackDays,
      intervalMin,
      checkTime,
      clipsPerVideo,
      focusTopics,
      targetDuration: rawDuration,
      cutMode,
      segmentSeconds: SEGMENT_SECONDS,
      skipEvenParts: cutMode === "sequential" && skipRaw,
      captionFooter,
    };
  }

  async function resolveTargetChannel(channelId) {
    const channels = await rawChannels();
    const channel = channels.find((c) => String(c.id) === String(channelId || ""));
    if (!channel) throw fail("Pilih channel tujuan dari daftar ManyPage.");
    return {
      id: String(channel.id),
      name: String(channel.name || channel.username || channel.id),
      platform: String(channel.platformType || ""),
    };
  }

  async function materializeSource(token) {
    const classified = classifyWatchInput(token);
    if (classified.kind === "channel") {
      return { source: classified.raw, sourceUrl: classified.sourceUrl };
    }
    const channel = await resolveVideoChannel(classified.videoUrl);
    if (channel.kind !== "channel") throw fail("Channel dari link video tidak bisa diambil.");
    return { source: classified.raw, sourceUrl: channel.sourceUrl };
  }

  async function saveList(input) {
    assertLoaded();
    const existing = input?.id ? requireList(input.id) : null;
    if (!existing && state.lists.length >= MAX_LISTS) throw fail(`Maksimal ${MAX_LISTS} daftar.`);
    const settings = normalizeSettings(input, existing);
    const channel = await resolveTargetChannel(input?.channelId ?? existing?.channelId);
    const retargeted = existing && existing.channelId !== channel.id;
    const list = existing || {
      id: `list-${crypto.randomBytes(4).toString("hex")}`,
      enabled: false,
      sources: [],
      createdAt: iso(),
      lastCheckedAt: null,
      lastDailyDate: null,
    };
    Object.assign(list, settings, {
      channelId: channel.id,
      channelName: channel.name,
      platform: channel.platform,
      updatedAt: iso(),
    });
    if (retargeted) {
      list.enabled = false;
      cancelPending(list.id, "Akun tujuan diubah.");
    }
    if (!existing) state.lists.push(list);
    save();
    return publicList(list);
  }

  async function addSources(listId, input) {
    assertLoaded();
    const list = requireList(listId);
    const tokens = Array.isArray(input?.sources)
      ? input.sources.map((raw, i) => ({ line: i + 1, raw: String(raw) }))
      : parseBulkText(input?.text ?? input?.bulk ?? "");
    if (!tokens.length) throw fail("Tidak ada link untuk ditambahkan.");
    if (list.sources.length + tokens.length > MAX_SOURCES_PER_LIST + 50) {
      throw fail(`Satu daftar maksimal ${MAX_SOURCES_PER_LIST} channel.`);
    }
    const existingUrls = new Set(list.sources.map((s) => s.sourceUrl));
    const added = [];
    const duplicates = [];
    const invalid = [];
    const resolved = await mapPool(tokens, CHANNEL_CONCURRENCY, async (token) => {
      try {
        const src = await materializeSource(token.raw);
        return { token, src, error: null };
      } catch (err) {
        return { token, src: null, error: err.message || "tidak valid" };
      }
    });
    for (const row of resolved) {
      if (row.error) {
        invalid.push({ line: row.token.line, raw: row.token.raw, error: row.error });
        continue;
      }
      if (existingUrls.has(row.src.sourceUrl)) {
        duplicates.push({ line: row.token.line, raw: row.token.raw, sourceUrl: row.src.sourceUrl });
        continue;
      }
      if (list.sources.length >= MAX_SOURCES_PER_LIST) {
        invalid.push({ line: row.token.line, raw: row.token.raw, error: `Melebihi batas teknis ${MAX_SOURCES_PER_LIST} link.` });
        continue;
      }
      const item = {
        id: `src-${crypto.randomBytes(4).toString("hex")}`,
        source: row.src.source,
        sourceUrl: row.src.sourceUrl,
        addedAt: iso(),
      };
      list.sources.push(item);
      existingUrls.add(item.sourceUrl);
      added.push(item);
    }
    list.updatedAt = iso();
    save();
    return {
      added: added.length,
      duplicates: duplicates.length,
      invalid,
      duplicateRows: duplicates,
      sources: list.sources,
    };
  }

  async function editSource(listId, sourceId, input) {
    assertLoaded();
    const list = requireList(listId);
    if (!SOURCE_ID_RE.test(String(sourceId))) throw fail("Link tidak ditemukan.", 404);
    const src = list.sources.find((s) => s.id === sourceId);
    if (!src) throw fail("Link tidak ditemukan.", 404);
    const next = await materializeSource(input?.source ?? input?.raw ?? "");
    if (list.sources.some((s) => s.id !== sourceId && s.sourceUrl === next.sourceUrl)) {
      throw fail("Link itu sudah ada di daftar ini (duplikat).");
    }
    src.source = next.source;
    src.sourceUrl = next.sourceUrl;
    src.updatedAt = iso();
    list.updatedAt = iso();
    save();
    return src;
  }

  function deleteSource(listId, sourceId) {
    assertLoaded();
    const list = requireList(listId);
    if (!SOURCE_ID_RE.test(String(sourceId))) throw fail("Link tidak ditemukan.", 404);
    const before = list.sources.length;
    list.sources = list.sources.filter((s) => s.id !== sourceId);
    if (list.sources.length === before) throw fail("Link tidak ditemukan.", 404);
    list.updatedAt = iso();
    save();
  }

  async function setEnabled(id, enabled) {
    assertLoaded();
    const list = requireList(id);
    if (typeof enabled !== "boolean") throw fail("Nilai enabled harus true/false.");
    if (enabled && !list.enabled) {
      if (!list.sources.length) throw fail("Tambah minimal satu channel YouTube sebelum mengaktifkan.");
      // Aktifkan tidak langsung menjadwalkan. Kesehatan akun dicek lagi sebelum tiap jadwal.
      list.enabled = true;
    } else if (!enabled) {
      list.enabled = false;
      cancelPending(list.id, "Daftar dinonaktifkan.");
    }
    list.updatedAt = iso();
    save();
    return publicList(list);
  }

  function deleteList(id) {
    assertLoaded();
    requireList(id);
    cancelPending(id, "Daftar dihapus.");
    state.lists = state.lists.filter((l) => l.id !== id);
    save();
  }

  function listDue(list, force) {
    if (force) return true;
    const [h, m] = String(list.checkTime || DEFAULT_CHECK_TIME).split(":").map(Number);
    const dueMin = h * 60 + m;
    if (wibMinutes(now()) < dueMin) return false;
    return list.lastDailyDate !== wibDateKey(now());
  }

  async function discoverList(list) {
    const found = [];
    await mapPool(list.sources, CHANNEL_CONCURRENCY, async (src) => {
      try {
        const channelId = await resolveChannelIdCached(src.sourceUrl);
        const rss = await fetchRssVideos(channelId);
        const live = await liveStatusMap(src.sourceUrl);
        for (const v of rss) {
          if (!inLookbackWindow(v.publishedMs, now(), list.lookbackDays)) continue;
          if (isLiveOrUpcoming(live.get(v.id))) continue;
          found.push({ ...v, sourceUrl: src.sourceUrl });
        }
      } catch (err) {
        addError(list, `Gagal memeriksa ${src.sourceUrl}: ${err.message}`);
      }
    });
    list.lastCheckedAt = iso();
    list.lastDailyDate = wibDateKey(now());
    if (!list.enabled || findList(list.id) !== list) return;
    const fresh = [];
    const seen = new Set();
    for (const v of found) {
      if (seen.has(v.id)) continue;
      seen.add(v.id);
      if (alreadyKnown(list.channelId, v.id)) continue;
      fresh.push(v);
    }
    fresh.sort((a, b) => (a.publishedMs || 0) - (b.publishedMs || 0));
    for (const v of fresh) {
      state.items.push({
        id: `item-${crypto.randomBytes(6).toString("hex")}`,
        listId: list.id,
        listName: list.name,
        channelId: list.channelId,
        channelName: list.channelName,
        videoId: v.id,
        videoTitle: v.title,
        videoUrl: v.url,
        publishedAt: v.published,
        status: "pending",
        attempts: 0,
        nextAttemptAt: null,
        clips: null,
        streamingLink: null,
        streamingCode: null,
        error: null,
        holdReason: null,
        createdAt: iso(),
        updatedAt: iso(),
      });
    }
    save();
  }

  /** Susun semua part dulu; render menyusul bertahap. */
  async function planSegments(list, item) {
    if (!segments) throw new Error("Pemotong berurutan belum dipasang.");
    const meta = await segments.prepare({ url: item.videoUrl, itemId: item.id });
    const parts = splitSegments(meta.duration, list.segmentSeconds || SEGMENT_SECONDS);
    item.cutMode = "sequential";
    if (!parts.length) throw new Error("Durasi video tidak cukup untuk dipotong per part.");
    item.jobId = meta.jobId;
    if (meta.videoTitle) item.videoTitle = meta.videoTitle;
    item.streamingLink = meta.streamingLink;
    item.streamingCode = meta.streamingCode;
    if (parts.length === MAX_SEGMENTS_PER_VIDEO && meta.duration - parts[parts.length - 1].endSec >= MIN_SEGMENT_SECONDS) {
      addError(list, `${item.videoTitle}: video terlalu panjang, hanya ${parts.length} part pertama yang diproses.`);
    }
    item.clips = parts.map((p) => ({
      clipId: `part-${String(p.partNumber).padStart(3, "0")}`,
      partNumber: p.partNumber,
      startSec: p.startSec,
      endSec: p.endSec,
      title: partTitle(item.videoTitle, p.partNumber),
      excerpt: "",
      mediaName: null,
      status: "planned",
      caption: null,
      draftId: null,
      postTime: null,
    }));
    save();
  }

  async function renderSegmentClips(item, wanted) {
    await segments.prepare({ url: item.videoUrl, itemId: item.id });
    const out = await segments.render({
      itemId: item.id,
      parts: wanted.map(({ clipId, startSec, endSec, title }) => ({ clipId, startSec, endSec, title })),
    });
    fs.mkdirSync(clipDir, { recursive: true });
    const byId = new Map((out || []).map((c) => [c.clipId, c]));
    for (const clip of wanted) {
      const made = byId.get(clip.clipId);
      if (!made) throw new Error(`Part ${clip.partNumber} gagal dirender.`);
      const mediaName = `${crypto.randomBytes(16).toString("hex")}.mp4`;
      fs.copyFileSync(made.filePath, path.join(clipDir, mediaName));
      fs.rmSync(made.filePath, { force: true });
      clip.mediaName = mediaName;
      if (clip.status === "planned") clip.status = "ready";
    }
    save();
  }

  /** Satu tahap mode berurutan. true = masih ada part untuk putaran berikutnya. */
  async function runSegmentBatch(list, item) {
    if (list.skipEvenParts) {
      for (const clip of item.clips) {
        if (isEvenPart(clip.partNumber) && ["planned", "ready", "drafted"].includes(clip.status)) clip.status = "skipped";
      }
      save();
    }
    const open = item.clips.filter((c) => !["scheduled", "needs_check", "dry_run", "skipped"].includes(c.status));
    const batch = open.slice(0, SEGMENT_BATCH);
    await requireStreamingLink(item);
    const toRender = batch.filter(
      (c) => c.status === "planned" || (["ready", "drafted"].includes(c.status) && !(c.mediaName && mediaPath(c.mediaName))),
    );
    if (toRender.length) {
      if (!stillActive(list, item)) return true;
      await renderSegmentClips(item, toRender);
    }
    for (const clip of batch) {
      if (!stillActive(list, item) || !(await publishClip(list, item, clip))) return true;
    }
    return open.length > batch.length;
  }

  async function prepareClips(list, item) {
    const out = await produceClips({
      url: item.videoUrl,
      focusTopics: list.focusTopics,
      count: list.clipsPerVideo,
      targetDuration: list.targetDuration || 60,
    });
    if (!out?.clips?.length) throw new Error("Tidak ada klip yang dihasilkan dari video ini.");
    fs.mkdirSync(clipDir, { recursive: true });
    const clips = out.clips.slice(0, list.clipsPerVideo).map((c) => {
      const mediaName = `${crypto.randomBytes(16).toString("hex")}.mp4`;
      fs.copyFileSync(c.filePath, path.join(clipDir, mediaName));
      const title = String(c.title || "Klip Urus Klip").replace(/\*/g, "").trim().slice(0, 140) || "Klip Urus Klip";
      return { clipId: c.clipId, title, excerpt: String(c.excerpt || "").slice(0, 1500), mediaName, status: "ready", caption: null, draftId: null, postTime: null };
    });
    item.jobId = out.jobId;
    if (out.videoTitle) item.videoTitle = out.videoTitle;
    if (out.streamingLink) item.streamingLink = out.streamingLink;
    if (out.streamingCode) item.streamingCode = out.streamingCode;
    item.clips = clips;
    save();
  }

  async function requireStreamingLink(item) {
    const link = String(item.streamingLink || "").trim();
    if (!isValidStreamingLink(link)) {
      throw new Error("Link versi lengkap belum tersedia. Posting ditahan sampai video tersimpan di Urus Streaming.");
    }
    if (typeof verifyStreaming === "function") {
      const ok = await verifyStreaming(link);
      if (!ok) throw new Error("Link versi lengkap belum bisa diverifikasi. Posting ditahan.");
    }
    return link;
  }

  function markNeedsCheck(list, clip, message) {
    clip.status = "needs_check";
    clip.error = scrubAutomationText(message);
    addError(list, `Klip "${clip.title}" perlu dicek manual di ManyPage (tidak diulang otomatis): ${message}`);
    save();
  }

  function dropScheduledFiles(item, clip) {
    if (!clip.mediaName || !MEDIA_RE.test(clip.mediaName)) return;
    const media = path.join(clipDir, clip.mediaName);
    try {
      removeClipFiles?.({ jobId: item.jobId, clipId: clip.clipId, mediaPath: media });
    } catch {
      // abaikan
    }
    try {
      fs.rmSync(media, { force: true });
      clip.mediaName = null;
      save();
    } catch {
      // terkunci
    }
  }

  const stillActive = (list, item) => list.enabled && findList(list.id) === list && ["pending", "held"].includes(item.status);

  async function publishClip(list, item, clip) {
    if (clip.status === "drafting" || clip.status === "scheduling") {
      markNeedsCheck(list, clip, "Proses terhenti saat menghubungi ManyPage.");
      return true;
    }
    const streamingLink = await requireStreamingLink(item);
    const footer = list.captionFooter || DEFAULT_CAPTION_FOOTER;
    if (!clip.caption || !captionHasWatchLinks(clip.caption, streamingLink, footer)) {
      // Part berurutan memakai judulnya sendiri supaya "Part N" tidak hilang.
      const shortTitle = clip.partNumber
        ? clip.title
        : await caption({ videoTitle: item.videoTitle, clipTitle: clip.title, excerpt: clip.excerpt });
      clip.caption = composeWatchCaption(streamingLink, shortTitle || clip.title, footer);
      save();
    }
    if (!captionHasWatchLinks(clip.caption, streamingLink, footer)) {
      throw new Error("Caption tanpa link versi lengkap tidak dikirim.");
    }
    if (!stillActive(list, item)) return false;
    if (dryRun) {
      clip.postTime = nextIntervalSlot(occupiedSlots(item.channelId), list.intervalMin, now());
      clip.status = "dry_run";
      save();
      return true;
    }
    const videoUrl = `${publicBase}/media/automation/${clip.mediaName}`;
    if (!clip.draftId) {
      const checked = await client.callTool("manypage_validate_post", {
        postType: "video",
        title: clip.title,
        caption: clip.caption,
        video: videoUrl,
      });
      const v = checked?.data ?? checked;
      if (v?.isValid !== true) throw new Error(`Validasi ManyPage gagal: ${(v?.errors || []).join("; ") || "payload tidak valid"}`);
      if (!stillActive(list, item)) return false;
      clip.status = "drafting";
      save();
      let res;
      try {
        res = await client.callTool("manypage_create_draft", {
          postType: "video",
          title: clip.title,
          caption: clip.caption,
          imageUrl: videoUrl,
          mimeType: "video/mp4",
          fileName: clip.mediaName,
        });
      } catch (err) {
        if (!isDefiniteRejection(err)) {
          markNeedsCheck(list, clip, err.message);
          return true;
        }
        clip.status = "ready";
        save();
        throw err;
      }
      const draftId = findDraftId(res);
      if (!draftId) {
        markNeedsCheck(list, clip, "ManyPage tidak mengembalikan draftId.");
        return true;
      }
      clip.draftId = draftId;
      clip.status = "drafted";
      save();
    }
    if (!stillActive(list, item)) return false;
    const postTime = nextIntervalSlot(occupiedSlots(item.channelId), list.intervalMin, now());
    const args = { draftId: clip.draftId, channelIds: [item.channelId], postTime, timezone: DEFAULT_TIMEZONE };
    await client.callTool("manypage_prepare_schedule", args);
    if (!stillActive(list, item)) return false;
    clip.postTime = postTime;
    clip.status = "scheduling";
    save();
    try {
      await client.callTool("manypage_schedule_post", args);
    } catch (err) {
      if (!isDefiniteRejection(err)) {
        markNeedsCheck(list, clip, err.message);
        return true;
      }
      clip.status = "drafted";
      clip.postTime = null;
      save();
      throw err;
    }
    clip.status = "scheduled";
    clip.error = null;
    save();
    dropScheduledFiles(item, clip);
    return true;
  }

  function holdItem(item, reason) {
    item.status = "held";
    item.holdReason = scrubAutomationText(reason);
    item.error = item.holdReason;
    item.updatedAt = iso();
    save();
  }

  async function processItem(list, item) {
    await refreshHealth([list.channelId]);
    const health = publicHealth(list.channelId);
    if (health.status !== "sehat") {
      holdItem(item, `Ditahan: akun ${health.label}. ${health.reason || ""}`.trim());
      return;
    }
    if (item.attempts >= 5) {
      item.status = "failed";
      item.error = item.error || "Proses terhenti berulang kali.";
      item.updatedAt = iso();
      save();
      return;
    }
    item.status = "pending";
    item.holdReason = null;
    item.attempts += 1;
    item.updatedAt = iso();
    save();
    try {
      if (!item.clips) {
        if (list.cutMode === "sequential") await planSegments(list, item);
        else await prepareClips(list, item);
      }
      if (item.cutMode === "sequential") {
        const more = await runSegmentBatch(list, item);
        if (!["pending", "held"].includes(item.status)) return;
        if (more) {
          // Tahap berhasil: hitungan percobaan diulang dari nol.
          item.attempts = 0;
          item.error = null;
          item.nextAttemptAt = null;
          return;
        }
      } else {
        await requireStreamingLink(item);
        for (const clip of item.clips) {
          if (["scheduled", "needs_check", "dry_run"].includes(clip.status)) continue;
          if (!stillActive(list, item) || !(await publishClip(list, item, clip))) return;
        }
      }
      if (!["pending", "held"].includes(item.status)) return;
      item.status = item.clips.some((c) => c.status === "needs_check") ? "needs_check" : dryRun ? "dry_run" : "done";
      item.error = null;
      item.nextAttemptAt = null;
    } catch (err) {
      addError(list, `${item.videoTitle}: ${err.message}`);
      if (!["pending", "held"].includes(item.status)) return;
      item.error = scrubAutomationText(err.message);
      if (item.attempts >= 5) item.status = "failed";
      else item.nextAttemptAt = new Date(now() + backoffMs(item.attempts)).toISOString();
    } finally {
      item.updatedAt = iso();
      if (!["pending", "held"].includes(item.status)) dropSegmentSource(item);
      save();
    }
  }

  async function tick({ forceDiscover = false } = {}) {
    if (running || loadError) return { skipped: true };
    running = true;
    try {
      lastTickAt = iso();
      const active = state.lists.filter((l) => l.enabled && findList(l.id) === l);
      if (active.length) {
        await refreshHealth([...new Set(active.map((l) => l.channelId))]);
      }
      for (const list of [...state.lists]) {
        if (!list.enabled || findList(list.id) !== list) continue;
        if (!listDue(list, forceDiscover)) continue;
        try {
          await discoverList(list);
        } catch (err) {
          addError(list, `Gagal memeriksa daftar: ${err.message}`);
        }
      }
      let processed = 0;
      // Akun yang part videonya belum habis: video lain menunggu agar urutan slot tidak tercampur.
      const busyChannels = new Set();
      const queue = state.items.filter(
        (i) =>
          ["pending", "held"].includes(i.status) &&
          (!i.nextAttemptAt || Date.parse(i.nextAttemptAt) <= now()) &&
          state.lists.some((l) => l.id === i.listId && l.enabled),
      );
      for (const item of queue) {
        if (processed >= MAX_VIDEOS_PER_TICK) break;
        const list = findList(item.listId);
        if (!list?.enabled || busyChannels.has(item.channelId)) continue;
        await processItem(list, item);
        processed += 1;
        if (item.cutMode === "sequential" && item.status === "pending") busyChannels.add(item.channelId);
      }
      save();
      return { skipped: false, processed };
    } finally {
      running = false;
    }
  }

  function publicList(list) {
    const queueCount = state.items.filter((i) => i.listId === list.id && ["pending", "held"].includes(i.status)).length;
    return {
      id: list.id,
      name: list.name,
      topic: list.topic || "",
      channelId: list.channelId,
      channelName: list.channelName,
      platform: list.platform,
      lookbackDays: list.lookbackDays,
      intervalMin: list.intervalMin,
      checkTime: list.checkTime,
      clipsPerVideo: list.clipsPerVideo,
      focusTopics: list.focusTopics,
      targetDuration: list.targetDuration || 60,
      cutMode: list.cutMode === "sequential" ? "sequential" : "ai",
      segmentSeconds: list.segmentSeconds || SEGMENT_SECONDS,
      skipEvenParts: list.cutMode === "sequential" && list.skipEvenParts === true,
      captionFooter: list.captionFooter || DEFAULT_CAPTION_FOOTER,
      enabled: list.enabled === true,
      lastCheckedAt: list.lastCheckedAt || null,
      sourceCount: (list.sources || []).length,
      queueCount,
      sources: (list.sources || []).map((s) => ({ id: s.id, source: s.source, sourceUrl: s.sourceUrl })),
      health: publicHealth(list.channelId),
    };
  }

  function history(limit = 80) {
    const rows = [];
    for (const item of [...state.items].reverse()) {
      const base = {
        at: item.updatedAt,
        source: item.listName,
        video: item.videoTitle,
        videoUrl: item.videoUrl,
        channel: item.channelName,
        streamingLink: isValidStreamingLink(item.streamingLink) ? item.streamingLink : null,
        publishedAt: item.publishedAt || null,
      };
      const clips = item.clips ? item.clips.filter((c) => c.status !== "skipped") : [null];
      for (const c of clips) {
        rows.push({
          ...base,
          clip: c?.title || null,
          postTime: c?.postTime || null,
          status: item.status === "held" ? "held" : !c || ["planned", "ready", "drafted"].includes(c.status) ? item.status : c.status,
          error: c?.error || item.error || item.holdReason || null,
        });
        if (rows.length >= limit) return rows;
      }
    }
    return rows;
  }

  function status() {
    const lists = state.lists.map(publicList);
    const accounts = [...new Set(state.lists.map((l) => l.channelId))].map((id) => publicHealth(id));
    return {
      ok: !loadError,
      error: loadError || undefined,
      dryRun,
      running,
      lastTickAt,
      lists,
      health: accounts,
      history: history(),
      errors: state.errors.slice(-20).reverse(),
    };
  }

  async function channels() {
    const raw = await rawChannels();
    return raw.map((c) => ({
      id: String(c.id),
      name: String(c.name || c.username || c.id),
      platformType: String(c.platformType || ""),
      isConnected: Boolean(c.isConnected),
    }));
  }

  function mediaPath(name) {
    if (!MEDIA_RE.test(String(name))) return null;
    const p = path.join(clipDir, name);
    return fs.existsSync(p) ? p : null;
  }

  return {
    occupiedPostTimes: (channelId) => [...occupiedSlots(channelId)],
    intervalFor,
    saveList,
    addSources,
    editSource,
    deleteSource,
    setEnabled,
    deleteList,
    tick,
    runNow: () => tick({ forceDiscover: true }),
    refreshHealth,
    status,
    channels,
    mediaPath,
    isRunning: () => running,
  };
}
