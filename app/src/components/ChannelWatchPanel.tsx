"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ListVideo, Loader2, LogOut, Pencil, Play, Plus, Power, RefreshCw, Search, Trash2 } from "lucide-react";
import type { ConfirmDialogConfig, ManyPageChannel } from "@/lib/types";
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
};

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
  if (!res.ok || !data || data.ok === false) {
    throw new HttpError(data?.error || `Permintaan gagal (HTTP ${res.status}).`, res.status);
  }
  return data as T;
}

export function ChannelWatchPanel({ requestConfirm }: { requestConfirm: (c: ConfirmDialogConfig) => void }) {
  const [session, setSession] = useState<{ loggedIn: boolean; configured: boolean } | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<WatchStatus | null>(null);
  const [channels, setChannels] = useState<ManyPageChannel[]>([]);
  const [form, setForm] = useState<typeof emptyForm | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [bulk, setBulk] = useState("");
  const [query, setQuery] = useState("");
  const [editLink, setEditLink] = useState<{ listId: string; source: SourceLink } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const fail = useCallback((e: unknown) => {
    if (e instanceof HttpError && e.status === 401) {
      setSession({ loggedIn: false, configured: true });
      setStatus(null);
      setForm(null);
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
    call<{ loggedIn: boolean; configured: boolean }>("session")
      .then(setSession)
      .catch(() => setSession({ loggedIn: false, configured: false }));
  }, []);

  useEffect(() => {
    if (session?.loggedIn) load();
  }, [session?.loggedIn, load]);

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await call("session", "POST", { email, password });
      setPassword("");
      setSession({ loggedIn: true, configured: true });
    } catch (err) {
      setMsg({ tone: "err", text: err instanceof Error ? err.message : "Login gagal." });
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    try {
      await call("session", "DELETE");
      setSession({ loggedIn: false, configured: true });
      setStatus(null);
      setForm(null);
      setMsg(null);
    } catch (e) {
      fail(e);
    }
  };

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
      `${form.name}${form.topic ? ` · ${form.topic}` : ""}\nTujuan: ${channel?.name || "-"}\nJendela: ${form.lookbackDays} hari · interval ${form.intervalMin} menit · cek ${form.checkTime} WIB\n${form.clipsPerVideo} klip per video\n\n${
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

  const openList = status?.lists.find((l) => l.id === openId) || null;
  const filteredSources = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = openList?.sources || [];
    if (!q) return rows;
    return rows.filter((s) => s.source.toLowerCase().includes(q) || s.sourceUrl.toLowerCase().includes(q));
  }, [openList, query]);

  const activeCount = status?.lists.filter((l) => l.enabled).length || 0;
  const set = (patch: Partial<typeof emptyForm>) => setForm((f) => (f ? { ...f, ...patch } : f));

  return (
    <section
      data-testid="channel-watch-panel"
      className="mt-5 min-w-0 overflow-x-hidden rounded-2xl border border-[#EADAC9] bg-white p-4 shadow-sm sm:p-5 dark:border-[#3E2723] dark:bg-[#241713]"
    >
      <div className="mb-3">
        <GeminiUsageStrip testId="channel-watch-gemini-usage" requestConfirm={requestConfirm} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-base font-bold">
          <ListVideo className="h-4 w-4 shrink-0 text-[#A66E43]" /> Auto-Clipper Daftar YouTube
        </h3>
        {session?.loggedIn && (
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="channel-watch-state"
              className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
                activeCount
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
              }`}
            >
              {activeCount ? `Aktif · ${activeCount} daftar` : "Nonaktif"}
            </span>
            <button type="button" onClick={load} disabled={busy} className={btn}>
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} /> Muat ulang
            </button>
            <button type="button" onClick={logout} className={btn}>
              <LogOut className="h-3.5 w-3.5" /> Logout
            </button>
          </div>
        )}
      </div>

      {!session && <p className={`mt-3 ${muted}`}>Mengecek sesi...</p>}

      {session && !session.loggedIn && (
        <form onSubmit={login} className="mt-3 max-w-sm space-y-2">
          <p className={muted}>
            {session.configured ? "Khusus pemilik. Login untuk mengatur daftar channel YouTube." : "Login pemilik belum dikonfigurasi di server."}
          </p>
          <input type="email" required autoComplete="username" aria-label="Email pemilik" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
          <input type="password" required autoComplete="current-password" aria-label="Password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} className={field} />
          <button type="submit" disabled={busy || !session.configured} className={`${btnPrimary} w-full`}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Login
          </button>
        </form>
      )}

      {msg && (
        <p role="status" className={`mt-3 break-words text-xs ${msg.tone === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}`}>
          {msg.text}
        </p>
      )}

      {session?.loggedIn && status && (
        <div className="mt-3 min-w-0 space-y-4">
          {status.error && <p className="break-words text-xs text-red-700 dark:text-red-300">{status.error}</p>}
          {status.dryRun && <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">Mode uji coba: tidak ada yang dikirim ke ManyPage.</p>}

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold">Kesehatan akun tujuan</p>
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
            <ul className="mt-2 space-y-2">
              {status.health.map((h) => (
                <li key={h.channelId} className="min-w-0 rounded-xl border border-[#EADAC9] p-3 dark:border-[#533B32]">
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

          <ul className="space-y-2">
            {status.lists.map((list) => (
              <li key={list.id} className="min-w-0 rounded-xl border border-[#EADAC9] p-3 dark:border-[#533B32]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <button type="button" onClick={() => { setOpenId(list.id); setQuery(""); setBulk(""); }} className="min-w-0 flex-1 text-left">
                    <p className="break-words text-sm font-semibold">
                      {list.name} · {list.enabled ? "Aktif" : "Nonaktif"}
                    </p>
                    <p className={muted}>
                      {list.topic ? `${list.topic} · ` : ""}
                      ke {list.channelName} ({list.platform}) · {list.sourceCount} channel · antre {list.queueCount}
                    </p>
                    <p className={muted}>
                      {list.lookbackDays} hari · {list.intervalMin} menit · cek {list.checkTime} WIB · {list.clipsPerVideo} klip
                      {list.focusTopics ? ` · fokus: ${list.focusTopics}` : ""}
                    </p>
                    <p className={muted}>
                      Akun: {list.health.label}
                      {list.lastCheckedAt ? ` · terakhir dicek ${wib(list.lastCheckedAt)}` : " · belum dicek"}
                    </p>
                    {list.health.status !== "sehat" && list.health.reason && (
                      <p className="mt-1 break-words text-xs text-amber-800 dark:text-amber-300">{list.health.reason}</p>
                    )}
                  </button>
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" onClick={() => toggle(list)} className={btn}>
                      <Power className="h-3.5 w-3.5" /> {list.enabled ? "Nonaktifkan" : "Aktifkan"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setForm({
                          id: list.id,
                          name: list.name,
                          topic: list.topic,
                          channelId: list.channelId,
                          lookbackDays: list.lookbackDays,
                          intervalMin: list.intervalMin,
                          checkTime: list.checkTime,
                          clipsPerVideo: list.clipsPerVideo,
                          focusTopics: list.focusTopics,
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
                </div>
              </li>
            ))}
          </ul>

          {!form && (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setForm({ ...emptyForm })} className={btnPrimary}>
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
            <form onSubmit={submit} className="min-w-0 space-y-2 rounded-xl border border-[#EADAC9] p-3 dark:border-[#533B32]">
              <p className="text-sm font-semibold">{form.id ? "Ubah daftar" : "Daftar baru"}</p>
              <input required maxLength={60} aria-label="Nama daftar" placeholder="Nama daftar, mis. SSC3" value={form.name} onChange={(e) => set({ name: e.target.value })} className={field} />
              <input maxLength={80} aria-label="Topik" placeholder="Topik (opsional)" value={form.topic} onChange={(e) => set({ topic: e.target.value })} className={field} />
              <select required aria-label="Akun ManyPage tujuan" value={form.channelId} onChange={(e) => set({ channelId: e.target.value })} className={field}>
                <option value="">Pilih akun tujuan...</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id} disabled={!c.isConnected}>
                    {c.name} · {c.platformType}
                    {c.isConnected ? "" : " (terputus)"}
                  </option>
                ))}
              </select>
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block text-xs font-semibold">
                  Jendela hari (1-14)
                  <input type="number" min={1} max={14} value={form.lookbackDays} onChange={(e) => set({ lookbackDays: Number(e.target.value) })} className={`${field} mt-1`} />
                </label>
                <label className="block text-xs font-semibold">
                  Interval menit (15-1440)
                  <input type="number" min={15} max={1440} value={form.intervalMin} onChange={(e) => set({ intervalMin: Number(e.target.value) })} className={`${field} mt-1`} />
                </label>
                <label className="block text-xs font-semibold">
                  Jam cek harian (WIB)
                  <input type="time" required value={form.checkTime} onChange={(e) => set({ checkTime: e.target.value })} className={`${field} mt-1`} />
                </label>
                <label className="block text-xs font-semibold">
                  Klip per video
                  <select value={form.clipsPerVideo} onChange={(e) => set({ clipsPerVideo: Number(e.target.value) })} className={`${field} mt-1`}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <input maxLength={200} aria-label="Fokus topik" placeholder="Fokus topik (opsional)" value={form.focusTopics} onChange={(e) => set({ focusTopics: e.target.value })} className={field} />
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
            <div className="min-w-0 space-y-2 rounded-xl border border-[#EADAC9] p-3 dark:border-[#533B32]">
              <p className="text-sm font-semibold">Channel sumber · {openList.name}</p>
              <textarea
                aria-label="Tempel massal link channel"
                placeholder="Satu link per baris, atau dipisah koma / spasi"
                value={bulk}
                onChange={(e) => setBulk(e.target.value)}
                rows={5}
                className={`${field} min-h-[7rem] resize-y`}
              />
              <button type="button" onClick={() => addBulk(openList)} className={btnPrimary}>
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
            <p className="text-sm font-semibold">Riwayat / antrean</p>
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
              <p className="text-sm font-semibold">Error terakhir</p>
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
