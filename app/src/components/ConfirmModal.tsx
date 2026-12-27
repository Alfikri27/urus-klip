"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";
import type { ConfirmDialogConfig } from "@/lib/types";

export function ConfirmModal({ config, onClose }: { config: ConfirmDialogConfig | null; onClose: () => void }) {
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!config) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [config, submitting, onClose]);

  if (!config) return null;
  const danger = config.tone === "danger";

  const handleConfirm = async () => {
    try {
      setSubmitting(true);
      await config.onConfirm();
      onClose();
    } catch {
      // error ditampilkan oleh pemanggil
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/55 p-3 backdrop-blur-sm sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      onClick={() => !submitting && onClose()}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#EADAC9] bg-white p-5 shadow-2xl dark:border-[#533B32] dark:bg-[#241713]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
              danger ? "bg-red-100 text-red-600 dark:bg-red-950/60 dark:text-red-300" : "bg-[#F5ECE3] text-[#6D4C41] dark:bg-[#3E2723] dark:text-[#D7B48C]"
            }`}
          >
            {danger ? <AlertTriangle className="h-5 w-5" /> : <CheckCircle2 className="h-5 w-5" />}
          </div>
          <div className="min-w-0 flex-1">
            <h3 id="confirm-title" className="text-base font-semibold text-[#3E2723] dark:text-[#FBF8F4]">
              {config.title}
            </h3>
            <p className="mt-1 max-h-[45vh] overflow-y-auto whitespace-pre-line break-words text-sm leading-relaxed text-[#6D4C41] dark:text-[#D7B48C]">{config.message}</p>
          </div>
          <button
            type="button"
            aria-label="Tutup"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-1 text-[#6D4C41] hover:bg-[#F5ECE3] dark:text-[#D7B48C] dark:hover:bg-[#3E2723]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-xl border border-[#EADAC9] px-4 py-2.5 text-sm font-medium text-[#3E2723] hover:bg-[#F5ECE3] disabled:opacity-60 dark:border-[#533B32] dark:text-[#FBF8F4] dark:hover:bg-[#3E2723]"
          >
            {config.cancelLabel || "Batal"}
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={submitting}
            data-testid="confirm-ok"
            className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-sm disabled:opacity-60 ${
              danger ? "bg-red-600 hover:bg-red-700" : "bg-[#6D4C41] hover:bg-[#3E2723]"
            }`}
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {config.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
