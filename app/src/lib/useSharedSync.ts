"use client";

/** Kirim perubahan form ke server (hanya kunci yang berubah), ditunda sebentar agar tidak bertubi-tubi. */
import { useEffect, useRef } from "react";
import { changedKeys, saveSharedPatch } from "./server-settings";

export function useSharedSync(values: Record<string, unknown>, ready: boolean, delayMs = 800) {
  const baseline = useRef<Record<string, unknown> | null>(null);
  const pending = useRef<Record<string, unknown>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const serialized = JSON.stringify(values);

  useEffect(() => {
    if (!ready) return;
    const next = JSON.parse(serialized) as Record<string, unknown>;
    // Keadaan setelah pemuatan awal jadi patokan: memuat halaman saja tidak menimpa server.
    if (!baseline.current) {
      baseline.current = next;
      return;
    }
    const diff = changedKeys(baseline.current, next);
    baseline.current = next;
    if (!Object.keys(diff).length) return;
    Object.assign(pending.current, diff);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const patch = pending.current;
      pending.current = {};
      void saveSharedPatch(patch);
    }, delayMs);
  }, [serialized, ready, delayMs]);
}
