/**
 * Urus Klip — service bot Telegram (PM2 `urus-klip-tgbot` di VPS).
 * Long polling keluar; satu-satunya port adalah /health di 127.0.0.1.
 */
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHost } from "./host.mjs";
import { createWorkerClient } from "./worker-client.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.join(dir, ".env"));
} catch {
  // boleh tanpa berkas .env (env diisi dari luar)
}

const secret = String(process.env.URUS_CLIP_BOT_SECRET || "").trim();
if (secret.length < 16) {
  console.error("URUS_CLIP_BOT_SECRET belum diisi. Service berhenti.");
  process.exit(1);
}

const host = createHost({
  worker: createWorkerClient({ base: process.env.URUS_KLIP_WORKER_URL || "https://klip-api.sabaksentral.com", secret }),
  secret,
  dataDir: process.env.URUS_KLIP_TGBOT_DATA || path.join(dir, "data"),
  hostName: process.env.URUS_KLIP_TGBOT_HOST || "VPS Biznet Gio",
  dryRun: process.env.URUS_CLIP_TG_DRY_RUN === "1",
});

const port = Number(process.env.URUS_KLIP_TGBOT_PORT) || 3915;
http
  .createServer((req, res) => {
    const ok = req.method === "GET" && req.url === "/health";
    res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(ok ? host.health() : { ok: false }));
  })
  .listen(port, "127.0.0.1", () => console.log(`[urus-klip-tgbot] health di http://127.0.0.1:${port}/health`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    host.stop();
    process.exit(0);
  });
}

await host.run();
