"use client";

import { useState } from "react";
import { Film, Layers, Scissors } from "lucide-react";
import { formatPotongTime, planSegments } from "@/lib/potong-segments";

const BAR_SHADES = ["bg-[#A66E43]", "bg-[#8B5A35]", "bg-[#C48B5C]", "bg-[#6D4C41]", "bg-[#B67E52]"];

export function SegmentPreview({ durationSec, segmentSeconds }: { durationSec: number; segmentSeconds: number }) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const parts = planSegments(durationSec, segmentSeconds);
  if (durationSec <= 0 || parts.length === 0) return null;
  const lastPart = parts[parts.length - 1];
  const activePart = hoveredIndex ? parts.find((p) => p.index === hoveredIndex) : null;
  const barParts = parts.length <= 60 ? parts : null;

  return (
    <div className="rounded-2xl border border-[#EADAC9] bg-[#F5ECE3]/75 p-4 dark:border-[#3F2C24] dark:bg-[#1E1410]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#A66E43]/15 text-[#A66E43]">
            <Layers className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold">Timeline & Pratinjau Part Otomatis</h3>
            <p className="text-xs text-[#6D4C41] dark:text-[#D7B48C]">
              Total <span className="font-bold">{parts.length} Part</span> · FULL sampai detik terakhir ({formatPotongTime(durationSec)})
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-[#6D4C41] ring-1 ring-[#D7B48C]/60 dark:bg-[#2B1D17] dark:text-[#D7B48C]">
          <Scissors className="h-3 w-3 text-[#A66E43]" />
          {lastPart.isRemainder ? `Part terakhir (${formatPotongTime(lastPart.durationSec)}) tetap masuk` : `Semua part pas ${formatPotongTime(segmentSeconds)}`}
        </span>
      </div>
      <div className="mt-3.5">
        <div className="flex h-8 w-full overflow-hidden rounded-xl border border-[#D7B48C]/60 bg-white p-1 dark:border-[#4A352C] dark:bg-[#2B1D17]">
          {barParts ? (
            <div className="flex h-full w-full gap-0.5">
              {barParts.map((part, idx) => (
                <button
                  key={part.index}
                  type="button"
                  onMouseEnter={() => setHoveredIndex(part.index)}
                  onMouseLeave={() => setHoveredIndex(null)}
                  style={{ width: `${Math.max((part.durationSec / Math.max(durationSec, 1)) * 100, 1.2)}%` }}
                  title={`${part.fullLabel} (${part.rangeFormatted})`}
                  aria-label={`${part.fullLabel} (${part.rangeFormatted})`}
                  className={`relative h-full min-w-[4px] rounded-md ${BAR_SHADES[idx % BAR_SHADES.length]} ${hoveredIndex === part.index ? "ring-2 ring-[#3E2723]" : "opacity-90"}`}
                />
              ))}
            </div>
          ) : (
            <div className="flex h-full w-full items-center justify-between rounded-md bg-gradient-to-r from-[#6D4C41] via-[#A66E43] to-[#C48B5C] px-3 text-[11px] font-semibold text-white">
              <span>Part 1 (00:00)</span>
              <span>{parts.length} segmen penuh</span>
              <span>Part {parts.length}</span>
            </div>
          )}
        </div>
        <p className="mt-1.5 break-words text-center text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
          {activePart ? `${activePart.fullLabel} (${activePart.rangeFormatted})` : "Arahkan ke segmen untuk melihat detail"}
        </p>
      </div>
      <div className="mt-3 max-h-56 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {parts.map((part) => (
            <div key={part.index} className="flex items-center justify-between gap-2 rounded-xl border border-[#EADAC9] bg-white/85 px-3 py-2 text-xs dark:border-[#3A2820] dark:bg-[#261914]">
              <div className="min-w-0">
                <p className="break-words font-semibold">{part.fullLabel}</p>
                <p className="text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">{part.rangeFormatted}</p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-[#6D4C41] dark:text-[#D7B48C]">
                <Film className="h-3 w-3 opacity-70" />
                {formatPotongTime(part.durationSec)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
