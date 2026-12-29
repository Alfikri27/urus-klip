/**
 * Urus Klip — pengaturan default klip pemilik, dipakai bersama oleh bot Telegram dan web.
 * Hanya opsi yang benar-benar didukung mesin Urus Klip. Bot merender tombolnya dari OPTION_SPEC.
 */
import fs from "node:fs";
import path from "node:path";

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const choice = (value, label) => ({ value, label });

/** `modes` = mode tempat opsi relevan; `quick` = pilihan cepat angka (boleh diketik juga). */
export const OPTION_SPEC = [
  { key: "mode", label: "Mode", type: "enum", choices: [choice("momen", "Urus Clip (AI pilih momen)"), choice("potong", "Urus Potong (berurutan)")] },
  { key: "jumlahKlip", label: "Jumlah klip", type: "number", min: 1, max: 15, quick: [1, 3, 5, 6, 8, 10], modes: ["momen"] },
  { key: "durasiTarget", label: "Durasi target per klip", type: "number", min: 15, max: 300, unit: "detik", quick: [30, 45, 60, 90, 120, 180], modes: ["momen"] },
  { key: "durasiPart", label: "Durasi per part", type: "number", min: 30, max: 600, unit: "detik", quick: [60, 90, 120, 180, 300], modes: ["potong"] },
  { key: "maksPart", label: "Maksimal part", type: "number", min: 1, max: 60, quick: [3, 5, 10, 20, 60], modes: ["potong"] },
  { key: "lewatiGenap", label: "Lewati part genap", type: "bool", modes: ["potong"] },
  { key: "rasio", label: "Rasio", type: "enum", choices: [choice("9:16", "9:16"), choice("1:1", "1:1"), choice("16:9", "16:9"), choice("4:5", "4:5")] },
  { key: "kualitas", label: "Kualitas", type: "enum", choices: [choice("480p", "480p"), choice("720p", "720p"), choice("1080p", "1080p")] },
  { key: "fokusWajah", label: "Fokus gambar", type: "enum", choices: [choice("auto", "Ikuti pembicara"), choice("center", "Tengah"), choice("blur_bg", "Latar blur")] },
  { key: "subtitle", label: "Subtitle", type: "bool" },
  { key: "gayaSubtitle", label: "Gaya subtitle", type: "enum", choices: [choice("hijau", "Viral hijau"), choice("kasual", "Kasual kuning"), choice("tegas", "Tegas"), choice("minimal", "Minimal")] },
  { key: "ukuranSubtitle", label: "Ukuran subtitle", type: "enum", choices: [choice("sm", "Kecil"), choice("md", "Sedang"), choice("lg", "Besar")] },
  { key: "posisiSubtitle", label: "Posisi subtitle", type: "enum", choices: [choice("top", "Atas"), choice("middle", "Tengah"), choice("bottom", "Bawah")] },
  { key: "formatJudul", label: "Judul di video", type: "enum", choices: [choice("bottom_white_card", "Kotak putih bawah"), choice("top_quote", "Quote atas"), choice("none", "Tanpa judul")] },
  { key: "ukuranJudul", label: "Ukuran judul", type: "enum", choices: [choice("small", "Kecil"), choice("medium", "Sedang"), choice("large", "Besar")] },
  { key: "bingkai", label: "Bingkai warna", type: "bool" },
  { key: "musik", label: "Musik latar", type: "bool" },
  { key: "bahasa", label: "Bahasa video", type: "enum", choices: [choice("auto", "Otomatis"), choice("id", "Indonesia"), choice("en", "Inggris")] },
  { key: "judulAI", label: "Judul & analisis Gemini", type: "bool" },
  { key: "fokusTopik", label: "Fokus topik", type: "text", max: 200, modes: ["momen"] },
];

/** Sama dengan DEFAULT_SETTINGS web untuk bagian yang dipakai bersama. */
export const DEFAULTS = Object.freeze({
  mode: "momen",
  jumlahKlip: 6,
  durasiTarget: 60,
  durasiPart: 180,
  maksPart: 60,
  lewatiGenap: true,
  rasio: "9:16",
  kualitas: "720p",
  fokusWajah: "auto",
  subtitle: true,
  gayaSubtitle: "hijau",
  ukuranSubtitle: "md",
  posisiSubtitle: "bottom",
  formatJudul: "bottom_white_card",
  ukuranJudul: "medium",
  bingkai: true,
  musik: false,
  bahasa: "auto",
  judulAI: true,
  fokusTopik: "",
  // Warna hanya diatur di web; disimpan di sini agar hasil bot sama dengan web.
  warnaLatarJudul: "#FFFFFF",
  warnaTeksJudul: "#111111",
  warnaAksenJudul: "#C81E1E",
  warnaBingkai: "#047857",
});

const COLOR_KEYS = ["warnaLatarJudul", "warnaTeksJudul", "warnaAksenJudul", "warnaBingkai"];
const SPEC_BY_KEY = new Map(OPTION_SPEC.map((o) => [o.key, o]));

function fail(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function checkValue(spec, value) {
  if (spec.type === "bool") {
    if (typeof value !== "boolean") throw fail(`${spec.label} harus aktif atau mati.`);
    return value;
  }
  if (spec.type === "enum") {
    if (!spec.choices.some((c) => c.value === value)) throw fail(`Pilihan ${spec.label} tidak dikenali.`);
    return value;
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
    else if (COLOR_KEYS.includes(key) && HEX_RE.test(String(value))) out[key] = String(value);
  }
  return out;
}

/** Nilai rusak di disk dibuang satu per satu, sisanya dipertahankan. */
function sanitize(raw) {
  let out = { ...DEFAULTS };
  for (const [key, value] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
    try {
      out = applyPatch(out, { [key]: value });
    } catch {
      // pakai default untuk kunci ini
    }
  }
  return out;
}

export function createSettingsStore(filePath) {
  function read() {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, "utf-8"));
      return { settings: sanitize(data.settings), updatedAt: data.updatedAt || null };
    } catch {
      return { settings: { ...DEFAULTS }, updatedAt: null };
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
