import type { ManyPageChannel } from "./types";

/**
 * Pengelompokan "Folder / grup" akun tujuan di sisi aplikasi.
 * ManyPage tidak punya field folder, jadi grup dibaca dari nama akun.
 * Field tambahan bersifat opsional dan hanya dipakai sebagai pelengkap.
 */
export type GroupableChannel = ManyPageChannel & {
  username?: string | null;
  folder?: string | { name?: string | null } | null;
  group?: string | { name?: string | null } | null;
  account?: { id?: string; name?: string | null } | null;
};

export const ALL_GROUPS = "all";
export const ALL_PLATFORMS = "all";
export const OTHER_GROUP = "Lainnya";

export const PLATFORM_FILTERS = [
  { key: ALL_PLATFORMS, label: "Semua" },
  { key: "threads", label: "Threads" },
  { key: "facebook", label: "Facebook" },
  { key: "youtube", label: "YouTube" },
  { key: "tiktok", label: "TikTok" },
  { key: "instagram", label: "Instagram" },
] as const;

export interface ChannelFilter {
  group: string;
  platform: string;
  query: string;
}

export const EMPTY_CHANNEL_FILTER: ChannelFilter = { group: ALL_GROUPS, platform: ALL_PLATFORMS, query: "" };

const SSC_PATTERN = /clip[\s_-]*ssc[\s_-]*(\d+)/i;

const textOf = (value: GroupableChannel["folder"]) => (typeof value === "string" ? value : value?.name);

export function channelGroup(channel: GroupableChannel): string {
  // Urutan penting: nama dan username dulu, field tambahan hanya bila keduanya tidak cocok.
  const candidates = [channel.name, channel.username, textOf(channel.folder), textOf(channel.group), channel.account?.name];
  for (const candidate of candidates) {
    const match = candidate ? SSC_PATTERN.exec(candidate) : null;
    if (match) return `SSC ${Number(match[1])}`;
  }
  return OTHER_GROUP;
}

export function compareGroups(a: string, b: string): number {
  if (a === b) return 0;
  if (a === OTHER_GROUP) return 1;
  if (b === OTHER_GROUP) return -1;
  return a.localeCompare(b, "id", { numeric: true });
}

export function listChannelGroups(channels: GroupableChannel[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const channel of channels) {
    const name = channelGroup(channel);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => compareGroups(a.name, b.name));
}

const squash = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, "");

/** Akun yang lolos filter, urut per grup lalu nama. */
export function filterChannels<T extends GroupableChannel>(channels: T[], filter: ChannelFilter): T[] {
  const query = squash(filter.query);
  return channels
    .filter(
      (channel) =>
        (filter.group === ALL_GROUPS || channelGroup(channel) === filter.group) &&
        (filter.platform === ALL_PLATFORMS || channel.platformType.toLowerCase() === filter.platform) &&
        (!query || [channel.name, channel.username].some((value) => value && squash(value).includes(query))),
    )
    .sort(
      (a, b) =>
        compareGroups(channelGroup(a), channelGroup(b)) ||
        a.name.localeCompare(b.name, "id", { numeric: true }) ||
        a.platformType.localeCompare(b.platformType),
    );
}

/**
 * Isi dropdown akun tujuan. Akun terpilih yang tersaring keluar dikembalikan
 * terpisah supaya tetap tampil dan tidak hilang saat filter berubah.
 */
export function channelOptions<T extends GroupableChannel>(channels: T[], filter: ChannelFilter, selectedId: string) {
  const matches = filterChannels(channels, filter);
  const selected = channels.find((channel) => channel.id === selectedId) || null;
  const pinned = selected && !matches.some((channel) => channel.id === selected.id) ? selected : null;
  const groups: { name: string; channels: T[] }[] = [];
  for (const channel of matches) {
    const name = channelGroup(channel);
    const last = groups[groups.length - 1];
    if (last?.name === name) last.channels.push(channel);
    else groups.push({ name, channels: [channel] });
  }
  return { matches, groups, selected, pinned };
}
