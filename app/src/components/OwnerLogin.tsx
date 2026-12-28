"use client";

import { useEffect, useState } from "react";
import { Loader2, Moon, Sun } from "lucide-react";

const THEME_KEY = "urus-klip-theme";
const field =
  "w-full min-w-0 rounded-xl border border-[#EADAC9] bg-[#FBF8F4] px-3 py-2.5 text-sm outline-none transition focus:border-[#A66E43] focus:ring-2 focus:ring-[#C69763]/30 dark:border-[#533B32] dark:bg-[#180F0C]";

export function OwnerLogin() {
  const [dark, setDark] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
    fetch("/api/owner/session", { credentials: "include", cache: "no-store" })
      .then((res) => res.json())
      .then((data: { configured?: boolean }) => setConfigured(Boolean(data?.configured)))
      .catch(() => setConfigured(false));
  }, []);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem(THEME_KEY, next ? "dark" : "light");
    } catch {
      // penyimpanan tema opsional
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/owner/session", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data || data.ok === false) {
        setError(data?.error || `Login gagal (HTTP ${res.status}).`);
        return;
      }
      setPassword("");
      window.location.assign("/");
    } catch {
      setError("Tidak bisa menghubungi server. Coba lagi.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative mx-auto flex min-h-dvh w-full max-w-6xl flex-col overflow-x-hidden px-3 py-6 sm:px-6">
      <div className="flex justify-end">
        <button
          type="button"
          aria-label={dark ? "Mode terang" : "Mode gelap"}
          onClick={toggleTheme}
          className="rounded-full border border-[#EADAC9] p-2 hover:bg-[#F5ECE3] dark:border-[#533B32] dark:hover:bg-[#3E2723]"
        >
          {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </div>
      <div className="flex flex-1 items-center justify-center py-6">
        <section
          data-testid="owner-login"
          className="w-full max-w-md rounded-2xl border border-[#EADAC9] bg-white p-5 shadow-sm sm:p-6 dark:border-[#3E2723] dark:bg-[#241713]"
        >
          <div className="flex min-w-0 items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-mark.png" alt="Logo Urus Klip" className="h-12 w-12 shrink-0 rounded-xl object-contain" />
            <div className="min-w-0">
              <h1 className="truncate text-xl font-bold leading-tight">Urus Klip</h1>
              <p className="truncate text-xs text-[#6D4C41] dark:text-[#D7B48C]">Masuk sebagai pemilik</p>
            </div>
          </div>
          <p className="mt-4 text-sm leading-relaxed text-[#6D4C41] dark:text-[#D7B48C]">
            Aplikasi ini tertutup. Login sekali untuk memakai semua fitur.
          </p>
          {configured === false && (
            <p role="status" className="mt-3 break-words text-sm text-amber-800 dark:text-amber-300">
              Login pemilik belum dikonfigurasi di server.
            </p>
          )}
          <form onSubmit={submit} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
              Email
              <input
                type="email"
                required
                autoComplete="username"
                aria-label="Email pemilik"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={`${field} mt-1.5`}
              />
            </label>
            <label className="block text-xs font-semibold uppercase tracking-wide text-[#6D4C41] dark:text-[#D7B48C]">
              Password
              <input
                type="password"
                required
                autoComplete="current-password"
                aria-label="Password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={`${field} mt-1.5`}
              />
            </label>
            {error && (
              <p role="alert" className="break-words text-sm text-red-700 dark:text-red-300">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={busy || configured === false}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#6D4C41] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#3E2723] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Masuk
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
