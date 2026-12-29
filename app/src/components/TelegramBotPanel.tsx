"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Copy, KeyRound, Loader2, PlugZap, Plus, RefreshCw, Trash2, Unplug } from "lucide-react";
import type { ConfirmDialogConfig } from "@/lib/types";
import { GeminiUsageStrip } from "./GeminiUsageStrip";

type Value = string | number | boolean;

interface Option {
  key: string;
  label: string;
  type: "enum" | "number" | "bool" | "text" | "color" | "music";
  choices?: { value: string; label: string }[];
  min?: number;
  max?: number;
  unit?: string;
  showIf?: { key: string; is?: Value; not?: Value };
}

interface BotStatus {
  connected: boolean;
  botUsername: string | null;
  users: { id: string; userId: string | null; username: string | null; name: string; via: string }[];
  pairing: { expiresAt: string } | null;
  host: { name: string | null; mode: string | null; online: boolean; lastSeenAt: string | null; lastError: string | null };
  settings: Record<string, Value>;
  form: { clip: Option[]; potong: Option[] };
}

const field =
  "w-full min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 text-sm outline-none focus:border-[#A66E43] dark:border-[#533B32] dark:bg-[#180F0C]";
const btn =
  "inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-[#EADAC9] px-3 py-1.5 text-xs font-semibold hover:bg-[#F5ECE3] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#533B32] dark:hover:bg-[#3E2723]";
const btnPrimary =
  "inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl bg-[#6D4C41] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3E2723] disabled:cursor-not-allowed disabled:opacity-50";
const muted = "text-xs text-[#6D4C41] dark:text-[#D7B48C]";
const card = "min-w-0 space-y-3 rounded-2xl border border-[#EADAC9] bg-white p-3 sm:p-4 dark:border-[#533B32] dark:bg-[#241713]";

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api/owner/automation/${path}`, {
    method,
    credentials: "include",
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401) window.location.reload();
  if (!res.ok || !data || data.ok === false) throw new Error(data?.error || `Permintaan gagal (HTTP ${res.status}).`);
  return data as T;
}

const wib = (iso: string) => new Date(iso).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "short", timeStyle: "short" }) + " WIB";

export function TelegramBotPanel({ requestConfirm }: { requestConfirm: (c: ConfirmDialogConfig) => void }) {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [token, setToken] = useState("");
  const [userValue, setUserValue] = useState("");
  const [userName, setUserName] = useState("");
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string; botUsername: string } | null>(null);
  const [draft, setDraft] = useState<Record<string, Value>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async (keepDraft = false) => {
    try {
      const next = await call<BotStatus>("bot/status");
      setStatus(next);
      if (!keepDraft) setDraft(next.settings);
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => load(true), 15_000);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (task: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg({ tone: "ok", text: await task() });
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const write = (path: string, body: Record<string, unknown> = {}, method = "POST") =>
    call<BotStatus>(path, method, { ...body, confirmed: true });

  const askSaveToken = () =>
    requestConfirm({
      title: "Simpan token bot?",
      message: status?.connected
        ? `Bot @${status.botUsername} akan diganti dengan bot dari token baru.`
        : "Token diperiksa ke Telegram, disimpan terenkripsi di server, dan tidak bisa dilihat lagi.",
      confirmLabel: "Ya, Simpan",
      onConfirm: () =>
        run(async () => {
          const next = await write("bot/token", { token });
          setToken("");
          setPairing(null);
          setStatus(next);
          return `Terhubung ke @${next.botUsername}.`;
        }),
    });

  const test = () =>
    run(async () => {
      const r = await call<{ botUsername: string; host: BotStatus["host"] }>("bot/test", "POST", { confirmed: true });
      await load(true);
      return `Token valid: @${r.botUsername}. ${r.host.online ? "Host bot aktif." : "Host bot belum melapor."}`;
    });

  const askDisconnect = () =>
    requestConfirm({
      title: "Putuskan bot Telegram?",
      message: `Bot @${status?.botUsername} berhenti menerima pesan dan token dihapus dari server. Daftar pengguna tetap disimpan.`,
      confirmLabel: "Ya, Putuskan",
      tone: "danger",
      onConfirm: () =>
        run(async () => {
          setStatus(await write("bot/disconnect"));
          setPairing(null);
          return "Bot diputuskan.";
        }),
    });

  const askPairing = () =>
    requestConfirm({
      title: "Buat kode pairing?",
      message: "Kode berlaku 10 menit, sekali pakai. Siapa pun yang mengirim kode ini ke bot akan diizinkan memakai bot. Kode lama gugur.",
      confirmLabel: "Ya, Buat",
      onConfirm: () =>
        run(async () => {
          setPairing(await call("bot/pairing", "POST", { confirmed: true }));
          await load(true);
          return "Kode pairing dibuat.";
        }),
    });

  const askAddUser = () =>
    requestConfirm({
      title: "Tambah pengguna?",
      message: `${userValue} akan bisa memakai bot, termasuk memilih akun dan menjadwalkan posting.`,
      confirmLabel: "Ya, Tambah",
      onConfirm: () =>
        run(async () => {
          setStatus(await write("bot/users", { value: userValue, name: userName }));
          setUserValue("");
          setUserName("");
          return "Pengguna ditambahkan.";
        }),
    });

  const askRemoveUser = (id: string, label: string) =>
    requestConfirm({
      title: "Hapus pengguna?",
      message: `${label} tidak bisa lagi memakai bot.`,
      confirmLabel: "Ya, Hapus",
      tone: "danger",
      onConfirm: () =>
        run(async () => {
          setStatus(await write(`bot/users/${id}`, {}, "DELETE"));
          return "Pengguna dihapus.";
        }),
    });

  const askSaveSettings = () =>
    requestConfirm({
      title: "Simpan pengaturan klip bot?",
      message: "Dipakai sebagai default untuk link berikutnya dari bot Telegram.",
      confirmLabel: "Ya, Simpan",
      onConfirm: () =>
        run(async () => {
          const saved = await call<{ settings: Record<string, Value> }>("clip-settings", "POST", { confirmed: true, settings: draft });
          setDraft(saved.settings);
          await load(true);
          return "Pengaturan disimpan.";
        }),
    });

  const shown = (list: Option[]) =>
    list.filter((o) => !o.showIf || ("not" in o.showIf ? draft[o.showIf.key] !== o.showIf.not : draft[o.showIf.key] === o.showIf.is));
  const groups = [
    { title: "Urus Clip", options: shown(status?.form?.clip || []) },
    { title: "Urus Potong", options: shown(status?.form?.potong || []) },
  ];

  return (
    <section data-testid="telegram-bot-panel" className="min-w-0 space-y-3 break-words">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Bot className="h-5 w-5 shrink-0 text-[#A66E43]" /> Hubungkan Bot Telegram
      </h2>
      <GeminiUsageStrip testId="gemini-usage-telegram" requestConfirm={requestConfirm} />

      {msg && (
        <p
          role="status"
          className={`rounded-xl border p-2.5 text-sm ${
            msg.tone === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
              : "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
          }`}
        >
          {msg.text}
        </p>
      )}

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-sm font-bold" data-testid="telegram-bot-state">
            {!status ? "Memuat…" : status.connected ? `Terhubung · @${status.botUsername}` : "Belum terhubung"}
          </p>
          <button type="button" className={btn} onClick={() => load(true)} disabled={busy}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Muat ulang
          </button>
        </div>
        {status && (
          <p className={muted}>
            Host: {status.host.lastSeenAt ? `${status.host.name} · long polling · ${status.host.online ? "aktif" : "tidak aktif"} · laporan terakhir ${wib(status.host.lastSeenAt)}` : "belum melapor"}
            {status.host.lastError ? ` · ${status.host.lastError}` : ""}
          </p>
        )}
        <label className="block text-xs font-semibold">
          Token bot dari @BotFather
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            data-testid="telegram-token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={status?.connected ? "Tempel token baru untuk mengganti" : "Tempel token di sini"}
            className={`${field} mt-1`}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} onClick={askSaveToken} disabled={busy || !token.trim()}>
            <KeyRound className="h-3.5 w-3.5" /> Simpan
          </button>
          <button type="button" className={btn} onClick={test} disabled={busy || !status?.connected}>
            <PlugZap className="h-3.5 w-3.5" /> Tes koneksi
          </button>
          <button type="button" className={btn} onClick={askDisconnect} disabled={busy || !status?.connected}>
            <Unplug className="h-3.5 w-3.5" /> Putuskan
          </button>
        </div>
      </div>

      <div className={card}>
        <h3 className="text-sm font-bold">Pengguna yang diizinkan</h3>
        <p className={muted}>Hanya daftar ini yang bisa memakai bot. Pasangkan akunmu dulu lewat kode pairing.</p>
        <button type="button" className={btnPrimary} onClick={askPairing} disabled={busy || !status?.connected}>
          <KeyRound className="h-3.5 w-3.5" /> Buat kode pairing
        </button>
        {pairing && (
          <div data-testid="telegram-pairing" className="rounded-xl border border-dashed border-[#A66E43] p-3">
            <p className={muted}>Kirim pesan ini ke @{pairing.botUsername} sebelum {wib(pairing.expiresAt)}:</p>
            <p className="mt-1 break-all font-mono text-base font-bold">/start {pairing.code}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className={btn}
                onClick={() => run(async () => (await navigator.clipboard.writeText(`/start ${pairing.code}`), "Disalin."))}
              >
                <Copy className="h-3.5 w-3.5" /> Salin
              </button>
              <a className={btn} href={`https://t.me/${pairing.botUsername}?start=${pairing.code}`} target="_blank" rel="noopener noreferrer">
                Buka di Telegram
              </a>
            </div>
          </div>
        )}
        {status && status.users.length === 0 && <p className={muted}>Belum ada pengguna. Semua pesan ke bot ditolak.</p>}
        <ul className="space-y-2">
          {status?.users.map((u) => {
            const label = u.name || (u.username ? `@${u.username}` : u.userId || "");
            return (
              <li key={u.id} className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-[#EADAC9] p-2 dark:border-[#533B32]">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{label}</p>
                  <p className={muted}>
                    {[u.username && `@${u.username}`, u.userId ? `ID ${u.userId}` : "ID menunggu pesan pertama", u.via === "pairing" ? "pairing" : "manual"].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <button type="button" aria-label={`Hapus ${label}`} className={btn} onClick={() => askRemoveUser(u.id, label)} disabled={busy}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
        <div className="grid min-w-0 gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <input aria-label="User ID atau username" placeholder="User ID atau @username" value={userValue} onChange={(e) => setUserValue(e.target.value)} className={field} />
          <input aria-label="Nama (opsional)" placeholder="Nama (opsional)" value={userName} onChange={(e) => setUserName(e.target.value)} className={field} />
          <button type="button" className={btn} onClick={askAddUser} disabled={busy || !status || !userValue.trim()}>
            <Plus className="h-3.5 w-3.5" /> Tambah
          </button>
        </div>
      </div>

      <div className={card}>
        <h3 className="text-sm font-bold">Pengaturan klip default untuk bot</h3>
        <p className={muted}>Bisa diubah lagi per link langsung dari bot. Ubahan di bot tidak mengubah default ini.</p>
        {groups.map((group) => (
          <div key={group.title} className="min-w-0 space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wide text-[#A66E43]">{group.title}</h4>
          <div className="grid min-w-0 grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            {group.options.map((o) => (
              <label key={o.key} className="flex min-w-0 flex-col justify-end gap-1 text-xs font-semibold">
                <span>
                  {o.label}
                  {o.type === "number" ? ` (${o.min}-${o.max}${o.unit ? ` ${o.unit}` : ""})` : ""}
                </span>
                {o.type === "bool" ? (
                  <select className={field} value={draft[o.key] ? "1" : "0"} onChange={(e) => setDraft({ ...draft, [o.key]: e.target.value === "1" })}>
                    <option value="1">Aktif</option>
                    <option value="0">Mati</option>
                  </select>
                ) : o.type === "enum" || o.type === "music" || o.type === "color" ? (
                  <select className={field} value={String(draft[o.key] ?? "")} onChange={(e) => setDraft({ ...draft, [o.key]: e.target.value })}>
                    {o.type === "color" && !o.choices?.some((c) => c.value === draft[o.key]) && (
                      <option value={String(draft[o.key] ?? "")}>Kustom {String(draft[o.key] ?? "")}</option>
                    )}
                    {o.choices?.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={o.type === "number" ? "number" : "text"}
                    min={o.min}
                    max={o.max}
                    maxLength={o.type === "text" ? o.max : undefined}
                    className={field}
                    value={String(draft[o.key] ?? "")}
                    onChange={(e) => setDraft({ ...draft, [o.key]: e.target.value })}
                  />
                )}
              </label>
            ))}
          </div>
          </div>
        ))}
        <button type="button" className={btnPrimary} onClick={askSaveSettings} disabled={busy || !status}>
          Simpan pengaturan
        </button>
      </div>
    </section>
  );
}
