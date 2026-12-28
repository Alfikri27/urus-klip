/**
 * Impor link YouTube dari Excel (.xlsx/.xls), CSV, dan TXT.
 * SheetJS dimuat dinamis hanya saat file Excel atau template .xlsx dibutuhkan.
 */

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_WATCH_LINKS = 1000;
export const IMPORT_FILE_ACCEPT = ".xlsx,.xls,.csv,.txt";
export const TEMPLATE_HEADER = "link_youtube";
export const TEMPLATE_EXAMPLE = "https://www.youtube.com/@contohchannel";

export type ImportMode = "merge" | "replace";

export class YoutubeImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YoutubeImportError";
  }
}

export interface ExtractResult {
  links: string[];
  duplicates: number;
}

export interface ImportFileInput {
  name: string;
  bytes: Uint8Array;
}

export interface ApplyImportInput {
  existingText: string;
  importedLinks: string[];
  importedDuplicates: number;
  fileName: string;
  mode: ImportMode;
}

export interface ApplyImportResult {
  text: string;
  uniqueFromFile: number;
  total: number;
  summary: string;
  warning: string | null;
}

type XlsxModule = typeof import("xlsx");

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE_BODY_RE = /^[\p{L}\p{M}\p{N}._-]{1,60}$/u;
const CUSTOM_PATH_RE = /^(c|user)\/[\p{L}\p{M}\p{N}._-]{1,60}$/iu;
const ALLOWED_EXT = new Set(["xlsx", "xls", "csv", "txt"]);

let xlsxLoader: Promise<XlsxModule> | null = null;

async function loadXlsx(): Promise<XlsxModule> {
  if (!xlsxLoader) {
    xlsxLoader = import("xlsx").then((mod) => {
      const withDefault = mod as XlsxModule & { default?: XlsxModule };
      return withDefault.default ?? mod;
    }).catch((err) => {
      xlsxLoader = null;
      throw err;
    });
  }
  return xlsxLoader;
}

function fileExtension(name: string): string {
  const match = name.trim().toLowerCase().match(/\.([a-z0-9]+)$/);
  return match?.[1] ?? "";
}

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[)\].,;:!?]+$/g, "");
}

function looksLikeEmail(token: string): boolean {
  if (/^(?:https?:)?\/\//i.test(token) || /^https?:/i.test(token)) return false;
  return /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(token);
}

interface FoundSource {
  key: string;
  display: string;
  start: number;
  end: number;
}

function classifyYouTubeUrl(raw: string): { key: string; display: string } | null {
  const cleaned = stripTrailingPunctuation(raw.trim());
  if (!cleaned || looksLikeEmail(cleaned)) return null;

  let href = cleaned;
  if (href.startsWith("//")) href = `https:${href}`;
  else if (!/^https?:\/\//i.test(href)) href = `https://${href}`;

  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }

  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!YOUTUBE_HOSTS.has(host)) return null;

  let parts: string[];
  try {
    parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }

  if (host === "youtu.be" || host === "www.youtu.be") {
    const id = parts[0] || "";
    if (!VIDEO_ID_RE.test(id)) return null;
    return { key: `video:${id}`, display: cleaned };
  }

  const videoParam = url.searchParams.get("v");
  if (videoParam && VIDEO_ID_RE.test(videoParam)) {
    return { key: `video:${videoParam}`, display: cleaned };
  }

  const head = (parts[0] || "").toLowerCase();
  if ((head === "shorts" || head === "embed" || head === "live" || head === "v") && VIDEO_ID_RE.test(parts[1] || "")) {
    return { key: `video:${parts[1]}`, display: cleaned };
  }

  if (parts[0]?.startsWith("@")) {
    const handle = parts[0];
    if (!HANDLE_BODY_RE.test(handle.slice(1))) return null;
    return { key: `handle:${handle.slice(1).toLowerCase()}`, display: cleaned };
  }

  if (head === "channel" && CHANNEL_ID_RE.test(parts[1] || "")) {
    return { key: `uc:${parts[1]}`, display: cleaned };
  }

  if ((head === "c" || head === "user") && parts[1]) {
    const slug = `${head}/${parts[1]}`;
    if (!CUSTOM_PATH_RE.test(slug)) return null;
    return { key: `custom:${slug.toLowerCase()}`, display: cleaned };
  }

  return null;
}

function classifyBareToken(raw: string): { key: string; display: string } | null {
  const cleaned = stripTrailingPunctuation(raw.trim());
  if (!cleaned) return null;
  if (CHANNEL_ID_RE.test(cleaned)) return { key: `uc:${cleaned}`, display: cleaned };
  if (cleaned.startsWith("@") && HANDLE_BODY_RE.test(cleaned.slice(1))) {
    return { key: `handle:${cleaned.slice(1).toLowerCase()}`, display: cleaned };
  }
  if (CUSTOM_PATH_RE.test(cleaned)) return { key: `custom:${cleaned.toLowerCase()}`, display: cleaned };
  return classifyYouTubeUrl(cleaned);
}

function overlaps(start: number, end: number, spans: FoundSource[]): boolean {
  return spans.some((span) => start < span.end && end > span.start);
}

interface UrlSpan {
  start: number;
  end: number;
  raw: string;
  youtube: FoundSource | null;
}

function hostOfCandidate(raw: string): string | null {
  const cleaned = stripTrailingPunctuation(raw.trim());
  if (!cleaned || looksLikeEmail(cleaned)) return null;
  let href = cleaned;
  if (href.startsWith("//")) href = `https:${href}`;
  else if (!/^https?:\/\//i.test(href)) {
    if (!/^[a-z0-9.-]+\.[a-z]{2,}(?:[:/]|$)/i.test(href)) return null;
    href = `https://${href}`;
  }
  try {
    return new URL(href).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

function collectUrlSpans(text: string): UrlSpan[] {
  const spans: UrlSpan[] = [];
  const patterns = [
    /(?:https?:\/\/|\/\/)[^\s<>"',;]+/gi,
    /(?:^|[^A-Za-z0-9.@_-])((?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"',;]*)?)/gi,
  ];

  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      const raw = match[1] ?? match[0];
      const start = match[1] ? match.index + match[0].indexOf(match[1]) : match.index;
      const cleaned = stripTrailingPunctuation(raw);
      const end = start + cleaned.length;
      if (spans.some((span) => start < span.end && end > span.start)) continue;
      const host = hostOfCandidate(cleaned);
      if (!host) continue;
      const classified = YOUTUBE_HOSTS.has(host) ? classifyYouTubeUrl(cleaned) : null;
      spans.push({
        start,
        end,
        raw: cleaned,
        youtube: classified ? { ...classified, start, end } : null,
      });
    }
  }

  return spans;
}

function collectBareSources(text: string, occupied: FoundSource[]): FoundSource[] {
  const found: FoundSource[] = [];

  const handleRe = /(^|[^\p{L}\p{M}\p{N}._%+-])(@[\p{L}\p{M}\p{N}._-]{1,60})/gu;
  let handleMatch: RegExpExecArray | null;
  while ((handleMatch = handleRe.exec(text))) {
    const raw = handleMatch[2];
    const start = handleMatch.index + handleMatch[1].length;
    const end = start + raw.length;
    if (overlaps(start, end, occupied) || overlaps(start, end, found)) continue;
    const classified = classifyBareToken(raw);
    if (!classified) continue;
    found.push({ ...classified, start, end });
  }

  const channelRe = /(^|[^A-Za-z0-9_-])(UC[A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/g;
  let channelMatch: RegExpExecArray | null;
  while ((channelMatch = channelRe.exec(text))) {
    const raw = channelMatch[2];
    const start = channelMatch.index + channelMatch[1].length;
    const end = start + raw.length;
    if (overlaps(start, end, occupied) || overlaps(start, end, found)) continue;
    found.push({ key: `uc:${raw}`, display: raw, start, end });
  }

  const customRe = /(^|[^A-Za-z0-9_/-])((?:c|user)\/[\p{L}\p{M}\p{N}._-]{1,60})/giu;
  let customMatch: RegExpExecArray | null;
  while ((customMatch = customRe.exec(text))) {
    const raw = customMatch[2];
    const start = customMatch.index + customMatch[1].length;
    const end = start + raw.length;
    if (overlaps(start, end, occupied) || overlaps(start, end, found)) continue;
    const classified = classifyBareToken(raw);
    if (!classified) continue;
    found.push({ ...classified, start, end });
  }

  return found;
}

function findSourcesInText(text: string): FoundSource[] {
  const spans = collectUrlSpans(text);
  const urls = spans.map((span) => span.youtube).filter((item): item is FoundSource => item !== null);
  const blocked: FoundSource[] = spans.map((span) => ({
    key: "",
    display: span.raw,
    start: span.start,
    end: span.end,
  }));
  const bare = collectBareSources(text, blocked);
  return [...urls, ...bare].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Ambil link YouTube, @handle, dan ID channel UC dari teks bebas. */
export function extractYouTubeSources(text: string): ExtractResult {
  const links: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;

  for (const item of findSourcesInText(String(text ?? ""))) {
    if (seen.has(item.key)) {
      duplicates += 1;
      continue;
    }
    seen.add(item.key);
    links.push(item.display);
  }

  return { links, duplicates };
}

export function sourceKey(link: string): string {
  return classifyBareToken(link)?.key ?? link.trim().toLowerCase();
}

function uniqueLinks(links: string[]): { links: string[]; duplicates: number } {
  const out: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const link of links) {
    const key = sourceKey(link);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    out.push(link);
  }
  return { links: out, duplicates };
}

export function detectCsvDelimiter(text: string): "," | ";" | "\t" {
  const sample = text.replace(/^\uFEFF/, "").split(/\r?\n/).find((line) => line.trim()) ?? "";
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  for (let i = 0; i < sample.length; i += 1) {
    const ch = sample[i];
    if (ch === '"') {
      if (inQuotes && sample[i + 1] === '"') {
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (ch === "," || ch === ";" || ch === "\t")) counts[ch] += 1;
  }
  if (counts[";"] > counts[","] && counts[";"] >= counts["\t"]) return ";";
  if (counts["\t"] > counts[","] && counts["\t"] > counts[";"]) return "\t";
  return ",";
}

/** Parser CSV: koma, titik koma, tab, BOM, dan field bertanda kutip. */
export function parseCsv(text: string, delimiter?: "," | ";" | "\t"): string[][] {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  const delim = delimiter ?? detectCsvDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delim) {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }
    if (ch === "\r") continue;
    field += ch;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function decodeImportText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
}

function extractFromCells(cells: string[]): ExtractResult {
  const collected: string[] = [];
  let duplicates = 0;
  for (const cell of cells) {
    const extracted = extractYouTubeSources(cell);
    collected.push(...extracted.links);
    duplicates += extracted.duplicates;
  }
  const unique = uniqueLinks(collected);
  return { links: unique.links, duplicates: duplicates + unique.duplicates };
}

function cellTexts(cell: { w?: string; v?: unknown; f?: string; l?: { Target?: string } } | undefined): string[] {
  if (!cell) return [];
  const parts: string[] = [];
  if (cell.w) parts.push(String(cell.w));
  else if (cell.v != null && cell.v !== "") parts.push(String(cell.v));
  if (cell.f) parts.push(String(cell.f));
  if (cell.l?.Target) parts.push(String(cell.l.Target));
  return parts;
}

function excelMagicOk(bytes: Uint8Array): boolean {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) return true;
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return true;
  return false;
}

async function readExcelLinks(bytes: Uint8Array): Promise<ExtractResult> {
  if (!excelMagicOk(bytes)) {
    throw new YoutubeImportError("File Excel rusak atau tidak bisa dibaca.");
  }
  const XLSX = await loadXlsx();
  let workbook: import("xlsx").WorkBook;
  try {
    workbook = XLSX.read(bytes, { type: "array", cellDates: false, cellNF: false, cellText: true });
  } catch {
    throw new YoutubeImportError("File Excel rusak atau tidak bisa dibaca.");
  }

  if (!workbook.SheetNames.length) {
    throw new YoutubeImportError("File Excel tidak berisi sheet yang bisa dibaca.");
  }

  const cells: string[] = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    for (const key of Object.keys(sheet)) {
      if (key.startsWith("!")) continue;
      const seenInCell = new Set<string>();
      for (const text of cellTexts(sheet[key])) {
        const found = findSourcesInText(text);
        const seenInText = new Set<string>();
        for (const item of found) {
          if (seenInText.has(item.key) || !seenInCell.has(item.key)) cells.push(item.display);
          seenInText.add(item.key);
        }
        for (const item of found) seenInCell.add(item.key);
      }
    }
    const hyperlinks = sheet["!hyperlinks"];
    if (Array.isArray(hyperlinks)) {
      for (const item of hyperlinks) {
        if (item && typeof item === "object" && "Target" in item && item.Target) {
          cells.push(String(item.Target));
        }
      }
    }
  }

  return extractFromCells(cells);
}

function assertImportable(input: ImportFileInput): string {
  const ext = fileExtension(input.name);
  if (!ALLOWED_EXT.has(ext)) {
    throw new YoutubeImportError("Format file tidak didukung. Unggah file .xlsx, .xls, .csv, atau .txt.");
  }
  if (!input.bytes || input.bytes.byteLength === 0) {
    throw new YoutubeImportError("File kosong. Tidak ada link YouTube yang bisa dibaca.");
  }
  if (input.bytes.byteLength > MAX_IMPORT_BYTES) {
    throw new YoutubeImportError("File terlalu besar. Maksimal 5 MB.");
  }
  return ext;
}

/** Baca semua sheet dan kolom, lalu ekstrak link YouTube unik. */
export async function readYouTubeLinksFromFile(input: ImportFileInput): Promise<ExtractResult> {
  const ext = assertImportable(input);

  let extracted: ExtractResult;
  if (ext === "xlsx" || ext === "xls") {
    extracted = await readExcelLinks(input.bytes);
  } else if (ext === "csv") {
    const rows = parseCsv(decodeImportText(input.bytes));
    extracted = extractFromCells(rows.flat());
  } else {
    extracted = extractYouTubeSources(decodeImportText(input.bytes));
  }

  if (!extracted.links.length) {
    throw new YoutubeImportError("File tidak berisi link YouTube. Isi kotak tempel tidak diubah.");
  }
  return extracted;
}

function pasteLines(text: string): { links: string[]; leftovers: string[] } {
  const links: string[] = [];
  const leftovers: string[] = [];
  const seen = new Set<string>();

  for (const line of String(text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const extracted = extractYouTubeSources(trimmed);
    if (!extracted.links.length) {
      leftovers.push(trimmed);
      continue;
    }
    for (const link of extracted.links) {
      const key = sourceKey(link);
      if (seen.has(key)) continue;
      seen.add(key);
      links.push(link);
    }
  }

  return { links, leftovers };
}

export function applyImportedLinks(input: ApplyImportInput): ApplyImportResult {
  const fileUnique = uniqueLinks(input.importedLinks);
  if (!fileUnique.links.length) {
    throw new YoutubeImportError("File tidak berisi link YouTube. Isi kotak tempel tidak diubah.");
  }

  const existing = pasteLines(input.existingText);
  const merged: string[] = [];
  const seen = new Set<string>();
  let alreadyInBox = 0;

  if (input.mode === "merge") {
    for (const line of existing.leftovers) merged.push(line);
    for (const link of existing.links) {
      const key = sourceKey(link);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(link);
    }
  }

  for (const link of fileUnique.links) {
    const key = sourceKey(link);
    if (seen.has(key)) {
      alreadyInBox += 1;
      continue;
    }
    seen.add(key);
    merged.push(link);
  }

  const total = merged.filter((line) => extractYouTubeSources(line).links.length > 0).length;
  const dupText = input.importedDuplicates > 0 ? ` (${input.importedDuplicates} duplikat dilewati)` : "";
  let summary = `Berhasil membaca ${fileUnique.links.length} link YouTube unik dari file ${input.fileName}${dupText}.`;
  if (input.mode === "merge" && alreadyInBox > 0) {
    summary += ` ${alreadyInBox} sudah ada di kotak tempel.`;
  }

  const warning =
    total > MAX_WATCH_LINKS
      ? `Peringatan: ada ${total} link, melebihi batas ${MAX_WATCH_LINKS}. Tidak ada link yang dipotong.`
      : null;

  return {
    text: merged.join("\n"),
    uniqueFromFile: fileUnique.links.length,
    total,
    summary,
    warning,
  };
}

export function buildCsvTemplate(): string {
  return `\uFEFF${TEMPLATE_HEADER}\r\n${TEMPLATE_EXAMPLE}\r\n`;
}

export async function buildXlsxTemplate(): Promise<Uint8Array> {
  const XLSX = await loadXlsx();
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[TEMPLATE_HEADER], [TEMPLATE_EXAMPLE]]);
  XLSX.utils.book_append_sheet(workbook, sheet, "Link YouTube");
  const written = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  if (written instanceof Uint8Array) return written;
  if (written instanceof ArrayBuffer) return new Uint8Array(written);
  return new Uint8Array(written as ArrayLike<number>);
}
