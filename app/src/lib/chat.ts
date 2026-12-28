import { clampRange, formatTime, isDriveUrl, parseTime, switchTitleFormat } from "./format";
import { normalizeClipSettings, syncGlobalRenderStyleToDrafts, type ClipDraft } from "./renderSync";
import type { ClipSettings, Highlight, Quality, SourceTab, TitleFormat } from "./types";

export type SettingsPatch = Partial<ClipSettings> & {
  targetDuration?: number;
  maxHighlights?: number;
  downloadQuality?: Quality;
  language?: string;
};

export interface ManyPagePrefill {
  clipId?: string;
  caption?: string;
  channelIds?: string[];
  postTime?: string;
}

export type ChatAction =
  | { type: "analyze"; start: boolean; url?: string; focusTopics?: string; targetDuration?: number }
  | { type: "select_clips"; clipIds: string[]; selected: boolean; exclusive?: boolean }
  | { type: "set_range"; clipId: string; startSec?: number; endSec?: number }
  | { type: "set_title"; clipId: string; title: string }
  | { type: "render"; clipIds: string[] }
  | { type: "update_settings"; settings: SettingsPatch }
  | ({ type: "prepare_manypage" } & ManyPagePrefill)
  | {
      type: "save_automation_rule";
      id?: string;
      name?: string;
      source?: string;
      channelId?: string;
      channelName?: string;
      times?: string[];
      clipsPerVideo?: number;
      focusTopics?: string;
      targetDuration?: number;
    }
  | { type: "set_automation_enabled"; id?: string; name?: string; enabled: boolean }
  | { type: "potong_analyze"; url: string }
  | { type: "potong_select_parts"; parts: number[] }
  | { type: "potong_split"; url?: string; minutesPerPart?: number; resolution?: string }
  | { type: "potong_set_settings"; minutesPerPart?: number; resolution?: string }
  | { type: "potong_prepare_manypage"; parts?: number[]; caption?: string };

export interface ChatSnapshot {
  highlights: Highlight[];
  drafts: Record<string, ClipDraft>;
  renderStyle: ClipSettings;
  musicIds: string[];
  canRender: boolean;
  maxDurationSec?: number;
}

export interface ChatPlan {
  drafts: Record<string, ClipDraft>;
  renderStyle: ClipSettings;
  form: {
    url?: string;
    tab?: Exclude<SourceTab, "upload">;
    focusTopics?: string;
    targetDuration?: number;
    maxHighlights?: number;
    downloadQuality?: Quality;
    language?: string;
  };
  startAnalyze: boolean;
  renderIds: string[] | null;
  manypage: ManyPagePrefill | null;
  automation: ChatAction[];
  potong: ChatAction[];
  lines: string[];
  skipped: string[];
}

/** Terjemahkan aksi chat menjadi perubahan state (murni, belum dijalankan). */
export function planChatActions(snap: ChatSnapshot, actions: ChatAction[]): ChatPlan {
  const plan: ChatPlan = {
    drafts: { ...snap.drafts },
    renderStyle: snap.renderStyle,
    form: {},
    startAnalyze: false,
    renderIds: null,
    manypage: null,
    automation: [],
    potong: [],
    lines: [],
    skipped: [],
  };
  const startsAnalyze = actions.some((a) => a.type === "analyze" && a.start);
  const titleOf = (id: string) => plan.drafts[id]?.title || snap.highlights.find((h) => h.id === id)?.title || id;
  const order = [
    "analyze",
    "update_settings",
    "select_clips",
    "set_range",
    "set_title",
    "render",
    "prepare_manypage",
    "save_automation_rule",
    "set_automation_enabled",
    "potong_analyze",
    "potong_set_settings",
    "potong_select_parts",
    "potong_split",
    "potong_prepare_manypage",
  ];

  for (const a of [...actions].sort((x, y) => order.indexOf(x.type) - order.indexOf(y.type))) {
    if (startsAnalyze && a.type !== "analyze" && a.type !== "update_settings") {
      plan.skipped.push("Aksi klip/render ditunda sampai analisis baru selesai.");
      continue;
    }
    if (a.type === "analyze") {
      if (a.url) {
        plan.form.url = a.url;
        plan.form.tab = isDriveUrl(a.url) ? "gdrive" : "youtube";
        plan.lines.push(`Isi link video: ${a.url}`);
      }
      if (a.focusTopics !== undefined) {
        plan.form.focusTopics = a.focusTopics;
        plan.lines.push(`Fokus topik: ${a.focusTopics || "(kosongkan)"}`);
      }
      if (a.targetDuration !== undefined) {
        plan.form.targetDuration = a.targetDuration;
        plan.lines.push(`Durasi target: ${a.targetDuration} detik`);
      }
      if (a.start) {
        plan.startAnalyze = true;
        plan.lines.push("Mulai analisis video");
      }
    } else if (a.type === "update_settings") {
      const { targetDuration, maxHighlights, downloadQuality, language, titleFormat, ...rest } = a.settings;
      if (targetDuration !== undefined) plan.form.targetDuration = targetDuration;
      if (maxHighlights !== undefined) plan.form.maxHighlights = maxHighlights;
      if (downloadQuality !== undefined) plan.form.downloadQuality = downloadQuality;
      if (language !== undefined) plan.form.language = language;
      if (rest.musicId && !snap.musicIds.includes(rest.musicId)) {
        delete rest.musicId;
        plan.skipped.push("Musik yang diminta tidak ada di daftar.");
      }
      let style = plan.renderStyle;
      if (titleFormat) style = switchTitleFormat(style, titleFormat as TitleFormat);
      plan.renderStyle = normalizeClipSettings({ ...style, ...rest });
      plan.drafts = syncGlobalRenderStyleToDrafts(plan.drafts, plan.renderStyle);
      const text = Object.entries(a.settings).map(([k, v]) => `${k}=${String(v)}`).join(", ");
      plan.lines.push(`Ubah pengaturan: ${text}`);
    } else if (a.type === "select_clips") {
      const known = a.clipIds.filter((id) => plan.drafts[id]);
      if (!known.length) {
        plan.skipped.push("Klip yang diminta tidak ditemukan.");
        continue;
      }
      if (a.exclusive && a.selected) {
        for (const id of Object.keys(plan.drafts)) plan.drafts[id] = { ...plan.drafts[id], selected: false };
      }
      for (const id of known) plan.drafts[id] = { ...plan.drafts[id], selected: a.selected };
      const verb = a.selected ? (a.exclusive ? "Pilih hanya" : "Pilih") : "Batalkan pilihan";
      plan.lines.push(`${verb}: ${known.map(titleOf).join("; ")}`);
    } else if (a.type === "set_range") {
      const d = plan.drafts[a.clipId];
      const h = snap.highlights.find((x) => x.id === a.clipId);
      if (!d || !h) {
        plan.skipped.push("Klip untuk ubah rentang tidak ditemukan.");
        continue;
      }
      const start = a.startSec ?? parseTime(d.startText) ?? h.startSec;
      const end = a.endSec ?? parseTime(d.endText) ?? h.endSec;
      if (end <= start) {
        plan.skipped.push("Rentang waktu tidak valid.");
        continue;
      }
      const r = clampRange(start, end, snap.maxDurationSec);
      plan.drafts[a.clipId] = { ...d, startText: formatTime(r.startSec), endText: formatTime(r.endSec) };
      plan.lines.push(`Rentang "${titleOf(a.clipId)}": ${formatTime(r.startSec)} – ${formatTime(r.endSec)}`);
    } else if (a.type === "set_title") {
      const d = plan.drafts[a.clipId];
      if (!d) {
        plan.skipped.push("Klip untuk ubah judul tidak ditemukan.");
        continue;
      }
      plan.drafts[a.clipId] = { ...d, title: a.title, titleEdited: true };
      plan.lines.push(`Ganti judul klip menjadi "${a.title}"`);
    } else if (a.type === "render") {
      const ids = (a.clipIds.length ? a.clipIds : Object.keys(plan.drafts).filter((id) => plan.drafts[id].selected)).filter(
        (id) => plan.drafts[id],
      );
      if (!snap.canRender || !ids.length) {
        plan.skipped.push("Render belum bisa: tidak ada job siap atau klip yang dipilih.");
        continue;
      }
      plan.renderIds = ids;
      plan.lines.push(`Render ${ids.length} klip: ${ids.map(titleOf).join("; ")}`);
    } else if (a.type === "prepare_manypage") {
      const { type: _type, ...prefill } = a;
      plan.manypage = prefill;
      plan.lines.push("Siapkan pengiriman ke ManyPage (belum membuat draft / jadwal)");
    } else if (a.type === "save_automation_rule") {
      plan.automation.push(a);
      const bits = [
        a.name ? `nama ${a.name}` : null,
        a.source ? `sumber ${a.source}` : null,
        a.channelName || a.channelId ? `tujuan ${a.channelName || a.channelId}` : null,
        a.times?.length ? `jam ${a.times.join(", ")} WIB` : null,
        a.clipsPerVideo ? `${a.clipsPerVideo} klip/video` : null,
        a.focusTopics !== undefined ? `fokus ${a.focusTopics || "(kosong)"}` : null,
        a.targetDuration ? `durasi ${a.targetDuration} dtk` : null,
      ].filter(Boolean);
      plan.lines.push(`${a.id ? "Ubah" : "Buat"} aturan auto-posting${bits.length ? `: ${bits.join(" · ")}` : ""}. Aturan baru tetap nonaktif.`);
    } else if (a.type === "set_automation_enabled") {
      plan.automation.push(a);
      plan.lines.push(`${a.enabled ? "Aktifkan" : "Jeda"} aturan auto-posting ${a.name || a.id || ""}`.trim());
    } else if (a.type === "potong_analyze") {
      plan.potong.push(a);
      plan.lines.push(`Muat video untuk dipotong: ${a.url}`);
    } else if (a.type === "potong_select_parts") {
      plan.potong.push(a);
      plan.lines.push(`Pilih part ${a.parts.join(", ")}`);
    } else if (a.type === "potong_set_settings") {
      plan.potong.push(a);
      const bits = [a.minutesPerPart ? `${a.minutesPerPart} menit per part` : null, a.resolution ? `resolusi ${a.resolution}` : null].filter(Boolean);
      plan.lines.push(`Ubah pengaturan potong${bits.length ? `: ${bits.join(", ")}` : ""}`);
    } else if (a.type === "potong_split") {
      plan.potong.push(a);
      plan.lines.push(`Potong video${a.url ? ` ${a.url}` : ""}`);
    } else if (a.type === "potong_prepare_manypage") {
      plan.potong.push(a);
      plan.lines.push(a.parts?.length ? `Siapkan kirim ManyPage untuk part ${a.parts.join(", ")} (belum membuat draft / jadwal)` : "Siapkan kirim ManyPage untuk part terpilih (belum membuat draft / jadwal)");
    }
  }
  return plan;
}
