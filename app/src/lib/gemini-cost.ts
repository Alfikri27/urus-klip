export interface UsageSum {
  calls: number;
  tokens: { prompt: number; cached: number; candidates: number; thoughts: number; total: number };
  costUsd: number;
  costIdr: number;
  unknownPriceCalls: number;
}

export interface GeminiUsage extends UsageSum {
  ok: boolean;
  error?: string;
  startedAt: string | null;
  updatedAt: string | null;
  today: UsageSum;
  bySource: Array<UsageSum & { source: "chat" | "analisis" | "auto-posting"; label: string }>;
  pricing: { usdIdr: number; checked: string; note: string };
  remainingCredit: null;
}

const number = (value: number, digits: number) =>
  new Intl.NumberFormat("id-ID", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);

export function formatIdr(value: number): string {
  if (!(value > 0)) return "Rp0";
  if (value < 0.01) return "< Rp0,01";
  return `Rp${number(value, value < 100 ? 2 : 0)}`;
}

export function formatUsd(value: number): string {
  if (!(value > 0)) return "$0";
  if (value < 0.0001) return "< $0,0001";
  return `$${number(value, value < 1 ? 4 : 2)}`;
}

export const costUnknown = (sum: UsageSum) => sum.calls > 0 && sum.unknownPriceCalls === sum.calls;

export const formatCount = (value: number) => number(value, 0);

export function formatSince(iso: string): string {
  const parts = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const part = (type: string) => parts.find((p) => p.type === type)?.value || "";
  return `${part("day")} ${part("month")} ${part("hour")}:${part("minute")} WIB`;
}
