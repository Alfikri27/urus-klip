/**
 * Urus Klip — enkripsi AES-256-GCM, dipakai worker (penyimpanan token) dan host bot (cache + transit).
 */
import crypto from "node:crypto";

/** Turunkan kunci 32 byte dari rahasia bersama; `purpose` memisahkan pemakaian. */
export function deriveKey(secret, purpose) {
  if (typeof secret !== "string" || secret.length < 16) throw new Error("Rahasia enkripsi belum diatur.");
  return Buffer.from(crypto.hkdfSync("sha256", secret, "urus-klip", purpose, 32));
}

export function seal(plain, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

export function open(box, key) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(box.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(box.data, "base64")), decipher.final()]).toString("utf8");
}

export const TRANSIT_PURPOSE = "telegram-bot-token-transit";

export const TOKEN_RE = /\b\d{6,12}:[A-Za-z0-9_-]{30,64}\b/g;
/** Buang apa pun yang mirip token bot dari pesan error/log. */
export const scrubToken = (text) => String(text ?? "").replace(TOKEN_RE, "[token]");
