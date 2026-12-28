/**
 * Status gratis/berbayar dan tarif Gemini yang tersimpan di worker.
 * Generate API tidak dipakai untuk menebak status billing.
 */
import fs from "node:fs";
import path from "node:path";

export const BILLING_STATUSES = ["gratis", "berbayar", "belum"];
export const DEFAULT_VERIFIED_AT = "2026-12-28T06:25:00.000Z"; // 28 Des 2026 13.25 WIB
export const DEFAULT_VERIFIED_NOTE =
  "28 Des 2026, Google AI Studio, Free tier akun sabaksentrals";
export const PRICING_URL = "https://ai.google.dev/gemini-api/docs/pricing";
export const USD_IDR = 16700;
export const REFRESH_MS = 24 * 60 * 60 * 1000;
export const MAX_PRICE_CHANGES = 80;

const LOCK_WAIT_MS = 2000;
const LOCK_STALE_MS = 8000;

export function defaultMetaPath(rootDir) {
  return process.env.URUS_KLIP_GEMINI_META_PATH || path.join(rootDir, "worker", "gemini-meta.json");
}

export function metaPathBesideUsage(usagePath) {
  if (process.env.URUS_KLIP_GEMINI_META_PATH) return process.env.URUS_KLIP_GEMINI_META_PATH;
  return path.join(path.dirname(usagePath), "gemini-meta.json");
}

/** Tarif awal yang sudah dicek 28 Des 2026. Dipakai sampai penyegaran resmi berhasil. */
export function seedModels() {
  return {
    "gemini-3.5-flash-lite": {
      pricedAs: "gemini-3.5-flash-lite",
      input: 0.3,
      output: 2.5,
      cached: 0.03,
    },
    "gemini-3.6-flash": {
      pricedAs: "gemini-3.6-flash",
      input: 0.75,
      output: 3.75,
      cached: 0.075,
      schedule: [
        { until: "2026-12-31", input: 0.75, output: 3.75, cached: 0.075 },
        { from: "2027-01-01", input: 1.5, output: 7.5, cached: 0.15 },
      ],
    },
  };
}

export function seedAliases() {
  return {
    "gemini-flash-lite-latest": "gemini-3.5-flash-lite",
    "gemini-3.5-flash": "gemini-3.6-flash",
    "gemini-flash-latest": "gemini-3.6-flash",
  };
}

export function defaultMeta() {
  return {
    billing: {
      status: "gratis",
      verifiedAt: DEFAULT_VERIFIED_AT,
      verifiedNote: DEFAULT_VERIFIED_NOTE,
      verifiedBy: "pemilik",
    },
    pricing: {
      source: PRICING_URL,
      checkedAt: "2026-12-28T05:00:00.000Z",
      fetchedAt: null,
      lastError: null,
      usdIdr: USD_IDR,
      models: seedModels(),
      aliases: seedAliases(),
    },
    priceChanges: [],
  };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf-8");
  fs.renameSync(tmp, filePath);
}

function withLock(filePath, fn) {
  const lockPath = `${filePath}.lock`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const started = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try {
        return fn();
      } finally {
        fs.closeSync(fd);
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // kunci sudah hilang
        }
      }
    } catch (err) {
      if (err && err.code !== "EEXIST") throw err;
      try {
        const age = Date.now() - fs.statSync(lockPath).mtimeMs;
        if (age > LOCK_STALE_MS) fs.unlinkSync(lockPath);
      } catch {
        // kunci hilang di antara cek
      }
      if (Date.now() - started > LOCK_WAIT_MS) throw new Error("Catatan tarif Gemini sedang dikunci.");
      sleep(20);
    }
  }
}

function finiteRate(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value < 100 ? value : null;
}

function sanitizeModel(raw, fallback) {
  if (!raw || typeof raw !== "object") return fallback || null;
  const input = finiteRate(raw.input);
  const output = finiteRate(raw.output);
  const cached = raw.cached == null ? (fallback ? fallback.cached : null) : finiteRate(raw.cached);
  if (input == null || output == null) return fallback || null;
  const pricedAs = String(raw.pricedAs || fallback?.pricedAs || "").slice(0, 80);
  const out = { pricedAs: pricedAs || fallback?.pricedAs || "unknown", input, output, cached: cached ?? input * 0.1 };
  if (Array.isArray(raw.schedule) && raw.schedule.length) {
    const schedule = [];
    for (const row of raw.schedule) {
      if (!row || typeof row !== "object") continue;
      const sIn = finiteRate(row.input);
      const sOut = finiteRate(row.output);
      const sCached = row.cached == null ? out.cached : finiteRate(row.cached);
      if (sIn == null || sOut == null || sCached == null) continue;
      const item = { input: sIn, output: sOut, cached: sCached };
      if (typeof row.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.until)) item.until = row.until;
      if (typeof row.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.from)) item.from = row.from;
      if (item.until || item.from) schedule.push(item);
    }
    if (schedule.length) out.schedule = schedule;
  } else if (fallback?.schedule) {
    out.schedule = fallback.schedule;
  }
  return out;
}

function sanitizeMeta(raw) {
  const base = defaultMeta();
  if (!raw || typeof raw !== "object") return base;
  const status = BILLING_STATUSES.includes(raw.billing?.status) ? raw.billing.status : "gratis";
  const verifiedAt = typeof raw.billing?.verifiedAt === "string" ? raw.billing.verifiedAt : base.billing.verifiedAt;
  const verifiedNote =
    typeof raw.billing?.verifiedNote === "string" && raw.billing.verifiedNote.trim()
      ? raw.billing.verifiedNote.trim().slice(0, 240)
      : base.billing.verifiedNote;
  const models = { ...base.pricing.models };
  if (raw.pricing?.models && typeof raw.pricing.models === "object") {
    for (const [name, row] of Object.entries(raw.pricing.models)) {
      const clean = sanitizeModel(row, models[name] || null);
      if (clean) models[name] = clean;
    }
  }
  const aliases = { ...base.pricing.aliases };
  if (raw.pricing?.aliases && typeof raw.pricing.aliases === "object") {
    for (const [from, to] of Object.entries(raw.pricing.aliases)) {
      if (typeof from === "string" && typeof to === "string" && models[to]) aliases[from] = to;
    }
  }
  const priceChanges = Array.isArray(raw.priceChanges)
    ? raw.priceChanges
        .filter((row) => row && typeof row === "object" && typeof row.model === "string")
        .slice(-MAX_PRICE_CHANGES)
    : [];
  return {
    billing: {
      status,
      verifiedAt,
      verifiedNote,
      verifiedBy: raw.billing?.verifiedBy === "pemilik" ? "pemilik" : base.billing.verifiedBy,
    },
    pricing: {
      source: PRICING_URL,
      checkedAt: typeof raw.pricing?.checkedAt === "string" ? raw.pricing.checkedAt : base.pricing.checkedAt,
      fetchedAt: typeof raw.pricing?.fetchedAt === "string" ? raw.pricing.fetchedAt : null,
      lastError: typeof raw.pricing?.lastError === "string" ? raw.pricing.lastError.slice(0, 200) : null,
      usdIdr: USD_IDR,
      models,
      aliases,
    },
    priceChanges,
  };
}

export function readMeta(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return defaultMeta();
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    if (!raw.trim()) return defaultMeta();
    return sanitizeMeta(JSON.parse(raw));
  } catch {
    return defaultMeta();
  }
}

export function ensureMeta(filePath) {
  if (!filePath) return defaultMeta();
  return withLock(filePath, () => {
    if (fs.existsSync(filePath)) return readMeta(filePath);
    const meta = defaultMeta();
    writeAtomic(filePath, meta);
    return meta;
  });
}

export function updateMeta(filePath, mutator) {
  return withLock(filePath, () => {
    const current = fs.existsSync(filePath) ? readMeta(filePath) : defaultMeta();
    const next = mutator(current) || current;
    writeAtomic(filePath, next);
    return next;
  });
}

export function setBillingStatus(filePath, status, { at = new Date().toISOString(), note } = {}) {
  if (!BILLING_STATUSES.includes(status)) {
    throw Object.assign(new Error("Status harus Gratis, Berbayar, atau Belum diverifikasi."), { status: 400 });
  }
  const labels = { gratis: "Gratis", berbayar: "Berbayar", belum: "Belum diverifikasi" };
  return updateMeta(filePath, (meta) => {
    meta.billing = {
      status,
      verifiedAt: at,
      verifiedNote: (note || `Diubah pemilik menjadi ${labels[status]}`).slice(0, 240),
      verifiedBy: "pemilik",
    };
    return meta;
  });
}

export function billingLabel(status) {
  if (status === "gratis") return "API Gemini: gratis";
  if (status === "berbayar") return "API Gemini: berbayar";
  return "API Gemini: belum diverifikasi";
}

function dayKeyWib(ms) {
  return new Date(ms + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function ratesForModel(meta, model, atMs = Date.now()) {
  const aliases = meta?.pricing?.aliases || seedAliases();
  const models = meta?.pricing?.models || seedModels();
  const name = String(model || "").trim();
  const pricedAs = models[name] ? name : aliases[name];
  const row = pricedAs ? models[pricedAs] : null;
  if (!row) return null;
  const day = dayKeyWib(atMs);
  let chosen = row;
  if (Array.isArray(row.schedule)) {
    for (const item of row.schedule) {
      if (item.until && day <= item.until) {
        chosen = item;
        break;
      }
      if (item.from && day >= item.from) chosen = item;
    }
  }
  return {
    input: chosen.input,
    output: chosen.output,
    cached: chosen.cached,
    pricedAs: row.pricedAs || pricedAs,
  };
}

export function pricingIsStale(meta, now = Date.now()) {
  const fetched = Date.parse(meta?.pricing?.fetchedAt || "");
  if (!Number.isFinite(fetched)) return true;
  return now - fetched >= REFRESH_MS;
}
