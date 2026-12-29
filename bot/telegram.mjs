/** Klien Bot API kecil. Token tidak pernah ikut di pesan error. */
import fs from "node:fs";
import { scrubToken } from "./secure.mjs";

const RETRYABLE_METHODS = new Set(["editMessageText", "sendMessage", "answerCallbackQuery", "deleteMessage", "deleteWebhook", "getUpdates"]);

export function createTelegram({ token, apiBase = "https://api.telegram.org", fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  async function send(method, makeBody, { timeoutMs = 30_000, signal, retryNetwork = RETRYABLE_METHODS.has(method), maxNetworkRetries = 2 } = {}) {
    let netAttempts = 0;
    for (let attempt = 0; ; attempt++) {
      let data;
      try {
        const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
        const res = await fetchImpl(`${apiBase}/bot${token}/${method}`, { method: "POST", ...makeBody(), signal: AbortSignal.any(signals) });
        data = await res.json();
      } catch (err) {
        if (retryNetwork && !signal?.aborted && netAttempts < maxNetworkRetries) {
          netAttempts += 1;
          await sleep(400 * netAttempts * netAttempts);
          continue;
        }
        throw new Error(`Telegram ${method} gagal: ${scrubToken(err?.name || "jaringan")}`);
      }
      if (data?.ok) return data.result;
      const wait = Number(data?.parameters?.retry_after) || 0;
      if (data?.error_code === 429 && wait && wait <= 60 && attempt < 3) {
        await sleep(wait * 1000);
        continue;
      }
      throw Object.assign(new Error(`Telegram ${method}: ${scrubToken(data?.description || "ditolak")}`), { code: data?.error_code });
    }
  }

  const call = (method, payload = {}, opts) =>
    send(method, () => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }), opts);

  /** Unggah video (multipart); protect_content selalu aktif. */
  async function sendVideo({ chatId, filePath, fileName, caption }) {
    const blob = await fs.openAsBlob(filePath, { type: "video/mp4" });
    return send(
      "sendVideo",
      () => {
        const form = new FormData();
        form.set("chat_id", String(chatId));
        form.set("caption", String(caption || "").slice(0, 1024));
        form.set("supports_streaming", "true");
        form.set("protect_content", "true");
        form.set("video", blob, fileName);
        return { body: form };
      },
      { timeoutMs: 5 * 60_000 },
    );
  }

  return { call, sendVideo };
}
