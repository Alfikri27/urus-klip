/**
 * Form pengaturan di chat: daftar pilihan datang dari worker (sumber yang sama dengan form web),
 * di sini hanya dirender menjadi ringkasan teks dan tombol bercentang.
 */

const MAX_TRACKS = 30;
const HEX_RE = /^#?[0-9a-fA-F]{6}$/;

const chunk = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const short = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const tick = (active, label) => (active ? `✅ ${label}` : label);
const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

/** Kolom tampil bila syarat `showIf` (dan syarat kolom yang dirujuknya) terpenuhi. */
export function applies(s, spec) {
  const rule = spec.showIf;
  if (!rule) return true;
  const parent = s.form[s.engine].find((f) => f.key === rule.key);
  if (parent && !applies(s, parent)) return false;
  const value = s.settings[rule.key];
  return "not" in rule ? value !== rule.not : value === rule.is;
}

export const engineKeys = (s) => s.form[s.engine].map((f) => f.key);

export const tabsFor = (s) => (s.engine === "clip" ? s.form.tabs : []);

export function pretty(spec, value) {
  if (spec.type === "bool") return value ? "Aktif" : "Mati";
  if (spec.type === "enum" || spec.type === "music") return spec.choices.find((c) => c.value === value)?.label || String(value || "Ikuti default");
  if (spec.type === "color") {
    const found = spec.choices.find((c) => c.value.toUpperCase() === String(value).toUpperCase());
    return found ? found.label : String(value);
  }
  if (spec.type === "text") return value ? short(value, 120) : spec.key === "teksJudul" ? "(otomatis)" : "(kosong)";
  if (spec.minutes) return value % 60 === 0 ? `${value / 60} menit` : `${clock(value)} (menit:detik)`;
  return `${value}${spec.unit === "%" ? "%" : spec.unit ? ` ${spec.unit}` : ""}`;
}

export function summaryText(s) {
  return s.form[s.engine]
    .filter((f) => applies(s, f))
    .map((f) => `• ${f.label}: ${pretty(f, s.settings[f.key])}`)
    .join("\n");
}

function fieldRows(s, spec, btn) {
  const value = s.settings[spec.key];
  const header = (text = spec.label) => [btn(`— ${text} —`, s.sid, "noop")];
  if (spec.type === "bool") {
    return [header(), [btn(tick(value === true, "Aktif"), s.sid, "b", spec.key, 1), btn(tick(value === false, "Mati"), s.sid, "b", spec.key, 0)]];
  }
  if (spec.type === "text") return [header(), [btn(`✏️ ${short(pretty(spec, value), 40)}`, s.sid, "i", spec.key)]];
  if (spec.type === "number") {
    const label = (n) => (spec.minutes ? `${n / 60} mnt` : `${n}${spec.suffix || ""}`);
    const custom = !spec.quick.includes(value);
    // Semua angka sudah jadi tombol: tidak perlu isian sendiri.
    const complete = spec.quick.length === spec.max - spec.min + 1;
    return [
      header(),
      ...chunk(spec.quick.map((n) => btn(tick(n === value, label(n)), s.sid, "n", spec.key, n)), spec.perRow || 4),
      ...(complete ? [] : [[btn(custom ? `✅ Sendiri: ${pretty(spec, value)}` : "✏️ Ketik sendiri", s.sid, "i", spec.key)]]),
    ];
  }
  const same = (c) => (spec.type === "color" ? c.value.toUpperCase() === String(value).toUpperCase() : c.value === value);
  const choices = spec.type === "music" ? spec.choices.slice(0, MAX_TRACKS + 1) : spec.choices;
  const rows = chunk(
    choices.map((c, i) => btn(tick(same(c), short(c.label, 48)), s.sid, "v", spec.key, i)),
    spec.type === "music" ? 1 : spec.perRow || 1,
  );
  if (spec.type === "color") rows.push([btn(spec.choices.some(same) ? "🎨 Kode warna sendiri" : `✅ Sendiri: ${value}`, s.sid, "i", spec.key)]);
  return [header(), ...rows];
}

export function settingsKeyboard(s, btn) {
  const tabs = tabsFor(s);
  const fields = s.form[s.engine].filter((f) => applies(s, f) && (!tabs.length || f.tab === s.tab));
  const other = s.engine === "clip" ? "Urus Potong" : "Urus Clip";
  return {
    inline_keyboard: [
      ...chunk(tabs.map((t) => btn(t.id === s.tab ? `🔸 ${t.label}` : t.label, s.sid, "tb", t.id)), 3),
      ...fields.flatMap((f) => fieldRows(s, f, btn)),
      [btn("▶️ Proses", s.sid, "go")],
      [btn(`◀️ Ganti ke ${other} / kembali`, s.sid, "eng")],
      [btn("✖ Batal", s.sid, "x")],
    ],
  };
}

/** Simpan pilihan di sesi. Warna aksen bawaan ikut berganti bersama format judul, seperti di web. */
export function choose(s, spec, value) {
  if (spec.key === "formatJudul") {
    const accent = s.form.accentByFormat || {};
    const current = String(s.settings.warnaAksenJudul || "").toUpperCase();
    if (accent[value] && current === String(accent[s.settings.formatJudul] || "").toUpperCase()) s.settings.warnaAksenJudul = accent[value];
  }
  s.settings[spec.key] = value;
}

export function promptFor(spec, settings) {
  const now = `Sekarang: ${pretty(spec, settings[spec.key])}`;
  if (spec.type === "color") return `${spec.label}. ${now}\nKetik kode warna, contoh #1D4ED8.`;
  if (spec.type === "text") return `${spec.label}. ${now}\nKetik teksnya (atau - untuk mengosongkan).`;
  if (spec.minutes) return `${spec.label}. ${now}\nKetik menit (contoh 7), menit:detik (contoh 2:30), atau detik (contoh 90 detik). Minimal ${spec.min} detik.`;
  return `${spec.label}. ${now}\nKetik angka ${spec.min}-${spec.max}${spec.unit ? ` (${spec.unit})` : ""}.`;
}

/** { value } bila sah, { error } bila tidak. */
export function parseInput(spec, raw) {
  const text = String(raw).trim();
  if (spec.type === "text") return { value: text === "-" ? "" : text.replace(/\s+/g, " ").slice(0, spec.max) };
  if (spec.type === "color") {
    if (!HEX_RE.test(text)) return { error: "Kode warna harus 6 digit, contoh #1D4ED8." };
    return { value: `#${text.replace("#", "").toUpperCase()}` };
  }
  let n = NaN;
  if (spec.minutes) {
    let m;
    if ((m = text.match(/^(\d{1,3}):([0-5]\d)$/))) n = Number(m[1]) * 60 + Number(m[2]);
    else if ((m = text.match(/^(\d{1,6})\s*(detik|dtk|d|s)$/i))) n = Number(m[1]);
    else if ((m = text.match(/^(\d{1,3})(\s*(menit|mnt|m))?$/i))) n = Number(m[1]) * 60;
  } else {
    const m = text.match(/^(\d{1,6})\s*(detik|dtk|d|s|%)?$/i);
    if (m) n = Number(m[1]);
  }
  if (!Number.isInteger(n) || n < spec.min || n > spec.max) {
    return { error: spec.minutes ? `Durasi tidak sah. Minimal ${spec.min} detik, contoh 7 atau 2:30.` : `Isi angka bulat ${spec.min}-${spec.max}.` };
  }
  return { value: n };
}
