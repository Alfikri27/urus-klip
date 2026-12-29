/** Akses bertipe ke daftar pilihan bersama (dipakai juga oleh worker, bot Telegram, dan MCP). */
import spec from "../shared/clip-options.json";

export interface OptionField {
  key: string;
  label: string;
  type: string;
  choices?: { value: string; label: string }[];
  min?: number;
  max?: number;
  quick?: number[];
}

const ALL = [...spec.clip, ...spec.potong] as unknown as OptionField[];

export function optionField(key: string): OptionField {
  const found = ALL.find((f) => f.key === key);
  if (!found) throw new Error(`Pilihan ${key} tidak ada di clip-options.json`);
  return found;
}

export const choicesOf = <T extends string = string>(key: string) => optionField(key).choices as { value: T; label: string }[];
export const quickOf = (key: string) => optionField(key).quick as number[];
export const rangeOf = (key: string) => ({ min: optionField(key).min as number, max: optionField(key).max as number });
/** Preset warna dalam bentuk yang dipakai bulatan warna di web. */
export const colorsOf = (key: string) => choicesOf(key).map((c) => ({ label: c.label, hex: c.value }));
