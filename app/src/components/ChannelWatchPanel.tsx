"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, ListVideo, Pencil, Play, Plus, Power, RefreshCw, Search, Trash2, Upload } from "lucide-react";
import type { ConfirmDialogConfig, ManyPageChannel } from "@/lib/types";
import {
  IMPORT_FILE_ACCEPT,
  YoutubeImportError,
  applyImportedLinks,
  buildCsvTemplate,
  buildXlsxTemplate,
  readYouTubeLinksFromFile,
  type ImportMode,
} from "@/lib/youtube-link-import";
import {
  ALL_GROUPS,
  EMPTY_CHANNEL_FILTER,
  PLATFORM_FILTERS,
  channelOptions,
  listChannelGroups,
  type ChannelFilter,
} from "@/lib/channel-groups";
import { GeminiUsageStrip } from "./GeminiUsageStrip";

interface Health {
  channelId: string;
  channelName: string;
  status: string;
  label: string;
  reason: string | null;
  checkedAt: string | null;
}

interface SourceLink {
  id: string;
  source: string;
  sourceUrl: string;
}

type CutMode = "ai" | "sequential";

const DEFAULT_FOOTER = "Tonton versi lengkapnya di https://urusstreaming.online";

interface WatchList {
  id: string;
  name: string;
  topic: string;
  channelId: string;
  channelName: string;
  platform: string;
  lookbackDays: number;
  intervalMin: number;
  checkTime: string;
  clipsPerVideo: number;
  focusTopics: string;
  targetDuration?: number;
  cutMode?: CutMode;
  segmentSeconds?: number;
  skipEvenParts?: boolean;
  captionFooter?: string;
  enabled: boolean;
  lastCheckedAt: string | null;
  sourceCount: number;
  queueCount: number;
  sources: SourceLink[];
  health: Health;
}

interface WatchStatus {
  ok: boolean;
  error?: string;
  dryRun: boolean;
  lastTickAt: string | null;
  lists: WatchList[];
  health: Health[];
  history: {
    at: string;
    source: string;
    video: string;
    videoUrl: string;
    streamingLink?: string | null;
    clip: string | null;
    channel: string;
    postTime: string | null;
    status: string;
    error: string | null;
  }[];
  errors: { at: string; listName: string; message: string }[];
}

const STATUS_LABEL: Record<string, string> = {
  pending: "Antre",
  held: "Ditahan",
  scheduled: "Terjadwal",
  done: "Selesai",
  failed: "Gagal",
  needs_check: "Perlu dicek di ManyPage",
  cancelled: "Dibatalkan",
  dry_run: "Uji coba (tidak dikirim)",
};

const HEALTH_TONE: Record<string, string> = {
  sehat: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
  terputus: "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300",
  perlu_dicek: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300",
  tidak_diketahui: "border-[#EADAC9] bg-[#FBF8F4] text-[#6D4C41] dark:border-[#533B32] dark:bg-[#180F0C] dark:text-[#D7B48C]",
};

const field =
  "w-full min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 text-sm outline-none focus:border-[#A66E43] dark:border-[#533B32] dark:bg-[#180F0C]";
const btn =
  "inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-[#EADAC9] px-3 py-1.5 text-xs font-semibold hover:bg-[#F5ECE3] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:hover:bg-[#3E2723]";
const btnPrimary =
  "inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl bg-[#6D4C41] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3E2723] disabled:cursor-not-allowed disabled:opacity-50";
const muted = "text-xs text-[#6D4C41] dark:text-[#D7B48C]";
const card = "min-w-0 rounded-2xl border border-[#EADAC9] p-3 sm:p-4 dark:border-[#533B32]";
const heading = "text-sm font-bold";
const subheading = "text-[11px] font-bold uppercase tracking-wide text-[#8D5A34] dark:text-[#C69763]";
const fieldLabel = "flex min-w-0 flex-col justify-end gap-1 text-xs font-semibold";
const badge = "shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold";
const toneOn = HEALTH_TONE.sehat;
const toneOff = HEALTH_TONE.tidak_diketahui;
const channelOption = (c: ManyPageChannel) => (
  <option key={c.id} value={c.id} disabled={!c.isConnected}>
    {c.name} · {c.platformType}
    {c.isConnected ? "" : " (terputus)"}
  </option>
);

const emptyForm = {
  id: "",
  name: "",
  topic: "",
  channelId: "",
  lookbackDays: 2,
  intervalMin: 60,
  checkTime: "08:00",
  clipsPerVideo: 2,
  focusTopics: "",
  targetDuration: 60,
  cutMode: "ai" as CutMode,
  skipEvenParts: false,
  captionFooter: DEFAULT_FOOTER,
};

const cutSummary = (mode: CutMode | undefined, skipEven: boolean | undefined, clips: number, duration: number | undefined) =>
  mode === "sequential"
    ? `Berurutan 3 menit · ${skipEven ? "hanya part ganjil" : "semua part"}`
    : `AI · ${clips} klip × ${duration || 60} dtk`;

const wib = (iso: string) =>
  new Date(iso).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "short", timeStyle: "short" }) + " WIB";
const slot = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)} WIB`;

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api/owner/${url}`, {
    method,
    credentials: "include",
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    window.location.reload();
  }
  if (!res.ok || !data || data.ok === false) {
    throw new HttpError(data?.error || `Permintaan gagal (HTTP ${res.status}).`, res.status);
  }
  return data as T;
}

export function ChannelWatchPanel({ requestConfirm }: { requestConfirm: (c: ConfirmDialogConfig) => void }) {
  const [status, setStatus] = useState<WatchStatus | null>(null);
  const [channels, setChannels] = useState<ManyPageChannel[]>([]);
  const [form, setForm] = useState<typeof emptyForm | null>(null);
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>(EMPTY_CHANNEL_FILTER);
  const [openId, setOpenId] = useState<string | null>(null);
  const [bulk, setBulk] = useState("");
  const [importMode, setImportMode] = useState<ImportMode>("merge");
  const [importNote, setImportNote] = useState<{ tone: "ok" | "err" | "warn"; text: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bulkRef = useRef(bulk);
  const openIdRef = useRef(openId);
  bulkRef.current = bulk;
  openIdRef.current = openId;
  const [query, setQuery] = useState("");
  const [editLink, setEditLink] = useState<{ listId: string; source: SourceLink } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const fail = useCallback((e: unknown) => {
    if (e instanceof HttpError && e.status === 401) {
      window.location.reload();
      return;
    }
    setMsg({ tone: "err", text: e instanceof Error ? e.message : "Permintaan gagal." });
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await call<WatchStatus>("automation/watch/status"));
      setChannels((await call<{ channels: ManyPageChannel[] }>("automation/watch/channels")).channels);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const confirmAction = (
    title: string,
    message: string,
    confirmLabel: string,
    action: () => Promise<unknown>,
    done: string,
    tone?: "danger",
  ) =>
    requestConfirm({
      title,
      message,
      confirmLabel,
      tone,
      onConfirm: async () => {
        setMsg(null);
        try {
          const extra = await action();
          setMsg({ tone: "ok", text: typeof extra === "string" ? extra : done });
          await load();
        } catch (e) {
          await load();
          fail(e);
        }
      },
    });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const channel = channels.find((c) => c.id === form.channelId);
    confirmAction(
      form.id ? "Simpan perubahan daftar?" : "Buat daftar baru?",
      `${form.name}${form.topic ? ` · ${form.topic}` : ""}\nTujuan: ${channel?.name || "-"}\nJendela: ${form.lookbackDays} hari · interval ${form.intervalMin} menit · cek ${form.checkTime} WIB\n${cutSummary(form.cutMode, form.skipEvenParts, form.clipsPerVideo, form.targetDuration)}\nPenutup caption: ${form.captionFooter.trim() || DEFAULT_FOOTER}\n\n${
        form.id ? "Perubahan tidak langsung menjadwalkan posting." : "Daftar baru tersimpan NONAKTIF. Aktifkan secara sadar setelah menambah channel."
      }`,
      "Ya, Simpan",
      async () => {
        await call("automation/watch/lists", "POST", { ...form, id: form.id || undefined, confirmed: true });
        setForm(null);
      },
      "Daftar disimpan.",
    );
  };

  const toggle = (list: WatchList) =>
    list.enabled
      ? confirmAction(
          "Nonaktifkan daftar ini?",
          `"${list.name}" berhenti memantau channel. Antrean yang belum selesai dibatalkan. Posting yang sudah terjadwal di ManyPage TETAP terbit.`,
          "Ya, Nonaktifkan",
          () => call(`automation/watch/lists/${list.id}/enabled`, "POST", { enabled: false, confirmed: true }),
          "Daftar dinonaktifkan.",
        )
      : confirmAction(
          "Aktifkan Auto-Clipper sungguhan?",
          `Setelah aktif, video ${list.lookbackDays} hari terakhir dari ${list.sourceCount} channel akan dicek pada jam ${list.checkTime} WIB atau lewat Cek Sekarang, lalu dijadwalkan ke ${list.channelName} dengan jeda ${list.intervalMin} menit.\n\nMengaktifkan tidak langsung menjadwalkan. Akun tujuan dicek dulu sebelum setiap jadwal.`,
          "Ya, Aktifkan",
          () => call(`automation/watch/lists/${list.id}/enabled`, "POST", { enabled: true, confirmed: true }),
          "Daftar diaktifkan.",
          "danger",
        );

  const removeList = (list: WatchList) =>
    confirmAction(
      "Hapus daftar ini?",
      `"${list.name}" dan antreannya dihapus. Riwayat tetap ada. Posting yang sudah terjadwal di ManyPage tetap terbit.`,
      "Ya, Hapus",
      () => call(`automation/watch/lists/${list.id}`, "DELETE", { confirmed: true }),
      "Daftar dihapus.",
      "danger",
    );

  const addBulk = (list: WatchList) => {
    if (!bulk.trim()) {
      setMsg({ tone: "err", text: "Tempel minimal satu link channel." });
      return;
    }
    confirmAction(
      "Tambah link secara massal?",
      `Link akan ditambahkan ke "${list.name}". Duplikat dilewati. Baris tidak valid dilaporkan beserta nomor baris.`,
      "Ya, Tambah",
      async () => {
        const result = await call<{ added: number; duplicates: number; invalid: { line: number; raw: string; error: string }[] }>(
          `automation/watch/lists/${list.id}/sources`,
          "POST",
          { text: bulk, confirmed: true },
        );
        setBulk("");
        setImportNote(null);
        const invalidText = result.invalid.length
          ? ` Tidak valid: ${result.invalid.map((r) => `baris ${r.line} (${r.raw})`).join(", ")}.`
          : "";
        return `Ditambah ${result.added}, duplikat dilewati ${result.duplicates}.${invalidText}`;
      },
      "Hasil tempel massal sudah diproses.",
    );
  };

  const saveEdit = () => {
    if (!editLink) return;
    confirmAction(
      "Simpan perubahan link?",
      `Link diubah menjadi:\n${editLink.source.source}`,
      "Ya, Simpan",
      async () => {
        await call(`automation/watch/lists/${editLink.listId}/sources/${editLink.source.id}`, "POST", {
          source: editLink.source.source,
          confirmed: true,
        });
        setEditLink(null);
      },
      "Link diperbarui.",
    );
  };

  const removeLink = (list: WatchList, source: SourceLink) =>
    confirmAction(
      "Hapus link ini?",
      `${source.source}\nakan dihapus dari "${list.name}".`,
      "Ya, Hapus",
      () => call(`automation/watch/lists/${list.id}/sources/${source.id}`, "DELETE", { confirmed: true }),
      "Link dihapus.",
      "danger",
    );

  const resetFileInput = () => {
    if (fileRef.current) fileRef.current.value = "";
  };

  const downloadBlob = (filename: string, blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadCsvTemplate = () => {
    downloadBlob("template-link-youtube.csv", new Blob([buildCsvTemplate()], { type: "text/csv;charset=utf-8" }));
  };

  const downloadXlsxTemplate = async () => {
    try {
      const bytes = await buildXlsxTemplate();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      downloadBlob(
        "template-link-youtube.xlsx",
        new Blob([copy], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      );
    } catch {
      setImportNote({ tone: "err", text: "Template Excel gagal dibuat. Coba unduh template CSV." });
    }
  };

  const onImportFile = async (file: File | undefined) => {
    if (!file) {
      resetFileInput();
      return;
    }
    setImporting(true);
    const targetList = openId;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const extracted = await readYouTubeLinksFromFile({ name: file.name, bytes });
      if (openIdRef.current !== targetList) return;
      const applied = applyImportedLinks({
        existingText: bulkRef.current,
        importedLinks: extracted.links,
        importedDuplicates: extracted.duplicates,
        fileName: file.name,
        mode: importMode,
      });
      setBulk(applied.text);
      setImportNote({
        tone: applied.warning ? "warn" : "ok",
        text: applied.warning ? `${applied.summary} ${applied.warning}` : applied.summary,
      });
    } catch (e) {
      if (openIdRef.current !== targetList) return;
      const text =
        e instanceof YoutubeImportError || e instanceof Error
          ? e.message
          : "File gagal dibaca. Isi kotak tempel tidak diubah.";
      setImportNote({ tone: "err", text });
    } finally {
      setImporting(false);
      resetFileInput();
    }
  };

  const openList = status?.lists.find((l) => l.id === openId) || null;
  const filteredSources = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = openList?.sources || [];
    if (!q) return rows;
    return rows.filter((s) => s.source.toLowerCase().includes(q) || s.sourceUrl.toLowerCase().includes(q));
  }, [openList, query]);

  const activeCount = status?.lists.filter((l) => l.enabled).length || 0;
  const set = (patch: Partial<typeof emptyForm>) => setForm((f) => (f ? { ...f, ...patch } : f));

  const openForm = (values: typeof emptyForm) => {
    setChannelFilter(EMPTY_CHANNEL_FILTER);
    setForm(values);
  };
  const setFilter = (patch: Partial<ChannelFilter>) => setChannelFilter((f) => ({ ...f, ...patch }));
  const groups = useMemo(() => listChannelGroups(channels), [channels]);
  // Grup yang hilang setelah muat ulang dianggap "Semua folder".
  const activeGroup = groups.some((g) => g.name === channelFilter.group) ? channelFilter.group : ALL_GROUPS;
  const options = channelOptions(channels, { ...channelFilter, group: activeGroup }, form?.channelId || "");

  return (
    <section
      data-testid="channel-watch-panel"
      className="mt-5 min-w-0 overflow-x-hidden rounded-2xl border border-[#EADAC9] bg-white p-4 shadow-sm sm:p-5 dark:border-[#3E2723] dark:bg-[#241713]"
    >
      <div className="mb-3">
        <GeminiUsageStrip testId="channel-watch-gemini-usage" requestConfirm={requestConfirm} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EADAC9] pb-4 dark:border-[#3E2723]">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F5ECE3] dark:bg-[#3E2723]">
            <ListVideo className="h-5 w-5 text-[#A66E43] dark:text-[#D7B48C]" />
          </span>
          <div className="min-w-0">
            <h3 className="break-words text-base font-bold leading-snug">Auto-Clipper Daftar YouTube</h3>
            <p className={muted}>Pantau channel, klip, lalu jadwalkan.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="channel-watch-state"
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${activeCount ? toneOn : HEALTH_TONE.perlu_dicek}`}
          >
            {activeCount ? `Aktif · ${activeCount} daftar` : "Nonaktif"}
          </span>
          <button type="button" onClick={load} disabled={busy} className={btn}>
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} /> Muat ulang
          </button>
        </div>
      </div>

      {!status && !msg && <p className={`mt-3 ${muted}`}>Memuat daftar channel...</p>}

      {msg && (
        <p role="status" className={`mt-3 break-words text-xs ${msg.tone === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}`}>
          {msg.text}
        </p>
      )}

      {status && (
        <div className="mt-4 min-w-0 space-y-5">
          {status.error && <p className="break-words text-xs text-red-700 dark:text-red-300">{status.error}</p>}
          {status.dryRun && <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">Mode uji coba: tidak ada yang dikirim ke ManyPage.</p>}

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className={heading}>Kesehatan akun tujuan</p>
              <button
                type="button"
                className={btn}
                onClick={() =>
                  confirmAction(
                    "Cek ulang kesehatan akun?",
                    "Status koneksi, pembatasan, dan posting posted-error 3 hari terakhir akan dibaca dari ManyPage. Tidak ada jadwal baru dari tombol ini.",
                    "Ya, Cek",
                    () => call("automation/watch/health", "POST", { confirmed: true }),
                    "Kesehatan akun diperbarui.",
                  )
                }
              >
                <RefreshCw className="h-3.5 w-3.5" /> Cek ulang
              </button>
            </div>
            {!status.health.length && <p className={`mt-1 ${muted}`}>Belum ada akun tujuan.</p>}
            <ul className="mt-2 grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              {status.health.map((h) => (
                <li key={h.channelId} className={card}>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 break-words text-sm font-semibold">{h.channelName}</p>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${HEALTH_TONE[h.status] || HEALTH_TONE.tidak_diketahui}`}>
                      {h.label}
                    </span>
                  </div>
                  {h.reason && <p className="mt-1 break-words text-xs text-amber-800 dark:text-amber-300">{h.reason}</p>}
                  {h.checkedAt && <p className={muted}>Dicek {wib(h.checkedAt)}</p>}
                </li>
              ))}
            </ul>
          </div>

          <div>
            <p className={heading}>Daftar pantauan</p>
            {!status.lists.length && <p className={`mt-1 ${muted}`}>Belum ada daftar.</p>}
            <ul className="mt-2 space-y-3">
              {status.lists.map((list) => (
                <li key={list.id} className={card}>
                  <button type="button" onClick={() => { setOpenId(list.id); setQuery(""); setBulk(""); setImportNote(null); }} className="block w-full min-w-0 space-y-1 text-left">
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0 break-words text-sm font-semibold">{list.name}</span>
                      <span className={`${badge} ${list.enabled ? toneOn : toneOff}`}>{list.enabled ? "Aktif" : "Nonaktif"}</span>
                    </span>
                    <span className={`block break-words ${muted}`}>
                      {list.topic ? `${list.topic} · ` : ""}
                      ke {list.channelName} ({list.platform}) · {list.sourceCount} channel · antre {list.queueCount}
                    </span>
                    <span className={`block break-words ${muted}`}>
                      {list.lookbackDays} hari · {list.intervalMin} menit · cek {list.checkTime} WIB
                      {list.focusTopics ? ` · fokus: ${list.focusTopics}` : ""}
                    </span>
                    <span data-testid="channel-watch-cut-summary" className={`block break-words ${muted}`}>
                      {cutSummary(list.cutMode, list.skipEvenParts, list.clipsPerVideo, list.targetDuration)}
                    </span>
                    <span className={`block break-all ${muted}`}>Penutup: {list.captionFooter || DEFAULT_FOOTER}</span>
                    <span className={`block break-words ${muted}`}>
                      Akun: {list.health.label}
                      {list.lastCheckedAt ? ` · terakhir dicek ${wib(list.lastCheckedAt)}` : " · belum dicek"}
                    </span>
                    {list.health.status !== "sehat" && list.health.reason && (
                      <span className="block break-words text-xs text-amber-800 dark:text-amber-300">{list.health.reason}</span>
                    )}
                  </button>
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-[#EADAC9] pt-3 dark:border-[#533B32]">
                    <button type="button" onClick={() => toggle(list)} className={btn}>
                      <Power className="h-3.5 w-3.5" /> {list.enabled ? "Nonaktifkan" : "Aktifkan"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openForm({
                          id: list.id,
                          name: list.name,
                          topic: list.topic,
                          channelId: list.channelId,
                          lookbackDays: list.lookbackDays,
                          intervalMin: list.intervalMin,
                          checkTime: list.checkTime,
                          clipsPerVideo: list.clipsPerVideo,
                          focusTopics: list.focusTopics,
                          targetDuration: list.targetDuration || 60,
                          cutMode: list.cutMode || "ai",
                          skipEvenParts: list.skipEvenParts === true,
                          captionFooter: list.captionFooter || DEFAULT_FOOTER,
                        })
                      }
                      className={btn}
                    >
                      <Pencil className="h-3.5 w-3.5" /> Ubah
                    </button>
                    <button type="button" onClick={() => removeList(list)} className={btn}>
                      <Trash2 className="h-3.5 w-3.5" /> Hapus
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {!form && (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => openForm({ ...emptyForm })} className={btnPrimary}>
                <Plus className="h-4 w-4" /> Tambah daftar
              </button>
              <button
                type="button"
                disabled={!activeCount}
                onClick={() =>
                  confirmAction(
                    "Cek sekarang?",
                    "Semua channel di semua daftar aktif akan dipantau. Video dalam jendela hari masing-masing daftar bisa masuk antrean dan dijadwalkan sungguhan ke ManyPage setelah akun tujuan dinyatakan sehat.",
                    "Ya, Cek Sekarang",
                    () => call("automation/watch/run", "POST", { confirmed: true }),
                    "Pemeriksaan berjalan di worker. Muat ulang untuk melihat hasilnya.",
                  )
                }
                className={btn}
              >
                <Play className="h-3.5 w-3.5" /> Cek Sekarang
              </button>
            </div>
          )}

          {form && (
            <form onSubmit={submit} className={`${card} space-y-5`}>
              <p className="text-base font-bold">{form.id ? "Ubah daftar" : "Daftar baru"}</p>

              <fieldset className="min-w-0 space-y-3">
                <legend className={`${subheading} mb-2`}>Identitas &amp; Tujuan</legend>
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className={fieldLabel}>
                    Nama daftar
                    <input required maxLength={60} aria-label="Nama daftar" placeholder="mis. SSC3" value={form.name} onChange={(e) => set({ name: e.target.value })} className={field} />
                  </label>
                  <label className={fieldLabel}>
                    Topik (opsional)
                    <input maxLength={80} aria-label="Topik" value={form.topic} onChange={(e) => set({ topic: e.target.value })} className={field} />
                  </label>
                </div>

                <div className="min-w-0 space-y-3 rounded-xl bg-[#F5ECE3]/60 p-3 dark:bg-[#3E2723]/40">
                  <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className={fieldLabel}>
                      Folder / grup
                      <select aria-label="Folder / grup" value={activeGroup} onChange={(e) => setFilter({ group: e.target.value })} className={field}>
                        <option value={ALL_GROUPS}>Semua folder ({channels.length})</option>
                        {groups.map((g) => (
                          <option key={g.name} value={g.name}>
                            {g.name} ({g.count})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className={fieldLabel}>
                      Cari nama akun
                      <input
                        type="search"
                        aria-label="Cari akun tujuan"
                        placeholder="Ketik nama akun..."
                        value={channelFilter.query}
                        onChange={(e) => setFilter({ query: e.target.value })}
                        onKeyDown={(e) => {
                          // Enter di kotak cari tidak boleh ikut menyimpan form.
                          if (e.key === "Enter") e.preventDefault();
                        }}
                        className={field}
                      />
                    </label>
                  </div>
                  <div role="group" aria-label="Filter platform" className="flex flex-wrap gap-1.5">
                    {PLATFORM_FILTERS.map((p) => (
                      <button
                        key={p.key}
                        type="button"
                        aria-pressed={channelFilter.platform === p.key}
                        onClick={() => setFilter({ platform: p.key })}
                        className={`min-h-[32px] rounded-full border px-3 text-xs font-semibold ${
                          channelFilter.platform === p.key
                            ? "border-[#6D4C41] bg-[#6D4C41] text-white"
                            : "border-[#EADAC9] bg-white hover:bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#180F0C] dark:hover:bg-[#3E2723]"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className={fieldLabel}>
                  Akun tujuan
                  <select required aria-label="Akun ManyPage tujuan" value={form.channelId} onChange={(e) => set({ channelId: e.target.value })} className={field}>
                    <option value="">Pilih akun tujuan...</option>
                    {options.pinned && <optgroup label="Terpilih (di luar filter)">{channelOption(options.pinned)}</optgroup>}
                    {form.channelId && !options.selected && <option value={form.channelId}>Akun tersimpan (tidak ada di daftar ManyPage)</option>}
                    {options.groups.map((g) => (
                      <optgroup key={g.name} label={g.name}>
                        {g.channels.map(channelOption)}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <p data-testid="channel-watch-match-count" aria-live="polite" className={`break-words ${muted}`}>
                  {options.matches.length} dari {channels.length} akun cocok
                  {options.selected
                    ? ` · terpilih: ${options.selected.name} (${options.selected.platformType}${options.selected.isConnected ? "" : ", terputus"})`
                    : ""}
                </p>
              </fieldset>

              <fieldset className="min-w-0 border-t border-[#EADAC9] pt-4 dark:border-[#533B32]">
                <legend className="sr-only">Jadwal &amp; Pengaturan Klip</legend>
                <p aria-hidden="true" className={`${subheading} mb-3`}>
                  Jadwal &amp; Pengaturan Klip
                </p>
                <div className="grid min-w-0 grid-cols-2 gap-3">
                  <label className={`${fieldLabel} col-span-2`}>
                    Mode potong
                    <select
                      aria-label="Mode pemotongan"
                      value={form.cutMode}
                      onChange={(e) => {
                        const cutMode = e.target.value as CutMode;
                        set({ cutMode, skipEvenParts: cutMode === "sequential" });
                      }}
                      className={field}
                    >
                      <option value="ai">AI (pilih momen terbaik)</option>
                      <option value="sequential">Potong berurutan per 3 menit (180 detik)</option>
                    </select>
                  </label>
                  <label className={fieldLabel}>
                    Jendela hari (1-14)
                    <input type="number" min={1} max={14} value={form.lookbackDays} onChange={(e) => set({ lookbackDays: Number(e.target.value) })} className={field} />
                  </label>
                  <label className={fieldLabel}>
                    Interval menit (15-1440)
                    <input type="number" min={15} max={1440} value={form.intervalMin} onChange={(e) => set({ intervalMin: Number(e.target.value) })} className={field} />
                  </label>
                  <label className={`${fieldLabel} col-span-2`}>
                    Jam cek (WIB)
                    <input type="time" required value={form.checkTime} onChange={(e) => set({ checkTime: e.target.value })} className={field} />
                  </label>
                  {form.cutMode === "ai" && (
                    <>
                      <label className={fieldLabel}>
                        Klip per video
                        <select value={form.clipsPerVideo} onChange={(e) => set({ clipsPerVideo: Number(e.target.value) })} className={field}>
                          {[1, 2, 3, 4, 5].map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={fieldLabel}>
                        Durasi klip (detik)
                        <input type="number" min={10} max={300} value={form.targetDuration} onChange={(e) => set({ targetDuration: Number(e.target.value) })} className={field} />
                      </label>
                    </>
                  )}
                  <label className="col-span-2 flex min-w-0 items-start gap-2 rounded-xl bg-[#F5ECE3]/60 p-3 text-xs font-semibold dark:bg-[#3E2723]/40">
                    <input
                      type="checkbox"
                      checked={form.cutMode === "sequential" && form.skipEvenParts}
                      disabled={form.cutMode !== "sequential"}
                      onChange={(e) => set({ skipEvenParts: e.target.checked })}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#6D4C41]"
                    />
                    <span className="min-w-0 break-words">
                      Hilangkan part genap (hanya jadwalkan part ganjil: Part 1, 3, 5, ...)
                      <span className={`mt-1 block font-normal ${muted}`}>
                        {form.cutMode === "sequential"
                          ? "Video dipotong per 3 menit, maksimal 60 part, diproses bertahap. Nomor part tetap sesuai urutan asli."
                          : "Hanya berlaku untuk mode potong berurutan per 3 menit."}
                      </span>
                    </span>
                  </label>
                  <label className={`${fieldLabel} col-span-2`}>
                    Fokus topik (opsional)
                    <input maxLength={200} aria-label="Fokus topik" disabled={form.cutMode === "sequential"} value={form.focusTopics} onChange={(e) => set({ focusTopics: e.target.value })} className={`${field} disabled:opacity-50`} />
                  </label>
                  <label className={`${fieldLabel} col-span-2`}>
                    Tautan / teks penutup caption
                    <textarea maxLength={200} rows={2} aria-label="Tautan / teks penutup caption" value={form.captionFooter} onChange={(e) => set({ captionFooter: e.target.value })} className={`${field} resize-y`} />
                    <span className={`font-normal ${muted}`}>Ditambahkan setelah link versi lengkap dan judul.</span>
                  </label>
                </div>
              </fieldset>

              <div className="flex flex-wrap gap-2">
                <button type="submit" className={btnPrimary}>
                  Simpan
                </button>
                <button type="button" onClick={() => setForm(null)} className={btn}>
                  Batal
                </button>
              </div>
            </form>
          )}

          {openList && (
            <div className={`${card} space-y-3`}>
              <p className={`break-words ${heading}`}>Channel sumber · {openList.name}</p>
              <textarea
                aria-label="Tempel massal link channel"
                placeholder="Satu link per baris, atau dipisah koma / spasi"
                value={bulk}
                onChange={(e) => setBulk(e.target.value)}
                rows={5}
                className={`${field} min-h-[7rem] resize-y`}
              />
              <div className="min-w-0 space-y-2 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] p-3 dark:border-[#533B32] dark:bg-[#180F0C]">
                <p className="text-xs font-semibold">Impor dari file</p>
                <p className={`break-words ${muted}`}>
                  Unggah Excel, CSV, atau TXT untuk mengisi kotak tempel. Semua sheet dan kolom dibaca. Penyimpanan tetap lewat Tambah massal.
                </p>
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                  <label className={`${btn} w-full min-w-0 cursor-pointer sm:w-auto ${importing ? "pointer-events-none opacity-50" : ""}`}>
                    <Upload className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{importing ? "Membaca file..." : "Unggah Excel / CSV / TXT"}</span>
                    <input
                      ref={fileRef}
                      type="file"
                      accept={IMPORT_FILE_ACCEPT}
                      aria-label="Unggah Excel / CSV / TXT"
                      disabled={importing}
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        void onImportFile(file);
                      }}
                    />
                  </label>
                  <div role="radiogroup" aria-label="Cara mengisi kotak tempel" className="flex min-w-0 flex-wrap gap-2">
                    <label className={`${btn} min-w-0 cursor-pointer ${importMode === "merge" ? "bg-[#6D4C41]! border-[#6D4C41]! text-white! hover:bg-[#3E2723]! dark:border-[#C69763]!" : ""}`}>
                      <input
                        type="radio"
                        name="channel-watch-import-mode"
                        className="sr-only"
                        checked={importMode === "merge"}
                        onChange={() => setImportMode("merge")}
                      />
                      Gabungkan
                    </label>
                    <label className={`${btn} min-w-0 cursor-pointer ${importMode === "replace" ? "bg-[#6D4C41]! border-[#6D4C41]! text-white! hover:bg-[#3E2723]! dark:border-[#C69763]!" : ""}`}>
                      <input
                        type="radio"
                        name="channel-watch-import-mode"
                        className="sr-only"
                        checked={importMode === "replace"}
                        onChange={() => setImportMode("replace")}
                      />
                      Ganti isi kotak
                    </label>
                  </div>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <p className="text-xs font-semibold">Unduh Template Excel/CSV</p>
                  <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
                    <button type="button" onClick={() => void downloadXlsxTemplate()} className={`${btn} w-full min-w-0 sm:w-auto`}>
                      <Download className="h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">Template .xlsx</span>
                    </button>
                    <button type="button" onClick={downloadCsvTemplate} className={`${btn} w-full min-w-0 sm:w-auto`}>
                      <Download className="h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">Template .csv</span>
                    </button>
                  </div>
                  <p className={`break-words ${muted}`}>Contoh format 1 kolom link_youtube, siap diisi.</p>
                </div>
                {importNote && (
                  <p
                    role="status"
                    data-testid="channel-watch-import-summary"
                    className={`break-words text-xs ${
                      importNote.tone === "ok"
                        ? "text-emerald-700 dark:text-emerald-300"
                        : importNote.tone === "warn"
                          ? "text-amber-800 dark:text-amber-300"
                          : "text-red-700 dark:text-red-300"
                    }`}
                  >
                    {importNote.text}
                  </p>
                )}
              </div>
              <button type="button" disabled={importing} onClick={() => addBulk(openList)} className={`${btnPrimary} w-full sm:w-auto`}>
                Tambah massal
              </button>
              <label className="relative block">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#A66E43]" />
                <input aria-label="Cari link" placeholder="Cari link..." value={query} onChange={(e) => setQuery(e.target.value)} className={`${field} pl-9`} />
              </label>
              <ul className="max-h-64 space-y-2 overflow-y-auto overflow-x-hidden">
                {filteredSources.map((s) => (
                  <li key={s.id} className="min-w-0 rounded-lg border border-[#EADAC9] p-2 dark:border-[#533B32]">
                    {editLink?.source.id === s.id ? (
                      <div className="space-y-2">
                        <input
                          aria-label="Ubah link"
                          value={editLink.source.source}
                          onChange={(e) => setEditLink({ ...editLink, source: { ...editLink.source, source: e.target.value } })}
                          className={field}
                        />
                        <div className="flex flex-wrap gap-1.5">
                          <button type="button" onClick={saveEdit} className={btnPrimary}>
                            Simpan link
                          </button>
                          <button type="button" onClick={() => setEditLink(null)} className={btn}>
                            Batal
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 break-all text-xs">{s.source}</p>
                        <div className="flex flex-wrap gap-1.5">
                          <button type="button" onClick={() => setEditLink({ listId: openList.id, source: { ...s } })} className={btn}>
                            <Pencil className="h-3.5 w-3.5" /> Ubah
                          </button>
                          <button type="button" onClick={() => removeLink(openList, s)} className={btn}>
                            <Trash2 className="h-3.5 w-3.5" /> Hapus
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {!filteredSources.length && <p className={muted}>Tidak ada link yang cocok.</p>}
            </div>
          )}

          <div>
            <p className={heading}>Riwayat / antrean</p>
            {!status.history.length && <p className={muted}>Belum ada riwayat.</p>}
            <ul className="mt-1 max-h-72 divide-y divide-[#EADAC9] overflow-y-auto overflow-x-hidden dark:divide-[#3E2723]">
              {status.history.map((h, i) => (
                <li key={i} className="break-words py-2 text-xs">
                  <p className="font-semibold">
                    {STATUS_LABEL[h.status] || h.status}
                    {h.postTime ? ` · ${slot(h.postTime)}` : ""}
                  </p>
                  <p>
                    <a href={h.videoUrl} target="_blank" rel="noreferrer" className="underline">
                      {h.video}
                    </a>
                    {h.clip ? ` — ${h.clip}` : ""}
                  </p>
                  {h.streamingLink ? (
                    <p className="break-all">
                      <a href={h.streamingLink} target="_blank" rel="noreferrer" className="underline">
                        {h.streamingLink}
                      </a>
                    </p>
                  ) : null}
                  <p className={muted}>
                    {h.source} → {h.channel} · {wib(h.at)}
                  </p>
                  {h.error && <p className="text-red-700 dark:text-red-300">{h.error}</p>}
                </li>
              ))}
            </ul>
          </div>

          {status.errors.length > 0 && (
            <div>
              <p className={heading}>Error terakhir</p>
              <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
                {status.errors.map((e, i) => (
                  <li key={i} className="break-words text-xs text-red-700 dark:text-red-300">
                    {wib(e.at)} · {e.listName}: {e.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
