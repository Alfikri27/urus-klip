export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

function readParam(params, key) {
  if (!params) return null;
  if (typeof params.get === "function") {
    return params.get(key);
  }
  const val = params[key];
  return val === undefined || val === null ? null : String(val);
}

function parsePositiveInt(raw, fallback) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function parseNonNegativeInt(raw, fallback) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

/**
 * Mempaginasi daftar job yang sudah terurut (terbaru dulu).
 * Bila tidak ada parameter limit/page/offset, kembalikan semua job (kompatibel penuh dengan klien lama).
 */
export function paginateJobsList(sortedJobs, queryParams = null) {
  const list = Array.isArray(sortedJobs) ? sortedJobs : [];
  const total = list.length;
  const failedCount = list.filter((j) => j && j.status === "error").length;

  const rawLimit = readParam(queryParams, "limit");
  const rawPage = readParam(queryParams, "page");
  const rawOffset = readParam(queryParams, "offset");

  const hasPaginationParams =
    (rawLimit !== null && rawLimit !== "") ||
    (rawPage !== null && rawPage !== "") ||
    (rawOffset !== null && rawOffset !== "");

  if (!hasPaginationParams) {
    return {
      paginated: false,
      jobs: list,
      total,
      failedCount,
      hasMore: false,
    };
  }

  const limit = Math.min(MAX_PAGE_LIMIT, Math.max(1, parsePositiveInt(rawLimit, DEFAULT_PAGE_LIMIT)));

  let offset;
  let page;
  if (rawOffset !== null && rawOffset !== "" && (rawPage === null || rawPage === "")) {
    offset = parseNonNegativeInt(rawOffset, 0);
    page = Math.floor(offset / limit) + 1;
  } else {
    page = parsePositiveInt(rawPage, 1);
    offset = (page - 1) * limit;
  }

  const items = list.slice(offset, offset + limit);
  const hasMore = offset + items.length < total;

  return {
    paginated: true,
    jobs: items,
    total,
    page,
    limit,
    offset,
    hasMore,
    failedCount,
  };
}
