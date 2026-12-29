/**
 * Urus Klip — pengaturan default klip pemilik, dipakai bersama oleh bot Telegram dan web.
 * Daftar pilihan berasal dari app/src/shared/clip-options.json (sumber yang sama dengan form web).
 */
import fs from "node:fs";
import path from "node:path";
import SPEC from "../app/src/shared/clip-options.json" with { type: "json" };

export { SPEC };

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const MUSIC_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** Kunci versi bot lama (mesin potong di dalam Urus Klip). Tidak ditampilkan lagi, tetapi tetap diterima. */
const LEGACY = [
  { key: "mode", label: "Mode", type: "enum", choices: [{ value: "momen", label: "Urus Clip (AI pilih momen)" }, { value: "potong", label: "Potong berurutan" }], default: "momen" },
  { key: "durasiPart", label: "Durasi per part", type: "number", min: 30, max: 600, unit: "detik", quick: [60, 90, 120, 180, 300], modes: ["potong"], default: 180 },
  { key: "maksPart", label: "Maksimal part", type: "number", min: 1, max: 60, quick: [3, 5, 10, 20, 60], modes: ["potong"], default: 60 },
  { key: "lewatiGenap", label: "Lewati part genap", type: "bool", modes: ["potong"], default: true },
];

const ALL = [...SPEC.clip, ...SPEC.potong, ...LEGACY];
const SPEC_BY_KEY = new Map(ALL.map((o) => [o.key, o]));

export const DEFAULTS = Object.freeze(Object.fromEntries(ALL.map((o) => [o.key, o.default])));

/** Bentuk lama (enum/number/bool/text saja) supaya host bot versi sebelumnya tetap bisa merender menu. */
export const OPTION_SPEC = [...LEGACY, ...SPEC.clip.filter((o) => ["enum", "number", "bool", "text"].includes(o.type))];

/** Daftar form untuk bot, panel, dan MCP. `music` = perpustakaan lagu worker. */
export function buildForm(music = []) {
  const tracks = (music || []).map((m) => ({ value: m.id, label: m.name }));
  const fill = (o) => (o.type === "music" ? { ...o, choices: [{ value: "", label: "Ikuti default" }, ...tracks] } : o);
  return { tabs: SPEC.tabs, accentByFormat: SPEC.accentByFormat, clip: SPEC.clip.map(fill), potong: SPEC.potong };
}

function fail(message) {
  return Object.assign(new Error(message), { status: 400 });
}

export function checkValue(spec, value) {
  if (spec.type === "bool") {
    if (typeof value !== "boolean") throw fail(`${spec.label} harus aktif atau mati.`);
    return value;
  }
  if (spec.type === "enum") {
    if (!spec.choices.some((c) => c.value === value)) throw fail(`Pilihan ${spec.label} tidak dikenali.`);
    return value;
  }
  if (spec.type === "color") {
    const hex = String(value).trim();
    if (!HEX_RE.test(hex)) throw fail(`${spec.label} harus kode warna seperti #C81E1E.`);
    return hex.toUpperCase();
  }
  if (spec.type === "music") {
    if (value === null || value === "") return "";
    if (!MUSIC_ID_RE.test(String(value))) throw fail("Pilihan lagu tidak dikenali.");
    return String(value);
  }
  if (spec.type === "number") {
    const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    if (!Number.isInteger(n) || n < spec.min || n > spec.max) {
      throw fail(`${spec.label} harus angka bulat ${spec.min}-${spec.max}${spec.unit ? ` ${spec.unit}` : ""}.`);
    }
    return n;
  }
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, spec.max);
}

/** Terapkan `patch` di atas `base`. Kunci tak dikenal diabaikan; nilai salah dilempar dengan pesan ramah. */
export function applyPatch(base, patch) {
  const out = { ...DEFAULTS, ...base };
  for (const [key, value] of Object.entries(patch && typeof patch === "object" ? patch : {})) {
    const spec = SPEC_BY_KEY.get(key);
    if (spec) out[key] = checkValue(spec, value);
  }
  return out;
}

/** Nilai rusak di disk dibuang satu per satu, sisanya dipertahankan. */
function sanitize(raw, base) {
  let out = { ...DEFAULTS, ...base };
  for (const [key, value] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
    try {
      out = applyPatch(out, { [key]: value });
    } catch {
      // pakai default untuk kunci ini
    }
  }
  return out;
}

/** `baseDefaults()` = default yang berasal dari luar (musik tersimpan); kalah oleh nilai yang sudah disimpan. */
export function createSettingsStore(filePath, { baseDefaults = () => ({}) } = {}) {
  function base() {
    let out = { ...DEFAULTS };
    try {
      for (const [key, value] of Object.entries(baseDefaults() || {})) {
        try {
          out = applyPatch(out, { [key]: value });
        } catch {
          // abaikan nilai luar yang tidak valid
        }
      }
    } catch {
      // sumber default luar tidak terbaca
    }
    return out;
  }

  function read() {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, "utf-8"));
      return { settings: sanitize(data.settings, base()), updatedAt: data.updatedAt || null };
    } catch {
      return { settings: base(), updatedAt: null };
    }
  }

  function save(patch) {
    const settings = applyPatch(read().settings, patch);
    const updatedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ settings, updatedAt }, null, 2), "utf-8");
    fs.renameSync(tmp, filePath);
    return { settings, updatedAt };
  }

  return { read, save };
}
