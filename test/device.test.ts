import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Readable } from "node:stream";
import { Q2Device, DeviceError } from "../server/device.ts";
import { startFakeDevice, type FakeDevice } from "./fake-device.ts";

let fake: FakeDevice;
let device: Q2Device;

before(async () => {
  fake = await startFakeDevice();
  device = new Q2Device(() => fake.url);
});
after(() => fake.close());
beforeEach(() => {
  fs.rmSync(fake.dir, { recursive: true, force: true });
  fs.mkdirSync(fake.dir);
  fake.failUploadsAfter = null;
});

const up = (folder: string, name: string, content: string, opts = {}) =>
  device.uploadFile(folder, name, Readable.from([Buffer.from(content)]), Buffer.byteLength(content), opts);

test("list converts the device's strings into a clean shape", async () => {
  fake.write("Artist/Album/01.flac", "abc");
  const root = await device.list("/mnt/mmc");
  assert.deepEqual(root.map((e) => [e.name, e.type, e.path, e.size]), [["Artist", "folder", "/mnt/mmc/Artist/", null]]);
  const album = await device.list("/mnt/mmc/Artist/Album/");
  assert.equal(album[0].size, 3);
  assert.equal(typeof album[0].mtime, "number");
});

test("missing folders become not-found errors instead of hang-ups", async () => {
  await assert.rejects(device.list("/mnt/mmc/nope"), (e: DeviceError) => e.code === "not-found");
});

test("offline device reports offline", async () => {
  const d = new Q2Device(() => "http://127.0.0.1:9");
  await assert.rejects(d.list("/mnt/mmc/"), (e: DeviceError) => e.code === "offline");
});

test("upload creates missing folders and keeps tricky names intact", async () => {
  const names = ["A+B %25 100% (x).lrc", "Björk – Jóga 日本.flac", "semi;colon'quote.mp3"];
  for (const n of names) await up("/mnt/mmc/New Artist/New Album", n, "data-" + n);
  assert.deepEqual(fake.names("New Artist/New Album"), [...names].sort());
  assert.equal(fake.read("New Artist/New Album/A+B %25 100% (x).lrc")?.toString(), "data-A+B %25 100% (x).lrc");
});

test("upload into folders with + and % in their names", async () => {
  await up("/mnt/mmc/A+B 50%/", "x.mp3", "1");
  assert.ok(fake.exists("A+B 50%/x.mp3"));
});

test("upload refuses unsupported types before sending anything", async () => {
  const before = fake.requests.length;
  await assert.rejects(up("/mnt/mmc/", "notes.txt", "x"), (e: DeviceError) => e.code === "unsupported");
  assert.ok(!fake.requests.slice(before).includes("POST /upload"));
});

test("upload won't overwrite unless asked, including different letter case", async () => {
  await up("/mnt/mmc/", "song.mp3", "one");
  await assert.rejects(up("/mnt/mmc/", "song.mp3", "two"), (e: DeviceError) => e.code === "conflict");
  await assert.rejects(up("/mnt/mmc/", "SONG.mp3", "two"), (e: DeviceError) => e.code === "conflict");
  await up("/mnt/mmc/", "SONG.mp3", "three", { overwrite: true });
  assert.deepEqual(fake.names(""), ["SONG.mp3"]);
  assert.equal(fake.read("SONG.mp3")?.toString(), "three");
});

test("a failed upload leaves no partial file behind", async () => {
  fake.failUploadsAfter = 10;
  const big = "x".repeat(100_000);
  await assert.rejects(up("/mnt/mmc/", "big.flac", big));
  assert.ok(!fake.exists("big.flac"));
});

test("an upload stream that ends early is rejected", async () => {
  await assert.rejects(
    device.uploadFile("/mnt/mmc/", "short.mp3", Readable.from([Buffer.from("abc")]), 10),
  );
  assert.ok(!fake.exists("short.mp3"));
});

test("cancelling an upload aborts it and cleans up", async () => {
  const ac = new AbortController();
  async function* slow() {
    yield Buffer.alloc(1000);
    ac.abort();
    await new Promise((r) => setTimeout(r, 50));
    yield Buffer.alloc(1000);
  }
  await assert.rejects(device.uploadFile("/mnt/mmc/", "c.mp3", slow(), 2000, { signal: ac.signal }));
  assert.ok(!fake.exists("c.mp3"));
});

test("createFolder detects conflicts and remove deletes recursively", async () => {
  await device.createFolder("/mnt/mmc/", "Folder");
  await assert.rejects(device.createFolder("/mnt/mmc/", "folder"), (e: DeviceError) => e.code === "conflict");
  await up("/mnt/mmc/Folder/sub", "a.mp3", "1");
  await device.remove("/mnt/mmc/Folder/");
  assert.deepEqual(fake.names(""), []);
  await assert.rejects(device.remove("/mnt/mmc/Folder"), (e: DeviceError) => e.code === "not-found");
});

test("the card root can't be deleted", async () => {
  await assert.rejects(device.rawDelete("/mnt/mmc/"));
});

test("operations with an already-cancelled signal reject cleanly", async () => {
  fake.write("a.mp3", "x");
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(device.download("/mnt/mmc/a.mp3", ac.signal), (e: DeviceError) => e.code === "aborted");
  await assert.rejects(
    device.rawUpload("/mnt/mmc/", "b.mp3", Readable.from([Buffer.from("x")]), 1, { signal: ac.signal }),
    (e: DeviceError) => e.code === "aborted",
  );
});
