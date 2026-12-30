/** Ketahanan bot terhadap worker/tunnel yang terputus sementara. Waktu disimulasikan penuh. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBotFlow } from "../bot/flow.mjs";
import { createStore } from "../bot/store.mjs";
import { createWorkerClient, isTransientStatus } from "../bot/worker-client.mjs";

const MIN = 60_000;
const YT = "https://youtu.be/dQw4w9WgXcQ";
const USER = { id: 111, username: "pemilik" };
const WAIT_RE = /Koneksi ke worker terputus, menunggu tersambung lagi\.\.\./;
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status });
const down530 = () => new Response("error code: 1033", { status: 530 });
const networkError = () => {
  throw new TypeError("fetch failed");
};

/** Worker tiruan di balik klien asli. `world.fault(route, method)` boleh mengganti jawaban. */
function makeWorld(t, { renderMs = 7 * MIN } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uk-res-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const world = { clock: 0, sleeps: [], calls: [], messages: [], videos: [], starts: [], cancels: 0, fault: () => null, onSleep: null, editFails: false, sendVideoError: () => null };
  const clips = [1, 2, 3].map((n) => ({ id: `c${n}`, caption: `Momen ${n}` }));
  let startedAt = 0;
  world.jobView = () => {
    const done = world.clock - startedAt >= renderMs;
    return { id: "tg-112233445566", status: done ? "done" : "running", stage: done ? "Klip siap" : "Klip 3/6: merender video (100%)...", percent: done ? 100 : 60, clips: done ? clips : [], posting: world.posting ?? null };
  };
  const fetchImpl = async (url, opts) => {
    const route = new URL(url).pathname.replace("/api/integration/telegram-clip/", "");
    const method = opts.method;
    const kind = route.endsWith("/file") ? "download" : route.endsWith("/cancel") ? "cancel" : route.endsWith("/post") ? "post" : route === "jobs" ? "start" : route.startsWith("jobs/") ? "job" : route;
    world.calls.push({ kind, at: world.clock });
    if (kind === "start") world.starts.push(JSON.parse(opts.body).requestId);
    const fault = await world.fault(kind, route);
    if (fault) return fault;
    if (kind === "start") {
      startedAt = world.clock;
      return jsonRes({ ok: true, job: world.jobView() });
    }
    if (kind === "job") return jsonRes({ ok: true, job: world.jobView() });
    if (kind === "cancel") {
      world.cancels += 1;
      return jsonRes({ ok: true, job: { ...world.jobView(), status: "cancelled" } });
    }
    if (kind === "accounts") return jsonRes({ ok: true, accounts: [{ id: "a1", name: "IG", platform: "instagram" }] });
    if (kind === "download") return new Response(`isi ${route}`);
    return jsonRes({ ok: false, error: "tidak ada" }, 404);
  };
  const worker = createWorkerClient({ base: "http://worker.test", secret: "s", fetchImpl, retryMs: 1 });
  const tg = {
    call: async (method, payload) => {
      if (method === "answerCallbackQuery") return true;
      if (world.editFails && method === "editMessageText") throw new Error("Telegram editMessageText gagal: TypeError");
      world.messages.push({ method, at: world.clock, ...payload });
      return { message_id: 500 };
    },
    sendVideo: async ({ caption }) => {
      const err = world.sendVideoError(caption);
      if (err) throw err;
      world.videos.push(caption);
    },
  };
  const store = createStore(path.join(dir, "host"));
  store.useBot("1");
  world.store = store;
  world.make = () =>
    createBotFlow({
      tg,
      worker,
      store,
      allow: { has: () => true, check: async () => true },
      tmpDir: dir,
      now: () => world.clock,
      sleep: async (ms) => {
        world.sleeps.push(ms);
        world.clock += ms;
        await world.onSleep?.();
        await new Promise((r) => setImmediate(r));
      },
    });
  world.flow = world.make();
  world.session = (fields = {}) =>
    store.create({
      chatId: 1,
      userId: String(USER.id),
      url: YT,
      ui: 2,
      engine: "clip",
      form: { clip: [], potong: [], tabs: [] },
      settings: {},
      gemini: { tokens: 1234, costIdr: 50, billing: "gratis" },
      stage: "menu",
      msgId: 500,
      sent: [],
      selected: [],
      accounts: [],
      ...fields,
    });
  world.press = (s, ...parts) => world.flow.handleUpdate({ callback_query: { id: "q", from: USER, data: ["k", s.sid, ...parts].join(":"), message: { chat: { id: 1, type: "private" } } } });
  world.texts = () => world.messages.map((m) => m.text || "");
  world.count = (kind) => world.calls.filter((c) => c.kind === kind).length;
  world.buttons = () => [...world.messages].reverse().find((m) => m.reply_markup)?.reply_markup.inline_keyboard.flat().map((b) => b.text) || [];
  world.outage = (from, to, make = down530, kinds = null) => {
    world.fault = (kind) => (world.clock >= from && world.clock < to && (!kinds || kinds.includes(kind)) ? make() : null);
  };
  return world;
}

test("status sementara vs permanen", () => {
  for (const s of [408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 530]) assert.equal(isTransientStatus(s), true, String(s));
  for (const s of [200, 400, 401, 403, 404, 409, 501, 505]) assert.equal(isTransientStatus(s), false, String(s));
});

for (const [name, make] of [["HTTP 530", down530], ["error jaringan", networkError]]) {
  test(`putus beberapa menit (${name}): menunggu, backoff, lalu job yang sama dilanjutkan tanpa start ulang`, async (t) => {
    const w = makeWorld(t);
    w.outage(1 * MIN, 10 * MIN, make);
    const s = w.session();
    await w.press(s, "go");
    await w.flow.idle();

    const waiting = w.messages.filter((m) => WAIT_RE.test(m.text || ""));
    assert.equal(waiting.length, 1, "satu pesan menunggu per gangguan");
    assert.match(waiting[0].text, /^Token Gemini/);
    assert.match(waiting[0].text, /Tahap terakhir: Klip 3\/6/);
    assert.equal(waiting[0].reply_markup.inline_keyboard[0][0].text, "✖ Batal");
    const backoff = w.sleeps.slice(w.sleeps.indexOf(8000) - 1);
    assert.deepEqual(backoff.slice(0, 5), [4000, 8000, 16000, 30000, 30000]);

    assert.equal(w.starts.length, 1);
    assert.equal(w.cancels, 0);
    assert.deepEqual(w.videos, ["Momen 1", "Momen 2", "Momen 3"]);
    assert.equal(s.stage, "pick");
  });
}

test("edit pesan Telegram gagal tidak menghentikan pemantauan", async (t) => {
  const w = makeWorld(t);
  w.outage(1 * MIN, 5 * MIN);
  w.editFails = true;
  await w.press(w.session(), "go");
  await w.flow.idle();
  assert.equal(w.videos.length, 3);
});

test("lebih dari 15 menit: gagal jelas, job tidak dibatalkan, 'Cek lagi' melanjutkan job yang sama", async (t) => {
  const w = makeWorld(t);
  w.outage(1 * MIN, 25 * MIN);
  const s = w.session();
  await w.press(s, "go");
  await w.flow.idle();

  assert.equal(s.stage, "lost");
  assert.ok(w.clock >= 16 * MIN && w.clock < 17 * MIN, `menyerah setelah 15 menit, t=${w.clock}`);
  assert.match(w.texts().at(-1), /tidak bisa dihubungi selama 15 menit.*Klip 3\/6/s);
  assert.match(w.texts().at(-1), /tidak dibatalkan di worker/);
  assert.deepEqual(w.buttons(), ["🔄 Cek lagi", "✖ Batal"]);
  assert.equal(w.cancels, 0);

  // Restart bot tidak diam-diam memantau lagi.
  const before = w.calls.length;
  w.flow = w.make();
  w.flow.resume();
  await w.flow.idle();
  assert.equal(w.calls.length, before);

  w.clock = 26 * MIN;
  await w.press(s, "re");
  await w.flow.idle();
  assert.equal(w.starts.length, 1);
  assert.equal(w.videos.length, 3);
  assert.equal(s.stage, "pick");
});

for (const status of [401, 403, 404]) {
  test(`HTTP ${status} langsung gagal tanpa menunggu`, async (t) => {
    const w = makeWorld(t);
    w.fault = () => jsonRes({ ok: false, error: "Ditolak." }, status);
    const s = w.session({ stage: "running", jobId: "tg-112233445566" });
    w.flow.resume();
    await w.flow.idle();
    assert.equal(w.count("job"), 1);
    assert.equal(w.clock, 0);
    assert.equal(s.stage, "done");
    assert.match(w.texts().at(-1), /❌/);
  });
}

test("memulai job diulang dengan requestId yang sama; antrean penuh langsung dikabarkan", async (t) => {
  const w = makeWorld(t);
  w.outage(0, 2 * MIN, down530, ["start"]);
  const s = w.session();
  await w.press(s, "go");
  await w.flow.idle();
  assert.ok(w.starts.length > 2);
  assert.deepEqual([...new Set(w.starts)], [`bot-${s.sid}`]);
  assert.ok(w.texts().some((x) => WAIT_RE.test(x)));
  assert.equal(w.videos.length, 3);

  const full = makeWorld(t);
  full.fault = () => jsonRes({ ok: false, error: "Antrean klip penuh." }, 429);
  const q = full.session();
  await full.press(q, "go");
  await full.flow.idle();
  assert.equal(full.starts.length, 1);
  assert.equal(q.stage, "menu");
  assert.match(full.texts().at(-1), /Antrean klip penuh/);
});

test("start gagal melewati masa tenggang: 'Coba lagi' memakai requestId yang sama", async (t) => {
  const w = makeWorld(t);
  w.outage(0, 20 * MIN, networkError);
  const s = w.session();
  await w.press(s, "go");
  await w.flow.idle();
  assert.equal(s.stage, "menu");
  assert.deepEqual(w.buttons(), ["🔁 Coba lagi", "✖ Batal"]);
  w.clock = 21 * MIN;
  await w.press(s, "go");
  await w.flow.idle();
  assert.deepEqual([...new Set(w.starts)], [`bot-${s.sid}`]);
  assert.equal(w.videos.length, 3);
});

test("unduhan klip diulang (502 dan stream terputus) tanpa menggandakan klip", async (t) => {
  const w = makeWorld(t, { renderMs: 0 });
  let n = 0;
  w.fault = (kind) => {
    if (kind !== "download") return null;
    n += 1;
    if (n === 2) return new Response("bad", { status: 502 });
    if (n === 3) return new Response(new ReadableStream({ start: (c) => c.error(new Error("terminated")) }));
    if (n === 4) return new Response("pendek", { headers: { "content-length": "999" } });
    return null;
  };
  await w.press(w.session(), "go");
  await w.flow.idle();
  assert.equal(n, 6);
  assert.deepEqual(w.videos, ["Momen 1", "Momen 2", "Momen 3"]);
});

test("worker putus lama saat mengirim: berhenti, lalu 'Cek lagi' hanya mengirim sisanya", async (t) => {
  const w = makeWorld(t, { renderMs: 0 });
  let down = true;
  w.fault = (kind, route) => (down && kind === "download" && route.includes("/c2/") ? down530() : null);
  const s = w.session();
  await w.press(s, "go");
  await w.flow.idle();
  assert.equal(s.stage, "lost");
  assert.deepEqual(s.sent, ["c1"]);
  down = false;
  await w.press(s, "re");
  await w.flow.idle();
  assert.deepEqual(w.videos, ["Momen 1", "Momen 2", "Momen 3"]);
});

test("klip gagal terkirim tidak ditandai sent; kirim ulang hanya yang belum terkirim", async (t) => {
  const w = makeWorld(t, { renderMs: 0 });
  let broken = true;
  w.sendVideoError = (caption) => {
    if (!broken) return null;
    if (caption === "Momen 1") return Object.assign(new Error("Telegram sendVideo: ditolak"), { code: 400 });
    if (caption === "Momen 3") return new Error("Telegram sendVideo gagal: TimeoutError");
    return null;
  };
  const s = w.session();
  await w.press(s, "go");
  await w.flow.idle();
  assert.deepEqual(s.sent, ["c2"]);
  assert.deepEqual(s.failed, ["c1"]);
  assert.deepEqual(s.unsure, ["c3"]);
  assert.ok(w.texts().some((x) => /Klip 3 belum pasti terkirim/.test(x)));
  assert.ok(w.buttons().includes("📤 Kirim ulang 2 klip yang belum terkirim"));

  broken = false;
  await w.press(s, "resend");
  await w.flow.idle();
  assert.deepEqual(w.videos, ["Momen 2", "Momen 1", "Momen 3"]);
  assert.equal(w.buttons().some((b) => /Kirim ulang/.test(b)), false);
});

test("restart di tengah sendVideo: klip itu tidak dikirim ulang otomatis", async (t) => {
  const w = makeWorld(t, { renderMs: 0 });
  w.outage(0, 3 * MIN);
  const s = w.session({ stage: "sending", jobId: "tg-112233445566", sent: ["c1"], sending: "c2" });
  w.flow.resume();
  await w.flow.idle();
  assert.deepEqual(w.videos, ["Momen 3"]);
  assert.deepEqual(s.unsure, ["c2"]);
  assert.ok(w.texts().some((x) => WAIT_RE.test(x)));
  assert.equal(s.stage, "pick");
});

test("Batal saat terputus: pembatalan diteruskan setelah tersambung", async (t) => {
  const w = makeWorld(t, { renderMs: 30 * MIN });
  w.outage(1 * MIN, 6 * MIN);
  const s = w.session();
  w.onSleep = async () => {
    if (w.clock < 3 * MIN) return;
    w.onSleep = null;
    await w.press(s, "x");
  };
  await w.press(s, "go");
  await w.flow.idle();
  assert.equal(w.cancels, 1);
  assert.equal(s.stage, "done");
  assert.equal(s.cancelPending, false);
  assert.equal(w.videos.length, 0);
  assert.equal(w.texts().at(-1), "Dibatalkan.");
});

test("Batal sebelum ID job diterima: job tetap dicari lalu dibatalkan", async (t) => {
  const w = makeWorld(t, { renderMs: 30 * MIN });
  w.outage(0, 3 * MIN);
  const s = w.session();
  w.onSleep = async () => {
    w.onSleep = null;
    await w.press(s, "x");
  };
  await w.press(s, "go");
  await w.flow.idle();
  assert.equal(w.cancels, 1);
  assert.deepEqual([...new Set(w.starts)], [`bot-${s.sid}`]);
});

test("posting tidak diulang otomatis bila hasilnya tidak pasti", async (t) => {
  const w = makeWorld(t, { renderMs: 0 });
  w.outage(0, 2 * MIN, networkError);
  const s = w.session({ stage: "confirm", jobId: "tg-112233445566", mode: "now", selected: ["a1"] });
  await w.press(s, "yes");
  await w.flow.idle();
  assert.equal(w.count("post"), 1);
  assert.equal(s.stage, "pick");
  assert.match(w.texts().at(-1), /belum ada yang dijadwalkan/);

  const no = makeWorld(t);
  no.fault = (kind) => (kind === "post" ? jsonRes({ ok: false, error: "ManyPage belum bisa dihubungi" }, 502) : null);
  const q = no.session({ stage: "confirm", jobId: "tg-112233445566", mode: "now", selected: ["a1"] });
  await no.press(q, "yes");
  await no.flow.idle();
  assert.equal(no.count("post"), 1);
  assert.equal(no.count("job"), 0);
  assert.match(no.texts().at(-1), /ManyPage belum bisa dihubungi/);
});

test("pantauan unggahan versi lengkap bertahan saat tunnel putus", async (t) => {
  const w = makeWorld(t);
  w.outage(0, 30 * MIN);
  w.jobView = () => ({ status: "done", streamingStatus: "saved", streamingLink: "https://urusstreaming.online/v/uji" });
  const s = w.session({ stage: "done", jobId: "tg-112233445566", awaitStreaming: true });
  w.flow.resume();
  await w.flow.idle();
  assert.equal(w.texts().filter((x) => /Versi lengkap sudah tersimpan/.test(x)).length, 1);
  assert.equal(s.awaitStreaming, false);
});
