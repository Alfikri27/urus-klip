"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchGeminiUsage, fetchOwnerSession, saveGeminiBilling } from "@/lib/api";
import {
  USAGE_REFRESH_EVENT,
  actualCostIdr,
  billingStatusLabel,
  costUnknown,
  formatCount,
  formatIdr,
  formatSince,
  type GeminiBillingStatus,
  type GeminiUsage,
} from "@/lib/gemini-cost";
import type { ConfirmDialogConfig } from "@/lib/types";

const STATUS_OPTS: Array<{ id: GeminiBillingStatus; label: string }> = [
  { id: "gratis", label: "Gratis" },
  { id: "berbayar", label: "Berbayar" },
  { id: "belum", label: "Belum diverifikasi" },
];

export function GeminiUsageStrip({
  testId,
  requestConfirm,
}: {
  testId: string;
  requestConfirm?: (c: ConfirmDialogConfig) => void;
}) {
  const [usage, setUsage] = useState<GeminiUsage | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [loggedIn, setLoggedIn] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await fetchGeminiUsage();
      if (!next.tokens || !next.bySource) throw new Error("jawaban tidak dikenal");
      setUsage(next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const tick = () => {
      if (!active) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void load();
    };
    tick();
    const timer = window.setInterval(tick, 15_000);
    const onVis = () => {
      if (document.visibilityState === "visible") tick();
    };
    const onUsage = () => tick();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener(USAGE_REFRESH_EVENT, onUsage);
    fetchOwnerSession()
      .then((s) => {
        if (active) setLoggedIn(Boolean(s.loggedIn));
      })
      .catch(() => {
        if (active) setLoggedIn(false);
      });
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener(USAGE_REFRESH_EVENT, onUsage);
    };
  }, [load]);

  const changeStatus = (status: GeminiBillingStatus) => {
    if (!requestConfirm || !usage) return;
    const label = STATUS_OPTS.find((row) => row.id === status)?.label || status;
    requestConfirm({
      title: `Ubah status API Gemini menjadi ${label}?`,
      message: `Status saat ini: ${billingStatusLabel(usage.billing?.status)}. Perubahan ini hanya mencatat keputusan pemilik. Aplikasi tidak menebak status dari respons generate Gemini.`,
      confirmLabel: `Ya, ${label}`,
      onConfirm: async () => {
        const next = await saveGeminiBilling(status);
        setUsage(next);
      },
    });
  };

  const status = usage?.billing?.status;
  const billed = usage ? actualCostIdr(usage) : 0;
  const estimate = usage ? usage.estimateCostIdr ?? usage.costIdr : 0;

  return (
    <div
      className="rounded-2xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2 dark:border-[#533B32] dark:bg-[#180F0C]"
      data-testid={testId}
    >
      {!usage ? (
        <p className="break-words text-xs leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
          {failed ? "Catatan token belum tersedia." : "Memuat pemakaian token..."}
        </p>
      ) : (
        <>
          <p className="break-words text-xs font-semibold leading-snug text-[#3E2723] dark:text-[#F5ECE3]">
            Token terpakai {formatCount(usage.tokens.total)}
          </p>
          <p className="mt-0.5 break-words text-xs leading-snug text-[#3E2723] dark:text-[#F5ECE3]">
            Biaya {formatIdr(billed)}
            {status === "gratis" ? " · sebenarnya" : status === "berbayar" ? " · perkiraan dari tarif tersimpan" : ""}
          </p>
          <p className="mt-0.5 break-words text-xs font-semibold leading-snug text-[#3E2723] dark:text-[#F5ECE3]">
            {usage.billing?.label || billingStatusLabel(status)}
          </p>
          {status === "gratis" && (
            <p className="mt-0.5 break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
              Perkiraan setara tarif berbayar {costUnknown(usage) ? "harga belum diketahui" : formatIdr(estimate)} · hanya perkiraan
            </p>
          )}
          <p className="mt-0.5 break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
            {usage.updatedAt ? `Diperbarui ${formatSince(usage.updatedAt)}` : "Pencatatan belum mulai"}
            {` · hari ini ${formatCount(usage.today.tokens.total)} token`}
          </p>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            data-testid={`${testId}-detail-toggle`}
            className="mt-1 text-[11px] font-semibold text-[#6D4C41] underline dark:text-[#D7B48C]"
          >
            {open ? "Sembunyikan rincian" : "Info detail"}
          </button>
          {open && (
            <div className="mt-1 space-y-1" data-testid={`${testId}-detail`}>
              <p className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                Token input {formatCount(usage.tokens.prompt)} · output {formatCount(usage.tokens.candidates + usage.tokens.thoughts)}
                {usage.tokens.cached ? ` · cache ${formatCount(usage.tokens.cached)}` : ""}
              </p>
              <p className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                Hari ini {formatCount(usage.today.tokens.total)} token · total {formatCount(usage.tokens.total)} token
              </p>
              {(usage.byModel || []).map((row) => (
                <p key={row.model} className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                  Model {row.model}
                  {row.pricedAs && row.pricedAs !== row.model ? ` (tarif ${row.pricedAs})` : ""}: {formatCount(row.tokens.total)} token
                </p>
              ))}
              {usage.bySource.map((row) => (
                <p key={row.source} className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                  {row.label}: {formatCount(row.tokens.total)} token
                  {row.calls > 0 ? ` · input ${formatCount(row.tokens.prompt)} · output ${formatCount(row.tokens.candidates + row.tokens.thoughts)}` : ""}
                </p>
              ))}
              {(usage.pricing.rates || []).map((row) => (
                <p key={row.model} className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                  Tarif {row.model}: input ${row.input} · output ${row.output} · cache ${row.cached} per 1 juta token
                </p>
              ))}
              <p className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                Tarif dicek {usage.pricing.checked ? formatSince(usage.pricing.checked) : "belum"}
                {usage.pricing.fetchedAt ? ` · disegarkan ${formatSince(usage.pricing.fetchedAt)}` : ""}
              </p>
              <p className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                Status terakhir diverifikasi {usage.billing?.verifiedAt ? formatSince(usage.billing.verifiedAt) : "belum"}
                {usage.billing?.verifiedNote ? ` · ${usage.billing.verifiedNote}` : ""}
              </p>
              {(usage.pricing.changes || []).length > 0 && (
                <div className="space-y-1">
                  <p className="break-words text-[11px] font-semibold leading-snug text-[#3E2723] dark:text-[#F5ECE3]">Perubahan tarif</p>
                  {(usage.pricing.changes || []).slice(-8).map((row, i) => (
                    <p key={`${row.at}-${row.model}-${row.field}-${i}`} className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">
                      {formatSince(row.at)} · {row.model} · {row.field} {row.old} → {row.new}
                    </p>
                  ))}
                </div>
              )}
              <p className="break-words text-[11px] leading-snug text-[#6D4C41] dark:text-[#D7B48C]">{usage.pricing.note}</p>
              {loggedIn && requestConfirm && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {STATUS_OPTS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`${testId}-status-${opt.id}`}
                      onClick={() => changeStatus(opt.id)}
                      className="rounded-full border border-[#EADAC9] px-2 py-1 text-[11px] font-semibold text-[#3E2723] dark:border-[#533B32] dark:text-[#F5ECE3]"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
