/**
 * Urus Klip — catatan pemakaian token Gemini API.
 * Angka hanya dari usageMetadata. Tulis atomik + kunci file agar tahan restart
 * dan aman bila engine Python ikut mencatat.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  USD_IDR as META_USD_IDR,
  billingLabel,
  metaPathBesideUsage,
  ratesForModel,
  readMeta,
} from "./gemini-meta.mjs";

export const SOURCES = ["chat", "analisis", "auto-posting"];
export const SOURCE_LABELS = {
  chat: "Chat asisten",
  analisis: "Analisis klip",
  "auto-posting": "Auto-posting",
};

/** Kurs perkiraan untuk tampilan Rupiah. Bukan kurs transaksi. */
export const USD_IDR = META_USD_IDR;
export const PRICING_CHECKED = "2026-12-28";
export const MAX_RECORDS = 8000;

const LOCK_WAIT_MS = 2000;
const LOCK_STALE_MS = 8000;

/**
 * Harga resmi Google, USD per 1 juta token, tier berbayar standar.
 * gemini-3.5-flash dialihkan ke tarif gemini-3.6-flash yang tersimpan.
 * Sumber: https://ai.google.dev/gemini-api/docs/pricing
 */
export function priceFor(model, atMs = Date.now(), meta = null) {
  return ratesForModel(meta || readMeta(null), model, atMs);
}

function count(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Ambil angka asli. Tanpa promptTokenCount bilangan bulat, tidak ada catatan. */
export function usageFromResponse(response, { source, model, at = new Date().toISOString() } = {}) {
  const meta = response && typeof response === "object" ? response.usageMetadata : null;
  if (!meta || typeof meta !== "object" || !Number.isInteger(meta.promptTokenCount)) return null;
  if (!SOURCES.includes(source)) return null;
  const promptTokenCount = count(meta.promptTokenCount);
  const candidatesTokenCount = count(meta.candidatesTokenCount);
  const thoughtsTokenCount = count(meta.thoughtsTokenCount);
  const cachedContentTokenCount = count(meta.cachedContentTokenCount);
  const totalTokenCount = Number.isInteger(meta.totalTokenCount)
    ? count(meta.totalTokenCount)
    : promptTokenCount + candidatesTokenCount + thoughtsTokenCount;
  return {
    id: crypto.randomUUID(),
    at,
    source,
    model: String(model || "").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 80) || "unknown",
    promptTokenCount,
    candidatesTokenCount,
    thoughtsTokenCount,
    cachedContentTokenCount,
    totalTokenCount,
  };
}

export function estimateCostUsd(record, meta = null) {
  const price = priceFor(record.model, Date.parse(record.at) || Date.now(), meta);
  if (!price) return null;
  const cached = Math.min(record.cachedContentTokenCount || 0, record.promptTokenCount || 0);
  const uncached = Math.max(0, (record.promptTokenCount || 0) - cached);
  const output = (record.candidatesTokenCount || 0) + (record.thoughtsTokenCount || 0);
  return (uncached * price.input + cached * price.cached + output * price.output) / 1_000_000;
}

function emptyStore(startedAt) {
  return { startedAt: startedAt || null, records: [] };
}

function readStore(filePath) {
  if (!fs.existsSync(filePath)) return emptyStore(null);
  const raw = fs.readFileSync(filePath, "utf-8");
  if (!raw.trim()) return emptyStore(null);
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || !Array.isArray(data.records)) {
    throw new Error("Catatan pemakaian Gemini rusak.");
  }
  return { startedAt: typeof data.startedAt === "string" ? data.startedAt : null, records: data.records };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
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
      if (Date.now() - started > LOCK_WAIT_MS) throw new Error("Catatan pemakaian Gemini sedang dikunci.");
      sleep(20);
    }
  }
}

function writeAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, "utf-8");
  fs.renameSync(tmp, filePath);
}

/** Tidak pernah melempar ke pemanggil Gemini: gagal catat tidak boleh menggagalkan chat/analisis. */
export function recordGeminiUsage(filePath, response, meta) {
  try {
    const record = usageFromResponse(response, meta);
    if (!record || !filePath) return null;
    return withLock(filePath, () => {
      let store;
      try {
        store = readStore(filePath);
      } catch {
        store = emptyStore(null);
      }
      if (!store.startedAt) store.startedAt = record.at;
      store.records.push(record);
      if (store.records.length > MAX_RECORDS) store.records = store.records.slice(-MAX_RECORDS);
      writeAtomic(filePath, store);
      return record;
    });
  } catch {
    return null;
  }
}

function dayKeyWib(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function addSum(sum, record, costUsd) {
  sum.calls += 1;
  sum.tokens.prompt += record.promptTokenCount || 0;
  sum.tokens.cached += record.cachedContentTokenCount || 0;
  sum.tokens.candidates += record.candidatesTokenCount || 0;
  sum.tokens.thoughts += record.thoughtsTokenCount || 0;
  sum.tokens.total += record.totalTokenCount || 0;
  if (costUsd == null) sum.unknownPriceCalls += 1;
  else {
    sum.costUsd += costUsd;
    sum.costIdr += costUsd * USD_IDR;
  }
}

function blankSum() {
  return {
    calls: 0,
    tokens: { prompt: 0, cached: 0, candidates: 0, thoughts: 0, total: 0 },
    costUsd: 0,
    costIdr: 0,
    unknownPriceCalls: 0,
  };
}

function blankModel(model) {
  return { model, pricedAs: model, ...blankSum() };
}

export function summarizeGeminiUsage(filePath, now = Date.now(), metaPath = metaPathBesideUsage(filePath)) {
  let store = emptyStore(null);
  let readError = null;
  try {
    store = readStore(filePath);
  } catch (err) {
    readError = err.message || "Catatan pemakaian tidak terbaca.";
  }
  const meta = readMeta(metaPath);
  const today = dayKeyWib(new Date(now).toISOString());
  const total = blankSum();
  const todaySum = blankSum();
  const bySource = Object.fromEntries(SOURCES.map((source) => [source, { source, label: SOURCE_LABELS[source], ...blankSum() }]));
  const byModel = {};
  for (const record of store.records) {
    if (!record || !SOURCES.includes(record.source)) continue;
    const cost = estimateCostUsd(record, meta);
    addSum(total, record, cost);
    addSum(bySource[record.source], record, cost);
    if (dayKeyWib(record.at) === today) addSum(todaySum, record, cost);
    const model = record.model || "unknown";
    if (!byModel[model]) byModel[model] = blankModel(model);
    const price = priceFor(model, Date.parse(record.at) || now, meta);
    if (price?.pricedAs) byModel[model].pricedAs = price.pricedAs;
    addSum(byModel[model], record, cost);
  }
  const gratis = meta.billing.status === "gratis";
  const billedCostUsd = gratis ? 0 : total.costUsd;
  const billedCostIdr = gratis ? 0 : total.costIdr;
  const rates = Object.entries(meta.pricing.models).map(([model, row]) => {
    const current = ratesForModel(meta, model, now);
    return {
      model,
      pricedAs: current?.pricedAs || row.pricedAs || model,
      input: current?.input ?? row.input,
      output: current?.output ?? row.output,
      cached: current?.cached ?? row.cached,
    };
  });
  return {
    ok: !readError,
    error: readError || undefined,
    startedAt: store.startedAt,
    updatedAt: store.records.length ? store.records[store.records.length - 1].at : store.startedAt,
    calls: total.calls,
    tokens: total.tokens,
    costUsd: billedCostUsd,
    costIdr: billedCostIdr,
    estimateCostUsd: total.costUsd,
    estimateCostIdr: total.costIdr,
    unknownPriceCalls: total.unknownPriceCalls,
    today: {
      ...todaySum,
      costUsd: gratis ? 0 : todaySum.costUsd,
      costIdr: gratis ? 0 : todaySum.costIdr,
      estimateCostUsd: todaySum.costUsd,
      estimateCostIdr: todaySum.costIdr,
    },
    bySource: SOURCES.map((source) => {
      const row = bySource[source];
      return {
        ...row,
        costUsd: gratis ? 0 : row.costUsd,
        costIdr: gratis ? 0 : row.costIdr,
        estimateCostUsd: row.costUsd,
        estimateCostIdr: row.costIdr,
      };
    }),
    byModel: Object.values(byModel),
    billing: {
      status: meta.billing.status,
      label: billingLabel(meta.billing.status),
      verifiedAt: meta.billing.verifiedAt,
      verifiedNote: meta.billing.verifiedNote,
      actualCostIdr: billedCostIdr,
      actualCostUsd: billedCostUsd,
    },
    pricing: {
      usdIdr: USD_IDR,
      checked: meta.pricing.checkedAt,
      fetchedAt: meta.pricing.fetchedAt,
      lastError: meta.pricing.lastError,
      source: meta.pricing.source,
      rates,
      changes: meta.priceChanges || [],
      note: gratis
        ? "API Gemini bertanda gratis, jadi biaya sebenarnya Rp0. Angka setara tarif berbayar hanya perkiraan dari token tercatat dikali tarif tersimpan."
        : "Biaya dihitung dari token tercatat dikali tarif tersimpan. Tagihan Google bisa berbeda. Tidak ada data sisa kredit dari penyedia.",
    },
    remainingCredit: null,
  };
}

export function defaultUsagePath(rootDir) {
  return process.env.URUS_KLIP_GEMINI_USAGE_PATH || path.join(rootDir, "worker", "gemini-usage.json");
}

/** Tandai awal pencatatan tanpa mengarang pemakaian lama. */
export function ensureUsageStarted(filePath, at = new Date().toISOString()) {
  try {
    return withLock(filePath, () => {
      let store;
      try {
        store = readStore(filePath);
      } catch {
        return null;
      }
      if (store.startedAt) return store.startedAt;
      store.startedAt = at;
      writeAtomic(filePath, store);
      return store.startedAt;
    });
  } catch {
    return null;
  }
}
