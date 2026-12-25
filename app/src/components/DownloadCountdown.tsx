"use client";

import { useEffect, useState } from "react";
import { Hourglass } from "lucide-react";
import { buildCountdownView, computeClockSkewMs, remainingMs } from "@/lib/countdown";
import type { DownloadState } from "@/lib/types";

interface Props {
  state: DownloadState | null | undefined;
  deadlineAt: string | null | undefined;
  serverTime: string | null | undefined;
}

/** Urus Klip â€” hitung mundur unduh (MM:SS) bertema cokelat, sinkron dengan jam server. */
export function DownloadCountdown({ state, deadlineAt, serverTime }: Props) {
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setSkew(computeClockSkewMs(serverTime, Date.now()));
    setNow(Date.now());
  }, [serverTime, deadlineAt]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const remaining = remainingMs(deadlineAt, skew, now);
  const view = buildCountdownView(state, remaining);
  const urgent = view.showTimer && remaining !== null && remaining <= 10000;

  return (
    <div
      role="timer"
      aria-live="off"
      data-testid="download-countdown"
      className={`mt-3 flex w-full min-w-0 items-start gap-3 rounded-2xl border px-3 py-2.5 ${
        urgent
          ? "border-[#C0712B] bg-[#FFF1E3] dark:border-[#C0712B] dark:bg-[#3A2314]"
          : "border-[#D7B48C] bg-[#F5ECE3] dark:border-[#533B32] dark:bg-[#2C1B15]"
      }`}
    >
      <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#6D4C41] text-white">
        <Hourglass className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-bold leading-snug text-[#3E2723] dark:text-[#F5ECE3]">
          Urus Klip Â· {view.title}
        </p>
        <p className="mt-0.5 break-words text-xs leading-relaxed text-[#6D4C41] dark:text-[#D7B48C]">{view.detail}</p>
      </div>
    </div>
  );
}
