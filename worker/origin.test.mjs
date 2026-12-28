import test from "node:test";
import assert from "node:assert/strict";
import { isAllowedOrigin, isOriginBlocked } from "./origin.mjs";

test("origin: daftar yang diizinkan", () => {
  for (const o of [
    "http://localhost",
    "http://localhost:3000",
    "http://127.0.0.1:5173",
    "https://urus-klip.vercel.app",
    "https://urus-klip-abc123-tim.vercel.app",
    "https://klip.sabaksentral.com",
  ]) assert.equal(isAllowedOrigin(o), true, o);
});

test("origin: asing, mirip, atau kosong ditolak", () => {
  for (const o of [
    undefined,
    "",
    "null",
    "https://evil.example",
    "https://localhost:3000",
    "http://localhost.evil.example",
    "http://urus-klip.vercel.app",
    "https://urus-klipx.vercel.app",
    "https://urus-klip-a.evil.vercel.app",
    "https://urus-klip.vercel.app.evil.example",
    "https://sabaksentral.com",
    "https://evilsabaksentral.com",
    "https://klip.sabaksentral.com.evil.example",
  ]) assert.equal(isAllowedOrigin(o), false, String(o));
});

test("origin: hanya endpoint baru yang dibatasi", () => {
  assert.equal(isOriginBlocked("POST", "/api/chat", undefined), true);
  assert.equal(isOriginBlocked("GET", "/api/gemini-usage", undefined), true);
  assert.equal(isOriginBlocked("GET", "/api/gemini-usage", "https://urus-klip.vercel.app"), false);
  assert.equal(isOriginBlocked("GET", "/api/gemini-usage", "https://evil.example"), true);
  assert.equal(isOriginBlocked("POST", "/api/manypage/draft", "https://evil.example"), true);
  assert.equal(isOriginBlocked("GET", "/api/manypage/channels", undefined), true);
  assert.equal(isOriginBlocked("GET", "/api/manypage/status", undefined), false);
  assert.equal(isOriginBlocked("GET", "/api/manypage/status", "https://evil.example"), true);
  assert.equal(isOriginBlocked("POST", "/api/manypage/status", undefined), true);
  assert.equal(isOriginBlocked("POST", "/api/render", "https://evil.example"), false);
  assert.equal(isOriginBlocked("GET", "/api/jobs", undefined), false);
});
