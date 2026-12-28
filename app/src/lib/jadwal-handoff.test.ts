import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { createHandoffToken, handoffJson, handoffRedirect } from "./jadwal-handoff";

const SECRET = "rahasia-uji";
const env = { URUS_HANDOFF_SECRET: SECRET, NEXT_PUBLIC_URUS_JADWAL_URL: "https://jadwal.test/" };

function open(token: string) {
  const [body, sig, extra] = token.split(".");
  assert.equal(extra, undefined);
  assert.equal(sig, createHmac("sha256", SECRET).update(body).digest("hex"));
  return JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
}

const tokenOf = (url: string) => {
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://jadwal.test/api/auth/handoff");
  return u.searchParams.get("token")!;
};

const post = (body: unknown, origin = "https://klip.test") =>
  new Request("https://klip.test/api/jadwal/handoff", {
    method: "POST",
    headers: { origin, host: "klip.test", "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("token: format, HMAC, dan masa berlaku 180 detik", () => {
  assert.deepEqual(open(createHandoffToken(SECRET, "open", undefined, 1_000)), { iss: "urus-klip", exp: 181_000, action: "open" });
});

test("GET: redirect 302 ke Urus Jadwal; tanpa secret 503; lintas situs 403", () => {
  const res = handoffRedirect(new Request("https://klip.test/api/jadwal/handoff"), env);
  assert.equal(res.status, 302);
  assert.equal(open(tokenOf(res.headers.get("location")!)).action, "open");
  assert.equal(handoffRedirect(new Request("https://klip.test/x"), {}).status, 503);
  const cross = new Request("https://klip.test/x", { headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(handoffRedirect(cross, env).status, 403);
});

test("POST: metadata klip ikut token; field asing & URL non-http dibuang", async () => {
  const res = await handoffJson(
    post({ action: "compose", clip: { jobId: "klip-1", title: "Judul ✨", videoUrl: "https://w.test/a.mp4", thumbnailUrl: "javascript:alert(1)", x: "y" } }),
    env,
  );
  const data = await res.json();
  assert.ok(!JSON.stringify(data).includes(SECRET));
  const payload = open(tokenOf(data.url));
  assert.equal(payload.action, "compose");
  assert.deepEqual(payload.clip, { jobId: "klip-1", title: "Judul ✨", videoUrl: "https://w.test/a.mp4" });
  assert.equal((await handoffJson(post({}, "https://jahat.test"), env)).status, 403);
});
