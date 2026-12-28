"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Loader2, LogOut, Pencil, Play, Plus, Power, RefreshCw, Trash2, X } from "lucide-react";
import type { ConfirmDialogConfig, ManyPageChannel } from "@/lib/types";
import { GeminiUsageStrip } from "./GeminiUsageStrip";

interface Rule {
  id: string;
  name: string;
  source: string;
  channelId: string;
  channelName: string;
  platform: string;
  times: string[];
  clipsPerVideo: number;
  focusTopics: string;
  enabled: boolean;
  lastCheckedAt: string | null;
}

interface AutomationStatus {
  ok: boolean;
  error?: string;
  dryRun: boolean;
  lastTickAt: string | null;
  rules: Rule[];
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
  errors: { at: string; ruleName: string; message: string }[];
}

const STATUS_LABEL: Record<string, string> = {
  pending: "Antre",
  scheduled: "Terjadwal",
  done: "Selesai",
  failed: "Gagal",
  needs_check: "Perlu dicek di ManyPage",
  cancelled: "Dibatalkan",
  dry_run: "Uji coba (tidak dikirim)",
};

const field =
  "w-full min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 text-sm outline-none focus:border-[#A66E43] dark:border-[#533B32] dark:bg-[#180F0C]";
const btn =
  "inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-[#EADAC9] px-3 py-1.5 text-xs font-semibold hover:bg-[#F5ECE3] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:hover:bg-[#3E2723]";
const btnPrimary =
  "inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl bg-[#6D4C41] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3E2723] disabled:cursor-not-allowed disabled:opacity-50";
const muted = "text-xs text-[#6D4C41] dark:text-[#D7B48C]";

const emptyForm = { id: "", name: "", source: "", channelId: "", times: ["09:00"], clipsPerVideo: 2, focusTopics: "" };

const wib = (iso: string) =>
  new Date(iso).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "short", timeStyle: "short" }) + " WIB";
/** postTime sudah dalam WIB ("YYYY-MM-DDTHH:mm:ss"). */
const slot = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)} WIB`;

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Selalu same-origin; browser tidak pernah menghubungi worker untuk fitur ini. */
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

export function AutomationPanel({ requestConfirm }: { requestConfirm: (c: ConfirmDialogConfig) => void }) {
  const [session, setSession] = useState<{ loggedIn: boolean; configured: boolean } | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [channels, setChannels] = useState<ManyPageChannel[]>([]);
  const [form, setForm] = useState<typeof emptyForm | null>(null);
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
      // Status berstatus ok:false bila file state rusak; pesan errornya tetap ditampilkan.
      setStatus(await call<AutomationStatus>("automation/status"));
      setChannels((await call<{ channels: ManyPageChannel[] }>("automation/channels")).channels);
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

  /** Semua aksi yang mengubah data lewat modal konfirmasi. */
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
          await action();
          setMsg({ tone: "ok", text: done });
          await load();
        } catch (e) {
          // Bisa timeout padahal worker tetap menyelesaikan: tampilkan keadaan sebenarnya.
          await load();
          fail(e);
        }
      },
    });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const channel = channels.find((c) => c.id === form.channelId);
    const times = form.times.filter(Boolean);
    confirmAction(
      "Simpan aturan auto-posting?",
      `${form.name}\nSumber: ${form.source}\nTujuan: ${channel?.name || "-"}\nJam (WIB): ${times.join(", ")}\n${form.clipsPerVideo} klip per video\n\n${
        form.id ? "Jika sumber atau tujuan berubah, aturan dinonaktifkan dan antreannya dibatalkan." : "Aturan baru tersimpan dalam keadaan NONAKTIF."
      }`,
      "Ya, Simpan",
      async () => {
        await call("automation/rules", "POST", { ...form, id: form.id || undefined, times, confirmed: true });
        setForm(null);
      },
      "Aturan disimpan.",
    );
  };

  const toggle = (r: Rule) =>
    r.enabled
      ? confirmAction(
          "Nonaktifkan auto-posting?",
          `"${r.name}" berhenti memproses video. Antrean yang belum selesai dibatalkan. Posting yang sudah terjadwal di ManyPage TETAP terbit; batalkan di ManyPage bila perlu.`,
          "Ya, Nonaktifkan",
          () => call(`automation/rules/${r.id}/enabled`, "POST", { enabled: false, confirmed: true }),
          "Aturan dinonaktifkan.",
        )
      : confirmAction(
          "Aktifkan auto-posting sungguhan?",
          `Video BARU dari ${r.source} akan dibuatkan ${r.clipsPerVideo} klip dan dijadwalkan OTOMATIS ke ${r.channelName} (${r.platform}) pada jam ${r.times.join(", ")} WIB, tanpa konfirmasi per posting.\n\nVideo yang sudah ada sekarang tidak diproses.`,
          "Ya, Aktifkan",
          () => call(`automation/rules/${r.id}/enabled`, "POST", { enabled: true, confirmed: true }),
          "Aturan diaktifkan.",
          "danger",
        );

  const remove = (r: Rule) =>
    confirmAction(
      "Hapus aturan ini?",
      `"${r.name}" dan antreannya dihapus. Riwayat tetap ada. Posting yang sudah terjadwal di ManyPage tetap terbit.`,
      "Ya, Hapus",
      () => call(`automation/rules/${r.id}`, "DELETE", { confirmed: true }),
      "Aturan dihapus.",
      "danger",
    );

  const activeCount = status?.rules.filter((r) => r.enabled).length || 0;
  const set = (patch: Partial<typeof emptyForm>) => setForm((f) => (f ? { ...f, ...patch } : f));

  return (
    <section
      data-testid="automation-panel"
      className="mt-5 rounded-2xl border border-[#EADAC9] bg-white p-4 shadow-sm sm:p-5 dark:border-[#3E2723] dark:bg-[#241713]"
    >
      <div className="mb-3">
        <GeminiUsageStrip testId="automation-gemini-usage" requestConfirm={requestConfirm} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-base font-bold">
          <Bot className="h-4 w-4 shrink-0 text-[#A66E43]" /> Auto-posting ManyPage
        </h3>
        {session?.loggedIn && (
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="automation-state"
              className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
                activeCount
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
              }`}
            >
              {activeCount ? `Aktif · ${activeCount} aturan` : "Nonaktif"}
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
            {session.configured ? "Khusus pemilik. Login untuk mengatur auto-posting." : "Login pemilik belum dikonfigurasi di server."}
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
        <div className="mt-3 space-y-4">
          {status.error && <p className="break-words text-xs text-red-700 dark:text-red-300">{status.error}</p>}
          {status.dryRun && <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">Mode uji coba: tidak ada yang dikirim ke ManyPage.</p>}

          <ul className="space-y-2">
            {status.rules.map((r) => (
              <li key={r.id} className="rounded-xl border border-[#EADAC9] p-3 dark:border-[#533B32]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 break-words">
                    <p className="text-sm font-semibold">
                      {r.name} · {r.enabled ? "Aktif" : "Nonaktif"}
                    </p>
                    <p className={`${muted} break-all`}>{r.source}</p>
                    <p className={muted}>
                      ke {r.channelName} ({r.platform}) · {r.times.join(", ")} WIB · {r.clipsPerVideo} klip
                      {r.focusTopics ? ` · fokus: ${r.focusTopics}` : ""}
                    </p>
                    {r.lastCheckedAt && <p className={muted}>Diperiksa {wib(r.lastCheckedAt)}</p>}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" onClick={() => toggle(r)} className={btn}>
                      <Power className="h-3.5 w-3.5" /> {r.enabled ? "Nonaktifkan" : "Aktifkan"}
                    </button>
                    <button type="button" onClick={() => setForm({ ...r })} className={btn}>
                      <Pencil className="h-3.5 w-3.5" /> Ubah
                    </button>
                    <button type="button" onClick={() => remove(r)} className={btn}>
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
                <Plus className="h-4 w-4" /> Tambah aturan
              </button>
              <button
                type="button"
                disabled={!activeCount}
                onClick={() =>
                  confirmAction(
                    "Jalankan pemeriksaan sekarang?",
                    "Semua aturan aktif diperiksa sekarang. Video baru akan diproses dan dijadwalkan sungguhan ke ManyPage.",
                    "Ya, Jalankan",
                    () => call("automation/run", "POST", { confirmed: true }),
                    "Pemeriksaan berjalan di worker. Muat ulang untuk melihat hasilnya.",
                  )
                }
                className={btn}
              >
                <Play className="h-3.5 w-3.5" /> Jalankan sekarang
              </button>
            </div>
          )}

          {form && (
            <form onSubmit={submit} className="space-y-2 rounded-xl border border-[#EADAC9] p-3 dark:border-[#533B32]">
              <p className="text-sm font-semibold">{form.id ? "Ubah aturan" : "Aturan baru"}</p>
              <input required maxLength={60} aria-label="Nama aturan" placeholder="Nama aturan" value={form.name} onChange={(e) => set({ name: e.target.value })} className={field} />
              <input required aria-label="Channel YouTube sumber" placeholder="@handle, URL, atau ID channel YouTube" value={form.source} onChange={(e) => set({ source: e.target.value })} className={field} />
              <select required aria-label="Channel ManyPage tujuan" value={form.channelId} onChange={(e) => set({ channelId: e.target.value })} className={field}>
                <option value="">Pilih channel tujuan...</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id} disabled={!c.isConnected}>
                    {c.name} · {c.platformType}
                    {c.isConnected ? "" : " (terputus)"}
                  </option>
                ))}
              </select>
              <fieldset>
                <legend className="text-xs font-semibold">Jam posting (WIB)</legend>
                <div className="mt-1 flex flex-wrap gap-2">
                  {form.times.map((t, i) => (
                    <span key={i} className="flex items-center gap-1">
                      <input
                        type="time"
                        required
                        aria-label={`Jam posting ${i + 1}`}
                        value={t}
                        onChange={(e) => set({ times: form.times.map((x, j) => (j === i ? e.target.value : x)) })}
                        className={`${field} !w-32`}
                      />
                      {form.times.length > 1 && (
                        <button type="button" aria-label={`Hapus jam ${t}`} onClick={() => set({ times: form.times.filter((_, j) => j !== i) })} className="rounded-lg p-1.5 hover:bg-[#F5ECE3] dark:hover:bg-[#3E2723]">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </span>
                  ))}
                  {form.times.length < 12 && (
                    <button type="button" onClick={() => set({ times: [...form.times, "19:00"] })} className={btn}>
                      <Plus className="h-3.5 w-3.5" /> Jam
                    </button>
                  )}
                </div>
              </fieldset>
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

          <div>
            <p className="text-sm font-semibold">Riwayat</p>
            {!status.history.length && <p className={muted}>Belum ada riwayat.</p>}
            <ul className="mt-1 max-h-72 divide-y divide-[#EADAC9] overflow-y-auto dark:divide-[#3E2723]">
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
                  ) : h.status === "pending" || h.status === "failed" ? (
                    <p className={muted}>Link versi lengkap belum tersedia.</p>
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
                    {wib(e.at)} · {e.ruleName}: {e.message}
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
