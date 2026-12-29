/** Keadaan sesi bot, ditulis atomik supaya tahan restart. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SESSION_TTL_MS = 48 * 60 * 60_000;
const MAX_SESSIONS = 100;

export function createStore(dir, now = () => Date.now()) {
  const file = path.join(dir, "state.json");
  let data = { botId: null, offset: 0, sessions: {} };
  try {
    data = { ...data, ...JSON.parse(fs.readFileSync(file, "utf-8")) };
  } catch (err) {
    if (err.code !== "ENOENT") fs.renameSync(file, `${file}.rusak-${now()}`);
  }

  function save() {
    const fresh = Object.values(data.sessions)
      .filter((s) => now() - s.createdAt < SESSION_TTL_MS)
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(-MAX_SESSIONS);
    data.sessions = Object.fromEntries(fresh.map((s) => [s.sid, s]));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data), { encoding: "utf-8", mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  return {
    data: () => data,
    save,
    create(fields) {
      const session = { sid: crypto.randomBytes(4).toString("hex"), createdAt: now(), ...fields };
      data.sessions[session.sid] = session;
      save();
      return session;
    },
    get: (sid) => data.sessions[sid] || null,
    all: () => Object.values(data.sessions),
    /** Bot diganti: sesi dan offset lama tidak berlaku. */
    useBot(botId) {
      if (data.botId === botId) return;
      data = { botId, offset: 0, sessions: {} };
      save();
    },
  };
}
