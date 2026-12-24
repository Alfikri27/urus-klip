"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Cookie, Loader2, RefreshCw, Trash2, Upload, X } from "lucide-react";
import { deleteCookies, fetchCookiesStatus, saveCookies } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { ConfirmDialogConfig, CookiesStatus } from "@/lib/types";

interface Props {
  open: boolean;
  onClose: () => void;
  status: CookiesStatus | null;
  onStatusChange: (s: CookiesStatus) => void;
  requestConfirm: (c: ConfirmDialogConfig) => void;
}

export function CookiesPanel({ open, onClose, status, onStatusChange, requestConfirm }: Props) {
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setContent("");
      setMsg(null);
      fetchCookiesStatus().then(onStatusChange).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const refresh = async () => {
    setBusy(true);
    try {
      onStatusChange(await fetchCookiesStatus());
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof Error ? e.message : "Gagal memuat status cookies." });
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const text = await f.text();
      setContent(text);
      setMsg({ tone: "ok", text: `File "${f.name}" dimuat. Klik Simpan Cookies untuk menyimpan.` });
    } catch {
      setMsg({ tone: "err", text: "Gagal membaca file." });
    }
  };

  const askSave = () => {
    if (!content.trim()) {
      setMsg({ tone: "err", text: "Tempel isi cookies (JSON Cookie-Editor atau cookies.txt) dulu ya." });
      return;
    }
    requestConfirm({
      title: "Simpan Cookies YouTube?",
      message: "Cookies baru akan menggantikan cookies lama dan langsung dipakai bersama oleh Urus Potong & Urus Klip.",
      confirmLabel: "Ya, Simpan",
      tone: "primary",
      onConfirm: async () => {
        setBusy(true);
        try {
          const s = await saveCookies(content.trim());
          onStatusChange(s);
          setContent("");
          setMsg({ tone: "ok", text: `Cookies tersimpan (${s.count} entri) dan tersinkron.` });
        } catch (e) {
          setMsg({ tone: "err", text: e instanceof Error ? e.message : "Gagal menyimpan cookies." });
          throw e;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const askDelete = () => {
    requestConfirm({
      title: "Hapus Cookies YouTube?",
      message: "Cookies akan dihapus untuk Urus Potong & Urus Klip. Video YouTube yang dibatasi bisa gagal diunduh sampai cookies baru dipasang.",
      confirmLabel: "Ya, Hapus",
      tone: "danger",
      onConfirm: async () => {
        setBusy(true);
        try {
          const s = await deleteCookies();
          onStatusChange(s);
          setContent("");
          setMsg({ tone: "ok", text: "Cookies YouTube sudah dihapus." });
        } catch (e) {
          setMsg({ tone: "err", text: e instanceof Error ? e.message : "Gagal menghapus cookies." });
          throw e;
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const active = Boolean(status?.configured);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Cookies YouTube"
        className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-[#EADAC9] bg-white p-5 shadow-2xl sm:rounded-3xl dark:border-[#533B32] dark:bg-[#241713]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#F5ECE3] text-[#6D4C41] dark:bg-[#3E2723] dark:text-[#D7B48C]">
              <Cookie className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold">Cookies YouTube</h2>
              <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">Tersinkronisasi otomatis untuk Urus Potong &amp; Urus Klip</p>
            </div>
          </div>
          <button type="button" aria-label="Tutup" onClick={onClose} className="rounded-lg p-1.5 hover:bg-[#F5ECE3] dark:hover:bg-[#3E2723]">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div
          data-testid="cookies-status"
          className={`mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-sm ${
            active
              ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
              : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
          }`}
        >
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-full ${active ? "bg-emerald-500" : "bg-amber-500"}`} />
            <span className="font-medium">{active ? `Cookies Aktif · ${status?.count ?? 0} cookie` : "Cookies belum diatur"}</span>
          </div>
          <div className="flex items-center gap-2 text-xs opacity-80">
            <span>Update: {formatDateTime(status?.updatedAt)}</span>
            <button type="button" aria-label="Muat ulang status" onClick={refresh} disabled={busy} className="rounded-md p-1 hover:bg-black/5 dark:hover:bg-white/10">
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <label htmlFor="cookies-input" className="mt-4 block text-sm font-medium">
          Tempel cookies baru
        </label>
        <p className="mb-2 text-xs text-[#6D4C41] dark:text-[#D7B48C]">
          Bisa hasil ekspor <b>JSON Cookie-Editor</b> atau teks <b>cookies.txt</b> (format Netscape). Isi cookies tidak pernah ditampilkan ulang.
        </p>
        <textarea
          id="cookies-input"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={7}
          spellCheck={false}
          autoComplete="off"
          placeholder={'[{"domain":".youtube.com","name":"...","value":"..."}]\n\natau\n\n# Netscape HTTP Cookie File'}
          className="w-full resize-y rounded-xl border border-[#EADAC9] bg-[#FBF8F4] p-3 font-mono text-xs outline-none focus:border-[#A66E43] dark:border-[#533B32] dark:bg-[#180F0C]"
        />
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.json,text/plain,application/json"
          className="hidden"
          onChange={(e) => {
            onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="mt-2 inline-flex items-center gap-2 rounded-lg border border-[#EADAC9] px-3 py-1.5 text-xs font-medium hover:bg-[#F5ECE3] dark:border-[#533B32] dark:hover:bg-[#3E2723]"
        >
          <Upload className="h-3.5 w-3.5" /> Unggah file .txt / .json
        </button>

        {msg && (
          <div
            className={`mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${
              msg.tone === "ok" ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200" : "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-200"
            }`}
          >
            {msg.tone === "ok" && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
            <span>{msg.text}</span>
          </div>
        )}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          <button
            type="button"
            onClick={askDelete}
            disabled={busy || !active}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-200 px-4 py-2.5 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/40"
          >
            <Trash2 className="h-4 w-4" /> Hapus Cookies
          </button>
          <button
            type="button"
            onClick={askSave}
            disabled={busy}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#6D4C41] px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#3E2723] disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Cookie className="h-4 w-4" />} Simpan Cookies
          </button>
        </div>
      </div>
    </div>
  );
}
