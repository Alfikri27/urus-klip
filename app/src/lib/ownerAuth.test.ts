import { test } from "node:test";
import assert from "node:assert/strict";
import { SESSION_COOKIE, hasSession, login, logout, proxyAutomation, proxyGeminiBilling, resetRateLimit } from "./ownerAuth";

const env = {
  URUS_KLIP_OWNER_EMAIL: "pemilik@example.test",
  URUS_KLIP_OWNER_PASSWORD: "sandi-uji-panjang",
  URUS_KLIP_SESSION_SECRET: "s".repeat(40),
  URUS_KLIP_AUTOMATION_KEY: "k".repeat(40),
};

const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request("https://app.example/api/owner/x", {
    method,
    headers: { host: "app.example", origin: "https://app.example", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const creds = { email: env.URUS_KLIP_OWNER_EMAIL, password: env.URUS_KLIP_OWNER_PASSWORD };

async function sessionCookie() {
  resetRateLimit();
  const res = await login(req("POST", creds), env);
  assert.equal(res.status, 200);
  const cookies = res.headers.getSetCookie();
  const fresh = cookies.find((c) => /(?:^|; )Path=\/(?:;|$)/.test(c) && !c.includes("Path=/api/owner"));
  const legacy = cookies.find((c) => c.includes("Path=/api/owner"));
  assert.ok(fresh, "cookie Path=/ harus dikirim");
  assert.ok(legacy, "cookie lama Path=/api/owner harus dikosongkan");
  for (const flag of ["HttpOnly", "Secure", "SameSite=Strict"]) {
    assert.match(fresh, new RegExp(flag));
    assert.match(legacy, new RegExp(flag));
  }
  assert.match(fresh, /Path=\//);
  assert.match(legacy, /Max-Age=0/);
  assert.equal(legacy.split(";")[0], `${SESSION_COOKIE}=`);
  return fresh.split(";")[0];
}

test("env kosong: semua ditolak (fail closed)", async () => {
  const cookie = await sessionCookie();
  for (const missing of ["URUS_KLIP_OWNER_EMAIL", "URUS_KLIP_OWNER_PASSWORD", "URUS_KLIP_SESSION_SECRET"]) {
    const broken = { ...env, [missing]: "" };
    assert.equal((await login(req("POST", creds), broken)).status, 503, missing);
    assert.equal(hasSession(req("GET", undefined, { cookie }), broken), false, missing);
  }
});

test("sesi: tanpa cookie, palsu, atau kedaluwarsa ditolak", async () => {
  const cookie = await sessionCookie();
  assert.equal(hasSession(req("GET", undefined, { cookie }), env), true);
  assert.equal(hasSession(req("GET"), env), false);
  assert.equal(hasSession(req("GET", undefined, { cookie: `${SESSION_COOKIE}=9999999999.palsu` }), env), false);
  assert.equal(hasSession(req("GET", undefined, { cookie }), env, Date.now() + 13 * 3600_000), false);
  assert.equal(hasSession(req("GET", undefined, { cookie }), { ...env, URUS_KLIP_OWNER_PASSWORD: "lain" }), false);
});

test("login dan logout: Path=/ serta hapus cookie lama Path=/api/owner", async () => {
  resetRateLimit();
  const loggedIn = await login(req("POST", creds), env);
  assert.equal(loggedIn.status, 200);
  const loginCookies = loggedIn.headers.getSetCookie();
  assert.equal(loginCookies.length, 2);
  assert.ok(loginCookies.some((c) => c.startsWith(`${SESSION_COOKIE}=`) && /Path=\/(?:;|$)/.test(c) && !c.includes("Path=/api/owner")));
  assert.ok(loginCookies.some((c) => c.startsWith(`${SESSION_COOKIE}=;`) && c.includes("Path=/api/owner") && c.includes("Max-Age=0")));

  const loggedOut = logout(req("DELETE"));
  assert.equal(loggedOut.status, 200);
  const logoutCookies = loggedOut.headers.getSetCookie();
  assert.equal(logoutCookies.length, 2);
  assert.ok(logoutCookies.some((c) => c.startsWith(`${SESSION_COOKIE}=;`) && /Path=\/(?:;|$)/.test(c) && c.includes("Max-Age=0") && !c.includes("Path=/api/owner")));
  assert.ok(logoutCookies.some((c) => c.startsWith(`${SESSION_COOKIE}=;`) && c.includes("Path=/api/owner") && c.includes("Max-Age=0")));
});

test("login: kredensial salah, origin asing, dan rate limit", async () => {
  resetRateLimit();
  assert.equal((await login(req("POST", creds, { origin: "https://jahat.example" }), env)).status, 403);
  for (let i = 0; i < 5; i++) assert.equal((await login(req("POST", { ...creds, password: "x" }), env)).status, 401);
  assert.equal((await login(req("POST", creds), env)).status, 429);
  resetRateLimit();
});

test("proxy: butuh sesi, kunci hanya ditambahkan di server, path dibatasi", async () => {
  const cookie = await sessionCookie();
  const seen: { url: string; key: string | null }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, key: new Headers(init.headers).get("x-urus-klip-automation-key") });
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;

  assert.equal((await proxyAutomation(req("GET"), ["status"], env, fakeFetch)).status, 401);
  assert.equal((await proxyAutomation(req("GET", undefined, { cookie }), ["..", "settings"], env, fakeFetch)).status, 404);
  assert.equal(
    (await proxyAutomation(req("POST", {}, { cookie, origin: "https://jahat.example" }), ["run"], env, fakeFetch)).status,
    403,
  );
  assert.equal(
    (await proxyAutomation(req("GET", undefined, { cookie }), ["status"], { ...env, URUS_KLIP_AUTOMATION_KEY: "" }, fakeFetch)).status,
    503,
  );
  assert.equal(seen.length, 0);

  const ok = await proxyAutomation(req("GET", undefined, { cookie }), ["status"], env, fakeFetch);
  assert.equal(ok.status, 200);
  assert.ok(seen[0].url.endsWith("/api/automation/status"));
  assert.equal(seen[0].key, env.URUS_KLIP_AUTOMATION_KEY);
  assert.ok(!(await ok.text()).includes(env.URUS_KLIP_AUTOMATION_KEY));

  const watchOk = await proxyAutomation(req("GET", undefined, { cookie }), ["watch", "status"], env, fakeFetch);
  assert.equal(watchOk.status, 200);
  assert.ok(seen.at(-1)?.url.endsWith("/api/automation/watch/status"));
  const bulkRes = await proxyAutomation(
    req("POST", { text: "x".repeat(30000), confirmed: true }, { cookie }),
    ["watch", "lists", "list-aaaaaaaa", "sources"],
    env,
    fakeFetch,
  );
  assert.equal(bulkRes.status, 200);
  assert.equal(
    (await proxyAutomation(req("POST", { confirmed: true }, { cookie }), ["watch", "lists", "list-aaaaaaaa", "sources", "nope"], env, fakeFetch))
      .status,
    404,
  );
});

test("billing Gemini: publik ditolak, pemilik meneruskan kunci di server", async () => {
  const cookie = await sessionCookie();
  const seen: { url: string; key: string | null }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, key: new Headers(init.headers).get("x-urus-klip-automation-key") });
    return Response.json({ ok: true, billing: { status: "gratis" } });
  }) as unknown as typeof fetch;
  assert.equal((await proxyGeminiBilling(req("POST", { status: "gratis", confirmed: true }), env, fakeFetch)).status, 401);
  assert.equal(
    (await proxyGeminiBilling(req("POST", { status: "gratis", confirmed: true }, { cookie, origin: "https://jahat.example" }), env, fakeFetch)).status,
    403,
  );
  assert.equal(seen.length, 0);
  const ok = await proxyGeminiBilling(req("POST", { status: "gratis", confirmed: true }, { cookie }), env, fakeFetch);
  assert.equal(ok.status, 200);
  assert.ok(seen[0].url.endsWith("/api/gemini-billing"));
  assert.equal(seen[0].key, env.URUS_KLIP_AUTOMATION_KEY);
  assert.ok(!(await ok.text()).includes(env.URUS_KLIP_AUTOMATION_KEY));
});

test("panel bot Telegram: tanpa login 401, origin asing 403, hanya rute yang dikenal", async () => {
  const cookie = await sessionCookie();
  const seen: string[] = [];
  const fakeFetch = (async (url: string) => {
    seen.push(url);
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  const routes: [string, string[]][] = [
    ["GET", ["bot", "status"]],
    ["POST", ["bot", "token"]],
    ["POST", ["bot", "disconnect"]],
    ["POST", ["bot", "pairing"]],
    ["DELETE", ["bot", "users", "usr-aaaaaaaa"]],
  ];
  const body = (m: string) => (m === "GET" ? undefined : { confirmed: true });
  for (const [method, segments] of routes) {
    assert.equal((await proxyAutomation(req(method, body(method)), segments, env, fakeFetch)).status, 401);
  }
  assert.equal(seen.length, 0);
  assert.equal((await proxyAutomation(req("POST", {}, { cookie, origin: "https://jahat.example" }), ["bot", "token"], env, fakeFetch)).status, 403);
  for (const [method, segments] of routes) {
    assert.equal((await proxyAutomation(req(method, body(method), { cookie }), segments, env, fakeFetch)).status, 200);
  }
  assert.equal((await proxyAutomation(req("GET", undefined, { cookie }), ["bot", "token"], env, fakeFetch)).status, 404);
});
