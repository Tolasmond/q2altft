import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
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
  fake.onRequest = null;
  fake.onUpload = null;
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

const OLD = new Date("2001-01-01T00:00:00Z");
const age = (rel: string) => fs.utimesSync(`${fake.dir}/${rel}`, OLD, OLD);

test("a failed move only removes what it created", async () => {
  fake.write("Album/01.flac", "a");
  fake.write("Album/02.flac", "b");
  fake.onUpload = (target) => {
    if (!target.endsWith("/New/02.flac")) return;
    // Something else puts a file into the new folder meanwhile, then the copy fails.
    fake.write("New/theirs.mp3", "not ours");
    return "fail";
  };
  const s = await finish(await jobs.startMove("/mnt/mmc/Album/", "/mnt/mmc/New", false));
  assert.equal(s.status, "failed");
  assert.deepEqual(fake.names("Album"), ["01.flac", "02.flac"]);
  assert.deepEqual(fake.names("New"), ["theirs.mp3"], "our copy is gone, their file is not");
});

test("a source file changed during the copy (same size) keeps the original", async () => {
  fake.write("Album/01.flac", "aaaa");
  fake.write("Album/02.flac", "bbbb");
  age("Album/01.flac");
  age("Album/02.flac");
  fake.onUpload = (target) => {
    if (target.endsWith("/New/02.flac")) fake.write("Album/01.flac", "AAAA"); // already copied
  };
  const s = await finish(await jobs.startMove("/mnt/mmc/Album/", "/mnt/mmc/New", false));
  assert.equal(s.status, "failed");
  assert.match(s.error ?? "", /changed while it was being copied/);
  assert.equal(fake.read("Album/01.flac")?.toString(), "AAAA", "the newer version wasn't deleted");
});

test("cancelling after the last file is copied still rolls back", async () => {
  fake.write("Album/01.flac", "a");
  fake.write("Album/02.flac", "b");
  let job: JobState | null = null;
  let copied = 0;
  fake.onUpload = () => void copied++;
  // The source is re-read once everything is copied: cancel right then.
  fake.onRequest = (method, pathname, params) => {
    if (copied === 2 && pathname === "/list" && params.get("path") === "/mnt/mmc/Album/" && job) jobs.cancel(job.id);
  };
  job = await jobs.startMove("/mnt/mmc/Album/", "/mnt/mmc/New", false);
  const s = await finish(job);
  assert.equal(s.status, "cancelled");
  assert.deepEqual(fake.names(""), ["Album"]);
  assert.deepEqual(fake.names("Album"), ["01.flac", "02.flac"]);
});

test("a cancelled letter-case rename says where the files are", async () => {
  fake.write("queen/song.mp3", "s");
  let job: JobState | null = null;
  fake.onUpload = (target) => {
    // Second stage: from the temporary name to the final one.
    if (target.endsWith("/Song.mp3") && job) {
      jobs.cancel(job.id);
      return "fail";
    }
  };
  job = await jobs.startMove("/mnt/mmc/queen/song.mp3", "/mnt/mmc/queen/Song.mp3", false);
  const s = await finish(job);
  assert.equal(s.status, "cancelled");
  const [parked] = fake.names("queen");
  assert.match(parked, /^Song\.q2altft-.+\.mp3$/);
  assert.match(s.error ?? "", new RegExp(`temporary name "${parked.replace(/[.]/g, "\\.")}"`));
});

test("a second move into or out of a busy location is refused", async () => {
  fake.write("A/01.flac", "a");
  fake.write("B/01.flac", "b");
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let uploading!: () => void;
  const started = new Promise<void>((r) => (uploading = r));
  fake.onUpload = () => {
    uploading();
    return held;
  };
  const first = await jobs.startMove("/mnt/mmc/A/", "/mnt/mmc/New", false);
  await started;
  await assert.rejects(jobs.startMove("/mnt/mmc/B/", "/mnt/mmc/A/B", false), /Another move/);
  await assert.rejects(jobs.startMove("/mnt/mmc/A/01.flac", "/mnt/mmc/B/moved.flac", false), /Another move/);
  assert.equal(jobs.isBusy("/mnt/mmc/New/01.flac"), true);
  release();
  assert.equal((await finish(first)).status, "done");
  assert.equal(jobs.isBusy("/mnt/mmc/New/"), false);
});

test("other writes can't touch a moving folder, and moves can't start under a write", async () => {
  fake.write("Old/01.flac", "1");
  fake.write("Old/02.flac", "2");
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let uploading!: () => void;
  const started = new Promise<void>((r) => (uploading = r));
  fake.onUpload = () => {
    uploading();
    return held;
  };
  const job = await jobs.startMove("/mnt/mmc/Old/", "/mnt/mmc/New", false);
  await started;
  const noop = async () => {};
  // Replacing an already-copied file, or a source file, would be lost or kept wrongly.
  await assert.rejects(jobs.writing(["/mnt/mmc/New/01.flac"], noop), (e: DeviceError) => e.code === "conflict");
  await assert.rejects(jobs.writing(["/mnt/mmc/Old/02.flac"], noop), (e: DeviceError) => e.code === "conflict");
  await jobs.writing(["/mnt/mmc/Elsewhere/x.flac"], noop); // unrelated: fine
  release();
  assert.equal((await finish(job)).status, "done");

  // And the other way round: no move starts on a folder being written to.
  let done!: () => void;
  const writing = jobs.writing(["/mnt/mmc/New/03.flac"], () => new Promise<void>((r) => (done = r)));
  await assert.rejects(jobs.startMove("/mnt/mmc/New/", "/mnt/mmc/Newer", false), (e: DeviceError) => e.code === "conflict");
  done();
  await writing;
});

test("a letter-case rename protects its temporary name too", async () => {
  fake.write("queen/01.mp3", "music");
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let stage2!: () => void;
  const inStage2 = new Promise<void>((r) => (stage2 = r));
  fake.onUpload = (target) => {
    if (!target.startsWith("/mnt/mmc/Queen/")) return; // stage one goes to the temporary name
    stage2();
    return held;
  };
  const job = await jobs.startMove("/mnt/mmc/queen/", "/mnt/mmc/Queen", false);
  await inStage2;
  const parked = fake.names("").find((n) => n.includes(".q2altft-"));
  assert.ok(parked, "the files are under the temporary name");
  assert.equal(jobs.isBusy(`/mnt/mmc/${parked}/01.mp3`), true);
  await assert.rejects(jobs.writing([`/mnt/mmc/${parked}`], async () => {}), (e: DeviceError) => e.code === "conflict");
  release();
  assert.equal((await finish(job)).status, "done");
  assert.deepEqual(fake.names(""), ["Queen"]);
});

test("a move counts as busy while it's still being planned", async () => {
  fake.write("Old/01.flac", "1");
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let planning!: () => void;
  const inPlanning = new Promise<void>((r) => (planning = r));
  fake.onRequest = (_m, pathname) => {
    if (pathname !== "/list") return;
    fake.onRequest = null;
    planning();
    return held;
  };
  const start = jobs.startMove("/mnt/mmc/Old/", "/mnt/mmc/New", false);
  await inPlanning;
  assert.equal(jobs.busy, true, "the player address can't change now");
  release();
  assert.equal((await finish(await start)).status, "done");
  assert.equal(jobs.busy, false);
});

test("a move that can't create its temporary folder fails cleanly", async (t) => {
  fake.write("Old/01.flac", "1");
  t.mock.method(fsp, "mkdtemp", async () => {
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  });
  const s = await finish(await jobs.startMove("/mnt/mmc/Old/", "/mnt/mmc/New", false));
  assert.equal(s.status, "failed");
  assert.match(s.error ?? "", /temporary folder/);
  assert.deepEqual(fake.names(""), ["Old"]);
  assert.equal(jobs.busy, false);
});
