import test from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_CHANNEL_FILTER,
  OTHER_GROUP,
  channelGroup,
  channelOptions,
  filterChannels,
  listChannelGroups,
  type GroupableChannel,
} from "./channel-groups";

const ch = (id: string, name: string, platformType = "threads", extra: Partial<GroupableChannel> = {}): GroupableChannel => ({
  id,
  name,
  platformType,
  isConnected: true,
  ...extra,
});

const channels = [
  ch("a", "Clip SSC11"),
  ch("b", "clip_ssc3", "tiktok"),
  ch("c", "Clip SSC 3", "facebook"),
  ch("d", "Sabak Sentral Land", "youtube"),
  ch("e", "Clip Ssc 19", "instagram", { isConnected: false }),
];

test("channelGroup mengenali variasi penulisan Clip SSC", () => {
  for (const name of ["Clip SSC3", "Clip SSC 3", "clip_ssc3", "Clip_SSC3", "CLIP-SSC-03", "clipssc3"]) {
    assert.equal(channelGroup(ch("x", name)), "SSC 3", name);
  }
  assert.equal(channelGroup(ch("x", "clip ssc 48")), "SSC 48");
});

test("channelGroup memasukkan akun lain ke Lainnya", () => {
  for (const name of ["Sabak Sentral Land", "SSC Digital", "Hikayat Sejarah", "dailybyaluna", "Urus AbsenKu", "Clip Ssc Sebhelas"]) {
    assert.equal(channelGroup(ch("x", name)), OTHER_GROUP, name);
  }
});

test("channelGroup memakai username dan field tambahan hanya sebagai pelengkap", () => {
  assert.equal(channelGroup(ch("x", "Akun Toko", "threads", { username: "clip_ssc7" })), "SSC 7");
  assert.equal(channelGroup(ch("x", "Akun Toko", "facebook", { account: { id: "1", name: "Clip SSC 8" } })), "SSC 8");
  assert.equal(channelGroup(ch("x", "Akun Toko", "threads", { folder: { name: "Clip SSC9" } })), "SSC 9");
  assert.equal(channelGroup(ch("x", "Clip SSC2", "facebook", { account: { name: "Clip SSC 8" } })), "SSC 2");
});

test("listChannelGroups urut numerik dengan Lainnya di akhir", () => {
  assert.deepEqual(listChannelGroups(channels), [
    { name: "SSC 3", count: 2 },
    { name: "SSC 11", count: 1 },
    { name: "SSC 19", count: 1 },
    { name: OTHER_GROUP, count: 1 },
  ]);
});

test("filterChannels menggabungkan grup, platform, dan pencarian", () => {
  const ids = (patch: Partial<typeof EMPTY_CHANNEL_FILTER>) =>
    filterChannels(channels, { ...EMPTY_CHANNEL_FILTER, ...patch }).map((c) => c.id);
  assert.equal(ids({}).length, channels.length);
  assert.deepEqual(ids({ group: "SSC 3" }).sort(), ["b", "c"]);
  assert.deepEqual(ids({ group: "SSC 3", platform: "tiktok" }), ["b"]);
  assert.deepEqual(ids({ query: "  SENTRAL " }), ["d"]);
  assert.deepEqual(ids({ query: "ssc 19" }), ["e"]);
  assert.deepEqual(ids({ platform: "threads", query: "zzz" }), []);
});

test("channelOptions tetap menyertakan akun terpilih yang tersaring", () => {
  const filtered = channelOptions(channels, { ...EMPTY_CHANNEL_FILTER, group: "SSC 3" }, "d");
  assert.equal(filtered.pinned?.id, "d");
  assert.equal(filtered.selected?.id, "d");
  assert.equal(filtered.matches.length, 2);

  const visible = channelOptions(channels, EMPTY_CHANNEL_FILTER, "d");
  assert.equal(visible.pinned, null);
  assert.deepEqual(
    visible.groups.map((g) => g.name),
    ["SSC 3", "SSC 11", "SSC 19", OTHER_GROUP],
  );

  const missing = channelOptions(channels, EMPTY_CHANNEL_FILTER, "tidak-ada");
  assert.equal(missing.selected, null);
  assert.equal(missing.pinned, null);
});
