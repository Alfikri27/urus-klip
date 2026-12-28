"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, MessageCircle, Send, X } from "lucide-react";
import type { ChatAction } from "@/lib/chat";
import { fetchGeminiUsage, sendChat } from "@/lib/api";
import { costUnknown, formatCount, formatIdr, formatSince, type GeminiUsage } from "@/lib/gemini-cost";

interface Message {
  role: "user" | "assistant";
  text: string;
  actions?: ChatAction[];
  error?: boolean;
}

function UsageStrip() {
  const [usage, setUsage] = useState<GeminiUsage | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const next = await fetchGeminiUsage();
        if (!active) return;
        if (!next.tokens || !next.bySource) throw new Error("jawaban tidak dikenal");
        setUsage(next);
        setFailed(false);
      } catch {
        if (active) setFailed(true);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 20_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const cost = !usage
    ? ""
    : costUnknown(usage)
      ? "harga belum diketahui"
      : `${formatIdr(usage.costIdr)} perkiraan`;

  return (
    <div className="border-b border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 dark:border-[#533B32] dark:bg-[#180F0C]" data-testid="gemini-usage">
      {!usage ? (
        <p className="text-xs leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
          {failed ? "Catatan token belum tersedia." : "Memuat pemakaian token..."}
        </p>
      ) : (
        <>
          <p className="text-xs font-semibold leading-snug text-[#3E2723] dark:text-[#F5ECE3]">
            Token terpakai {formatCount(usage.tokens.total)}
            <span className="font-normal text-[#6D4C41] dark:text-[#D7B48C]"> · biaya {cost}</span>
          </p>
          <p className="mt-0.5 text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
            {usage.startedAt ? `Tercatat sejak ${formatSince(usage.startedAt)}` : "Pencatatan belum mulai"}
            {` · hari ini ${formatCount(usage.today.tokens.total)} token`}
          </p>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="mt-0.5 text-[11px] font-semibold text-[#6D4C41] underline dark:text-[#D7B48C]"
          >
            {open ? "Sembunyikan rincian" : "Rincian sumber"}
          </button>
          {open && (
            <ul className="mt-1 space-y-1">
              {usage.bySource.map((row) => (
                <li key={row.source} className="text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                  {row.label}: {formatCount(row.tokens.total)} token
                  {row.calls > 0 && !costUnknown(row) ? ` · ${formatIdr(row.costIdr)} perkiraan` : ""}
                </li>
              ))}
              <li className="text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                Biaya ini perkiraan dari harga resmi Google. Sisa kredit tidak ditampilkan karena tidak bisa dibaca dari penyedia.
              </li>
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function ChatPanel({
  buildState,
  onActions,
}: {
  buildState: () => unknown;
  /** Membuka konfirmasi; mengembalikan catatan bila tidak ada yang bisa dijalankan. */
  onActions: (actions: ChatAction[]) => string | null;
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  // Balasan datang setelah await: pakai callback dari render terbaru, bukan yang lama.
  const onActionsRef = useRef(onActions);
  onActionsRef.current = onActions;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [messages, busy, open]);

  const run = (actions: ChatAction[]) => {
    const note = onActionsRef.current(actions);
    if (note) setMessages((m) => [...m, { role: "assistant", text: note }]);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    const history = messages.filter((m) => !m.error).map((m) => ({ role: m.role, text: m.text }));
    setMessages((m) => [...m, { role: "user", text }]);
    setInput("");
    setBusy(true);
    try {
      const res = await sendChat(text, history, buildState());
      setMessages((m) => [...m, { role: "assistant", text: res.reply, actions: res.actions }]);
      if (res.actions.length) run(res.actions);
    } catch (e) {
      setMessages((m) => [...m, { role: "assistant", text: e instanceof Error ? e.message : "Chat gagal.", error: true }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {open && (
        <div
          role="dialog"
          aria-label="Chat asisten Urus Klip"
          data-testid="chat-panel"
          className="fixed bottom-20 right-3 z-40 flex h-[32rem] max-h-[calc(100dvh-6rem)] w-[22rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-[#EADAC9] bg-white shadow-2xl dark:border-[#533B32] dark:bg-[#241713]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#EADAC9] px-3 py-2 dark:border-[#533B32]">
            <p className="text-sm font-bold">Asisten Gemini</p>
            <button type="button" aria-label="Tutup chat" onClick={() => setOpen(false)} className="rounded-lg p-1 hover:bg-[#F5ECE3] dark:hover:bg-[#3E2723]">
              <X className="h-4 w-4" />
            </button>
          </div>
          <UsageStrip />
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 text-sm" aria-live="polite">
            {messages.length === 0 && (
              <p className="text-xs leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                Tanya status job, klip, pemotongan, auto-posting, atau token. Contoh: “pilih klip 1 dan 2 lalu render rasio 1:1” atau “potong video ini per 2 menit”. Semua aksi menunggu konfirmasimu.
              </p>
            )}
            {messages.map((m, i) => (
              <div
                key={i}
                className={`w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 ${
                  m.role === "user"
                    ? "ml-auto bg-[#6D4C41] text-white"
                    : m.error
                      ? "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-200"
                      : "bg-[#F5ECE3] dark:bg-[#3E2723]"
                }`}
              >
                {m.text}
                {m.actions?.length ? (
                  <button type="button" onClick={() => run(m.actions as ChatAction[])} className="mt-1 block text-xs font-semibold underline">
                    Tinjau & jalankan {m.actions.length} aksi
                  </button>
                ) : null}
              </div>
            ))}
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            <div ref={endRef} />
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
            className="flex gap-2 border-t border-[#EADAC9] p-2 dark:border-[#533B32]"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={2000}
              aria-label="Pesan untuk asisten"
              placeholder="Tulis perintah..."
              className="min-w-0 flex-1 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 text-base outline-none focus:border-[#A66E43] sm:text-sm dark:border-[#533B32] dark:bg-[#180F0C]"
            />
            <button type="submit" aria-label="Kirim" disabled={busy || !input.trim()} className="rounded-xl bg-[#6D4C41] px-3 text-white disabled:opacity-50">
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
      <button
        type="button"
        data-testid="chat-fab"
        aria-label={open ? "Tutup chat" : "Buka chat asisten"}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="fixed bottom-4 right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-[#6D4C41] text-white shadow-lg hover:bg-[#3E2723]"
      >
        <MessageCircle className="h-5 w-5" />
      </button>
    </>
  );
}
