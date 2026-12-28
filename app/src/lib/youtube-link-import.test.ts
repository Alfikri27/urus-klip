import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import {
  MAX_IMPORT_BYTES,
  MAX_WATCH_LINKS,
  TEMPLATE_EXAMPLE,
  TEMPLATE_HEADER,
  YoutubeImportError,
  applyImportedLinks,
  buildCsvTemplate,
  buildXlsxTemplate,
  detectCsvDelimiter,
  extractYouTubeSources,
  parseCsv,
  readYouTubeLinksFromFile,
} from "./youtube-link-import";

const CHANNEL_ID = `UC${"a".repeat(22)}`;
const VIDEO_A = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const VIDEO_B = "https://youtu.be/oHg5SJYRHA0";
const HANDLE = "@StudioKlip";

type CellValue = string | { text: string; link: string };

function encodeText(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function workbookBytes(sheets: Record<string, CellValue[][]>, bookType: "xlsx" | "biff8"): Uint8Array {
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const sheet = XLSX.utils.aoa_to_sheet(rows.map((row) => row.map((cell) => (typeof cell === "string" ? cell : cell.text))));
    rows.forEach((row, r) => {
      row.forEach((cell, c) => {
        if (typeof cell === "string") return;
        const addr = XLSX.utils.encode_cell({ r, c });
        const target = sheet[addr] ?? { t: "s", v: cell.text };
        target.l = { Target: cell.link };
        sheet[addr] = target;
      });
    });
    XLSX.utils.book_append_sheet(workbook, sheet, name);
  }
  const written = XLSX.write(workbook, { type: "array", bookType });
  return written instanceof Uint8Array ? written : new Uint8Array(written);
}

async function readNamed(name: string, bytes: Uint8Array) {
  return readYouTubeLinksFromFile({ name, bytes });
}

test("ekstrak URL, youtu.be, @handle, dan ID channel UC", () => {
  const result = extractYouTubeSources(
    [`${VIDEO_A}`, VIDEO_B, HANDLE, CHANNEL_ID, "https://www.youtube.com/channel/" + CHANNEL_ID].join("\n"),
  );
  assert.deepEqual(result.links, [VIDEO_A, VIDEO_B, HANDLE, CHANNEL_ID]);
  assert.equal(result.duplicates, 1);
});

test("abaikan email dan domain palsu", () => {
  const result = extractYouTubeSources(
    [
      "pemilik@youtube.com",
      "kontak@studio.example",
      "https://notyoutube.com/@StudioKlip",
      "https://youtube.com.evil.example/@StudioKlip",
      "https://example.com/youtube.com/watch?v=dQw4w9WgXcQ",
      "bukan-link",
    ].join("\n"),
  );
  assert.deepEqual(result.links, []);
  assert.equal(result.duplicates, 0);
});

test("CSV mendukung koma, titik koma, tab, BOM, dan tanda kutip", () => {
  assert.equal(detectCsvDelimiter("a;b;c"), ";");
  assert.equal(detectCsvDelimiter("a\tb\tc"), "\t");
  assert.equal(detectCsvDelimiter("a,b,c"), ",");

  const quoted = parseCsv(`"nama, channel","${VIDEO_A}"\n"dia bilang ""halo""",${VIDEO_B}`);
  assert.equal(quoted[0][0], "nama, channel");
  assert.equal(quoted[0][1], VIDEO_A);
  assert.equal(quoted[1][0], 'dia bilang "halo"');
});

test("baca CSV semua kolom, BOM, dan duplikat", async () => {
  const csv = `\uFEFFnama,link,cadangan\r\nSatu,${VIDEO_A},${HANDLE}\r\nDua;abaikan\r\nTiga,"${VIDEO_A}",${VIDEO_B}\r\n`;
  const semicolon = `nama;link\nSatu;${VIDEO_A}\nDua;${HANDLE}\n`;
  const tabbed = `nama\tlink\nSatu\t${VIDEO_B}\nDua\t${CHANNEL_ID}\n`;

  const fromComma = await readNamed("daftar.csv", encodeText(csv));
  assert.deepEqual(fromComma.links, [VIDEO_A, HANDLE, VIDEO_B]);
  assert.equal(fromComma.duplicates, 1);

  const fromSemi = await readNamed("daftar.csv", encodeText(semicolon));
  assert.deepEqual(fromSemi.links, [VIDEO_A, HANDLE]);

  const fromTab = await readNamed("daftar.csv", encodeText(tabbed));
  assert.deepEqual(fromTab.links, [VIDEO_B, CHANNEL_ID]);
});

test("baca TXT dan lewati baris kosong", async () => {
  const txt = `\n${VIDEO_A}\n\n${HANDLE}\n${VIDEO_A}\n${CHANNEL_ID}\n`;
  const result = await readNamed("daftar.txt", encodeText(txt));
  assert.deepEqual(result.links, [VIDEO_A, HANDLE, CHANNEL_ID]);
  assert.equal(result.duplicates, 1);
});

test("baca semua sheet dan semua kolom dari .xlsx termasuk hyperlink", async () => {
  const bytes = workbookBytes(
    {
      Utama: [
        ["nama", "abaikan", "link"],
        ["Satu", "catatan", VIDEO_A],
        ["Dua", { text: "Buka channel", link: "https://www.youtube.com/@StudioKlip" }, ""],
      ],
      Cadangan: [
        ["", "", "", CHANNEL_ID],
        [VIDEO_B, VIDEO_A],
      ],
    },
    "xlsx",
  );
  const result = await readNamed("channel.xlsx", bytes);
  assert.deepEqual(result.links, [VIDEO_A, "https://www.youtube.com/@StudioKlip", CHANNEL_ID, VIDEO_B]);
  assert.equal(result.duplicates, 1);
});

test("baca file .xls lama BIFF dari semua sheet dan kolom", async () => {
  const bytes = workbookBytes(
    {
      Lama: [
        ["judul", "tautan"],
        ["Video", VIDEO_A],
        ["Channel", { text: "klik", link: `https://www.youtube.com/channel/${CHANNEL_ID}` }],
      ],
      Lain: [[HANDLE, "", VIDEO_B]],
    },
    "biff8",
  );
  const result = await readNamed("lama.xls", bytes);
  assert.deepEqual(result.links, [VIDEO_A, `https://www.youtube.com/channel/${CHANNEL_ID}`, HANDLE, VIDEO_B]);
});

test("gabungkan secara default dan ganti sesuai pilihan", () => {
  const existing = `${VIDEO_A}\n\ncatatan pemilik\n${HANDLE}`;
  const merged = applyImportedLinks({
    existingText: existing,
    importedLinks: [VIDEO_A, VIDEO_B, CHANNEL_ID],
    importedDuplicates: 2,
    fileName: "baru.xlsx",
    mode: "merge",
  });
  assert.equal(merged.text, ["catatan pemilik", VIDEO_A, HANDLE, VIDEO_B, CHANNEL_ID].join("\n"));
  assert.equal(merged.uniqueFromFile, 3);
  assert.match(merged.summary, /Berhasil membaca 3 link YouTube unik dari file baru\.xlsx \(2 duplikat dilewati\)/);
  assert.match(merged.summary, /1 sudah ada di kotak tempel/);
  assert.equal(merged.warning, null);

  const replaced = applyImportedLinks({
    existingText: existing,
    importedLinks: [VIDEO_B, HANDLE],
    importedDuplicates: 0,
    fileName: "baru.csv",
    mode: "replace",
  });
  assert.equal(replaced.text, `${VIDEO_B}\n${HANDLE}`);
  assert.equal(replaced.summary, "Berhasil membaca 2 link YouTube unik dari file baru.csv.");
});

test("file rusak, tidak didukung, terlalu besar, atau tanpa link YouTube ditolak", async () => {
  await assert.rejects(
    () => readNamed("rusak.xlsx", new Uint8Array([1, 2, 3, 4, 5])),
    (err: unknown) => err instanceof YoutubeImportError && /rusak|tidak bisa dibaca/i.test(err.message),
  );
  await assert.rejects(
    () => readNamed("rusak.xls", new Uint8Array([9, 8, 7, 6])),
    (err: unknown) => err instanceof YoutubeImportError && /rusak|tidak bisa dibaca/i.test(err.message),
  );
  await assert.rejects(
    () => readNamed("daftar.pdf", encodeText(VIDEO_A)),
    (err: unknown) => err instanceof YoutubeImportError && /tidak didukung/i.test(err.message),
  );
  await assert.rejects(
    () => readNamed("besar.csv", new Uint8Array(MAX_IMPORT_BYTES + 1)),
    (err: unknown) => err instanceof YoutubeImportError && /terlalu besar/i.test(err.message),
  );
  await assert.rejects(
    () => readNamed("kosong.txt", encodeText("pemilik@youtube.com\nhttps://notyoutube.com/watch\n")),
    (err: unknown) => err instanceof YoutubeImportError && /tidak berisi link YouTube/i.test(err.message),
  );
});

test("peringatan batas 1000 tidak memotong link", () => {
  const links = Array.from({ length: MAX_WATCH_LINKS + 1 }, (_, i) => `https://www.youtube.com/watch?v=${String(i).padStart(11, "0")}`);
  const applied = applyImportedLinks({
    existingText: "",
    importedLinks: links,
    importedDuplicates: 0,
    fileName: "banyak.txt",
    mode: "replace",
  });
  assert.equal(applied.total, MAX_WATCH_LINKS + 1);
  assert.equal(applied.text.split("\n").length, MAX_WATCH_LINKS + 1);
  assert.match(applied.warning ?? "", /melebihi batas 1000/);
  assert.match(applied.warning ?? "", /Tidak ada link yang dipotong/);
});

test("template CSV dan XLSX memakai satu kolom link_youtube", async () => {
  const csv = buildCsvTemplate();
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, new RegExp(`^\\uFEFF${TEMPLATE_HEADER}\\r\\n${TEMPLATE_EXAMPLE}\\r\\n$`));

  const xlsx = await buildXlsxTemplate();
  const workbook = XLSX.read(xlsx, { type: "array" });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  assert.equal(sheet.A1?.v, TEMPLATE_HEADER);
  assert.equal(sheet.A2?.v, TEMPLATE_EXAMPLE);
  assert.equal(sheet.B1, undefined);

  const imported = await readNamed("template-link-youtube.xlsx", xlsx);
  assert.deepEqual(imported.links, [TEMPLATE_EXAMPLE]);
});

test("URL dengan handle Unicode dan custom URL Unicode terbaca", () => {
  const result = extractYouTubeSources(["https://www.youtube.com/@드라마", "@드라마", "https://www.youtube.com/c/채널", "https://www.youtube.com/@bad%E0%A4%A"].join(String.fromCharCode(10)));
  assert.deepEqual(result.links, ["https://www.youtube.com/@드라마", "https://www.youtube.com/c/채널"]);
  assert.equal(result.duplicates, 1);
});

test("hyperlink Excel yang sama dengan teks sel tidak dihitung duplikat", async () => {
  const result = await readNamed("link.xlsx", workbookBytes({
    A: [[{ text: VIDEO_A, link: VIDEO_A }, { text: "Buka video", link: VIDEO_B }], [VIDEO_A]],
  }, "xlsx"));
  assert.deepEqual(result.links, [VIDEO_A, VIDEO_B]);
  assert.equal(result.duplicates, 1);
});
