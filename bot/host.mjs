/**
 * Host bot: sinkron konfigurasi dari worker, long polling Telegram, cache token terenkripsi.
 */
import fs from "node:fs";
import path from "node:path";
import { TRANSIT_PURPOSE, deriveKey, open, scrubToken } from "./secure.mjs";
import { createTelegram } from "./telegram.mjs";
import { createStore } from "./store.mjs";
import { createAllowList, createBotFlow } from "./flow.mjs";

export function createHost({ worker, secret, dataDir, hostName = "VPS", dryRun = false, telegram = createTelegram, flowOptions = {}, pollSeconds = 25, syncMs = 10_000 }) {
  const cachePath = path.join(dataDir, "config-cache.json");
  const store = createStore(dataDir);
  const allow = createAllowList(worker);
  const state = { bot: null, version: null, lastSyncAt: null, lastPollAt: null, lastError: null, stopped: false };
  let cfg = null;

  function stopBot() {
    if (!state.bot) return;
    state.bot.abort.abort();
    state.bot.flow.stop();
    state.bot = null;
  }

  /** Terapkan konfigurasi: ganti/matikan bot bila token berubah, perbarui daftar izin. */
  function apply(next) {
    cfg = next;
    allow.update(next.users);
    state.version = next.version;
    if (!next.connected || !next.token) return stopBot();
    const token = open(next.token, deriveKey(secret, TRANSIT_PURPOSE));
    if (state.bot?.token === token) return;
    stopBot();
    store.useBot(next.botId);
    const tg = telegram({ token });
    const flow = createBotFlow({ tg, worker, store, allow, dryRun, ...flowOptions });
    state.bot = { token, tg, flow, abort: new AbortController(), ready: false, username: next.botUsername };
  }

  function loadCache() {
    try {
      apply(JSON.parse(fs.readFileSync(cachePath, "utf-8")));
    } catch (err) {
      if (err.code !== "ENOENT") state.lastError = "Cache konfigurasi tidak bisa dibaca.";
    }
  }

  async function sync() {
    try {
      const sessions = store.all().filter((s) => s.jobId).sort((a, b) => b.createdAt - a.createdAt);
      const next = await worker.config({
        hostName,
        mode: "polling",
        lastError: state.lastError,
        lastJob: sessions[0] ? `${sessions[0].jobId} (${sessions[0].stage})` : "",
      });
      const changed = next.version !== cfg?.version || Boolean(next.connected) !== Boolean(state.bot);
      apply(next);
      state.lastSyncAt = new Date().toISOString();
      if (changed) {
        fs.mkdirSync(dataDir, { recursive: true });
        if (next.connected) {
          fs.writeFileSync(`${cachePath}.tmp`, JSON.stringify(next), { encoding: "utf-8", mode: 0o600 });
          fs.renameSync(`${cachePath}.tmp`, cachePath);
        } else fs.rmSync(cachePath, { force: true });
      }
    } catch (err) {
      state.lastError = scrubToken(err.message);
    }
  }

  /** Satu putaran getUpdates. */
  async function pollOnce() {
    const bot = state.bot;
    if (!bot) return false;
    if (!bot.ready) {
      await bot.tg.call("deleteWebhook", { drop_pending_updates: false });
      bot.ready = true;
      bot.flow.resume();
    }
    const updates = await bot.tg.call(
      "getUpdates",
      { offset: store.data().offset, timeout: pollSeconds, allowed_updates: ["message", "callback_query"] },
      { timeoutMs: (pollSeconds + 15) * 1000, signal: bot.abort.signal },
    );
    for (const update of updates) {
      if (state.bot !== bot) return true;
      // Offset disimpan dulu: update yang gagal tidak diproses berulang.
      store.data().offset = update.update_id + 1;
      store.save();
      await bot.flow.handleUpdate(update);
    }
    state.lastPollAt = new Date().toISOString();
    state.lastError = null;
    return true;
  }

  async function run() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    loadCache();
    await sync();
    const syncLoop = (async () => {
      while (!state.stopped) {
        await sleep(syncMs);
        await sync();
      }
    })();
    while (!state.stopped) {
      try {
        if (!(await pollOnce())) await sleep(2000);
      } catch (err) {
        if (!state.bot?.abort.signal.aborted) state.lastError = scrubToken(err.message);
        await sleep(5000);
      }
    }
    await syncLoop;
  }

  function health() {
    return {
      ok: true,
      mode: "polling",
      connected: Boolean(state.bot),
      botUsername: state.bot?.username || null,
      allowedUsers: allow.size(),
      lastSyncAt: state.lastSyncAt,
      lastPollAt: state.lastPollAt,
      lastError: state.lastError,
    };
  }

  return { run, sync, pollOnce, loadCache, health, store, flow: () => state.bot?.flow || null, stop: () => ((state.stopped = true), stopBot()) };
}
