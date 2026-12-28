/**
 * Penyegaran tarif resmi Gemini. Jika parsing tidak yakin, harga lama dipertahankan.
 */
import { PRICING_URL, ratesForModel, updateMeta, readMeta, pricingIsStale } from "./gemini-meta.mjs";

const MODEL_IDS = ["gemini-3.5-flash-lite", "gemini-3.6-flash"];
const FETCH_TIMEOUT_MS = 12000;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MONTHS = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

let refreshInFlight = null;

export function decodePricingHtml(html) {
  return String(html || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ");
}

function isoFromEnglishDate(text) {
  const m = String(text || "")
    .trim()
    .match(/^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})$/);
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  const day = String(m[2]).padStart(2, "0");
  return `${m[3]}-${month}-${day}`;
}

function moneyValues(text) {
  const cleaned = String(text || "").replace(/\$\d+(?:\.\d+)?\s*\/\s*1,000,000[^.\n]*/gi, " ");
  const values = [];
  const re = /\$(\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(cleaned))) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n < 100) values.push(n);
  }
  return values;
}

function parseRateCell(cell) {
  const text = String(cell || "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const through = [...text.matchAll(/\$(\d+(?:\.\d+)?)\s+through\s+([A-Za-z]+ \d{1,2}, \d{4})/gi)];
  const starting = [...text.matchAll(/\$(\d+(?:\.\d+)?)\s+starting\s+([A-Za-z]+ \d{1,2}, \d{4})/gi)];
  if (through.length || starting.length) {
    if (through.length !== 1 || starting.length !== 1) return null;
    const until = isoFromEnglishDate(through[0][2]);
    const from = isoFromEnglishDate(starting[0][2]);
    const a = Number(through[0][1]);
    const b = Number(starting[0][1]);
    if (!until || !from || !(a > 0) || !(b > 0) || a >= 100 || b >= 100) return null;
    return { currentHint: a, schedule: [{ until, value: a }, { from, value: b }] };
  }
  const values = moneyValues(text);
  if (values.length !== 1) return null;
  return { currentHint: values[0], schedule: null };
}

function sectionById(text, id) {
  const marker = `{#${id}}`;
  const start = text.indexOf(marker);
  if (start < 0) return null;
  const next = text.indexOf("\n## ", start + marker.length);
  return text.slice(start, next < 0 ? text.length : next);
}

function standardBlock(section) {
  const std = section.search(/\nStandard\b/);
  if (std < 0) return null;
  const batch = section.slice(std + 1).search(/\nBatch\b/);
  return batch < 0 ? section.slice(std) : section.slice(std, std + 1 + batch);
}

function cellAfter(block, label) {
  const idx = block.indexOf(label);
  if (idx < 0) return null;
  const after = block.slice(idx + label.length);
  const stop = after.search(/\n(?:Input price|Output price|Context caching price|Grounding with|Used to improve)/);
  return (stop < 0 ? after : after.slice(0, stop)).trim();
}

function paidPart(cell) {
  if (!cell) return null;
  const free = cell.search(/Free of charge|Not available/i);
  if (free < 0) return cell;
  const rest = cell.slice(free).replace(/^(Free of charge|Not available)\s*/i, "");
  return rest.trim() || null;
}

function parseModelSection(text, id) {
  const section = sectionById(text, id);
  if (!section) return null;
  const block = standardBlock(section);
  if (!block) return null;
  const input = parseRateCell(paidPart(cellAfter(block, "Input price")));
  const output = parseRateCell(paidPart(cellAfter(block, "Output price (including thinking tokens)")));
  const cached = parseRateCell(paidPart(cellAfter(block, "Context caching price")));
  if (!input || !output) return null;
  const row = {
    pricedAs: id,
    input: input.currentHint,
    output: output.currentHint,
    cached: cached ? cached.currentHint : null,
  };
  if (input.schedule || output.schedule || cached?.schedule) {
    if (!input.schedule || !output.schedule) return null;
    if (input.schedule[0].until !== output.schedule[0].until) return null;
    if (input.schedule[1].from !== output.schedule[1].from) return null;
    const cachedUntil = cached?.schedule ? cached.schedule[0].value : row.cached;
    const cachedFrom = cached?.schedule ? cached.schedule[1].value : row.cached;
    if (cachedUntil == null || cachedFrom == null) return null;
    row.schedule = [
      { until: input.schedule[0].until, input: input.schedule[0].value, output: output.schedule[0].value, cached: cachedUntil },
      { from: input.schedule[1].from, input: input.schedule[1].value, output: output.schedule[1].value, cached: cachedFrom },
    ];
  }
  if (row.cached == null) return null;
  return row;
}

/** Kembalikan model yang yakin terurai. Model yang meragukan tidak dimasukkan. */
export function parsePricingPage(html) {
  const text = decodePricingHtml(html);
  if (!/Gemini Developer API pricing/i.test(text) && !/Paid Tier, per 1M tokens in USD/i.test(text)) {
    return { ok: false, models: {}, reason: "Halaman tarif tidak dikenali." };
  }
  const models = {};
  for (const id of MODEL_IDS) {
    const row = parseModelSection(text, id);
    if (row) models[id] = row;
  }
  if (!models["gemini-3.5-flash-lite"] || !models["gemini-3.6-flash"]) {
    return { ok: false, models, reason: "Tarif model utama tidak terurai dengan yakin." };
  }
  return { ok: true, models };
}

function sameRate(a, b) {
  return a && b && a.input === b.input && a.output === b.output && a.cached === b.cached;
}

function collectChanges(prevMeta, nextModels, at) {
  const changes = [];
  for (const [model, next] of Object.entries(nextModels)) {
    const before = ratesForModel(prevMeta, model);
    const afterMeta = { pricing: { models: { ...prevMeta.pricing.models, [model]: next }, aliases: prevMeta.pricing.aliases } };
    const after = ratesForModel(afterMeta, model);
    if (!before || !after) continue;
    for (const field of ["input", "output", "cached"]) {
      if (before[field] !== after[field]) {
        changes.push({
          at,
          model,
          field,
          old: before[field],
          new: after[field],
        });
      }
    }
    if (!sameRate(before, after) && !changes.some((c) => c.model === model)) {
      changes.push({ at, model, field: "tarif", old: before.input, new: after.input });
    }
  }
  return changes;
}

export async function fetchPricingPage(fetchImpl = fetch) {
  const res = await fetchImpl(PRICING_URL, {
    method: "GET",
    redirect: "follow",
    headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Halaman tarif HTTP ${res.status}`);
  const html = await res.text();
  if (!html || html.length < 500) throw new Error("Halaman tarif kosong.");
  return html;
}

export async function refreshPricing(metaPath, { fetchImpl = fetch, now = Date.now(), force = false } = {}) {
  const current = readMeta(metaPath);
  if (!force && !pricingIsStale(current, now)) return { refreshed: false, meta: current };
  const at = new Date(now).toISOString();
  try {
    const html = await fetchPricingPage(fetchImpl);
    const parsed = parsePricingPage(html);
    if (!parsed.ok) {
      const meta = updateMeta(metaPath, (store) => {
        store.pricing.lastError = parsed.reason;
        return store;
      });
      return { refreshed: false, kept: true, meta, error: parsed.reason };
    }
    const meta = updateMeta(metaPath, (store) => {
      const changes = collectChanges(store, parsed.models, at);
      store.pricing.models = { ...store.pricing.models, ...parsed.models };
      store.pricing.checkedAt = at;
      store.pricing.fetchedAt = at;
      store.pricing.lastError = null;
      if (changes.length) store.priceChanges = [...(store.priceChanges || []), ...changes].slice(-80);
      return store;
    });
    return { refreshed: true, meta };
  } catch (err) {
    const message = err && err.message ? String(err.message).slice(0, 200) : "Pengambilan tarif gagal.";
    const meta = updateMeta(metaPath, (store) => {
      store.pricing.lastError = message;
      return store;
    });
    return { refreshed: false, kept: true, meta, error: message };
  }
}

export function maybeRefreshPricing(metaPath, opts = {}) {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = refreshPricing(metaPath, opts).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}
