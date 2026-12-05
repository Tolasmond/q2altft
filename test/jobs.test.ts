import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Q2Device, DeviceError } from "../server/device.ts";
import { JobManager, UnsupportedFilesError, type JobState } from "../server/jobs.ts";
import { startFakeDevice, type FakeDevice } from "./fake-device.ts";

let fake: FakeDevice;
let device: Q2Device;
let jobs: JobManager;
let changes: string[][];

before(async () => {
  fake = await startFakeDevice();
  device = new Q2Device(() => fake.url);
  jobs = new JobManager(device, (p, deep) => changes.push([...p, ...deep]));
});
after(() => fake.close());
beforeEach(() => {
  fs.rmSync(fake.dir, { recursive: true, force: true });
  fs.mkdirSync(fake.dir);
  fake.failUploadsAfter = null;
  changes = [];
});

async function finish(job: JobState): Promise<JobState> {
  for (let i = 0; i < 500; i++) {
    const s = jobs.get(job.id)!;
    if (s.status !== "running") return s;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("job didn't finish");
}

test("rename a file", async () => {
  fake.write("Album/01 old.flac", "audio-bytes");
  const s = await finish(await jobs.startMove("/mnt/mmc/Album/01 old.flac", "/mnt/mmc/Album/01 New + 100%.flac", false));
  assert.equal(s.status, "done", s.error ?? "");
  assert.deepEqual(fake.names("Album"), ["01 New + 100%.flac"]);
  assert.equal(fake.read("Album/01 New + 100%.flac")?.toString(), "audio-bytes");
  assert.equal(s.doneBytes, s.totalBytes);
  assert.ok(changes.length > 0);
});

test("rename a folder with nested content, including empty subfolders", async () => {
  fake.write("Old/CD1/01.flac", "a");
  fake.write("Old/CD2/01.flac", "bb");
  fake.write("Old/Folder.jpg", "img");
  fs.mkdirSync(`${fake.dir}/Old/Empty`);
  const s = await finish(await jobs.startMove("/mnt/mmc/Old/", "/mnt/mmc/New", false));
  assert.equal(s.status, "done", s.error ?? "");
  assert.deepEqual(fake.names(""), ["New"]);
  assert.deepEqual(fake.names("New"), ["CD1", "CD2", "Empty", "Folder.jpg"]);
  assert.equal(fake.read("New/CD2/01.flac")?.toString(), "bb");
  assert.equal(s.totalFiles, 3);
});

test("move into another folder", async () => {
  fake.write("Inbox/Album/01.mp3", "x");
  fake.write("Artist/other.mp3", "y");
  const s = await finish(await jobs.startMove("/mnt/mmc/Inbox/Album/", "/mnt/mmc/Artist/Album", false));
  assert.equal(s.status, "done", s.error ?? "");
  assert.deepEqual(fake.names("Inbox"), []);
  assert.deepEqual(fake.names("Artist"), ["Album", "other.mp3"]);
});

test("change only the letter case of a file and a folder", async () => {
  fake.write("queen/song.mp3", "s");
  let s = await finish(await jobs.startMove("/mnt/mmc/queen/song.mp3", "/mnt/mmc/queen/Song.mp3", false));
  assert.equal(s.status, "done", s.error ?? "");
  assert.deepEqual(fake.names("queen"), ["Song.mp3"]);
  s = await finish(await jobs.startMove("/mnt/mmc/queen/", "/mnt/mmc/Queen", false));
  assert.equal(s.status, "done", s.error ?? "");
  assert.deepEqual(fake.names(""), ["Queen"]);
  assert.equal(fake.read("Queen/Song.mp3")?.toString(), "s");
});

test("refuses when the destination exists (case-insensitively)", async () => {
  fake.write("a.mp3", "1");
  fake.write("B.mp3", "2");
  await assert.rejects(jobs.startMove("/mnt/mmc/a.mp3", "/mnt/mmc/b.mp3", false), (e: DeviceError) => e.code === "conflict");
  assert.equal(fake.read("a.mp3")?.toString(), "1");
});

test("refuses to move a folder into itself", async () => {
  fake.write("A/x.mp3", "1");
  await assert.rejects(jobs.startMove("/mnt/mmc/A/", "/mnt/mmc/A/B/A", false), /inside itself/);
});

test("refuses files the device won't accept, and unsupported new extensions", async () => {
  fake.write("readme.txt", "t");
  fake.write("song.mp3", "s");
  await assert.rejects(jobs.startMove("/mnt/mmc/readme.txt", "/mnt/mmc/r.txt", false), (e: DeviceError) => e.code === "unsupported");
  await assert.rejects(jobs.startMove("/mnt/mmc/song.mp3", "/mnt/mmc/song.txt", false), (e: DeviceError) => e.code === "unsupported");
});

test("folders with unsupported files need confirmation, then leave those files behind", async () => {
  fake.write("Album/01.flac", "a");
  fake.write("Album/info.txt", "keep me");
  await assert.rejects(jobs.startMove("/mnt/mmc/Album/", "/mnt/mmc/Renamed", false),
    (e: UnsupportedFilesError) => e instanceof UnsupportedFilesError && e.files[0] === "info.txt");
  assert.deepEqual(fake.names("Album"), ["01.flac", "info.txt"]);

  const s = await finish(await jobs.startMove("/mnt/mmc/Album/", "/mnt/mmc/Renamed", true));
  assert.equal(s.status, "done", s.error ?? "");
  assert.deepEqual(s.leftBehind, ["info.txt"]);
  assert.deepEqual(fake.names("Renamed"), ["01.flac"]);
  assert.deepEqual(fake.names("Album"), ["info.txt"]);
});

test("a failure mid-copy rolls back and keeps the original", async () => {
  fake.write("Album/01.flac", "x".repeat(50_000));
  fake.write("Album/02.flac", "y".repeat(50_000));
  fake.failUploadsAfter = 1000;
  const s = await finish(await jobs.startMove("/mnt/mmc/Album/", "/mnt/mmc/New", false));
  assert.equal(s.status, "failed");
  assert.ok(s.error);
  assert.deepEqual(fake.names(""), ["Album"]);
  assert.deepEqual(fake.names("Album"), ["01.flac", "02.flac"]);
});

test("cancelling rolls back", async () => {
  for (let i = 0; i < 20; i++) fake.write(`Album/${String(i).padStart(2, "0")}.flac`, "z".repeat(200_000));
  const job = await jobs.startMove("/mnt/mmc/Album/", "/mnt/mmc/New", false);
  while (jobs.get(job.id)!.doneFiles < 1) await new Promise((r) => setTimeout(r, 5));
  jobs.cancel(job.id);
  const s = await finish(job);
  assert.equal(s.status, "cancelled");
  assert.deepEqual(fake.names(""), ["Album"]);
  assert.equal(fake.names("Album").length, 20);
});
