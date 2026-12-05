import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Readable } from "node:stream";
import { Q2Device, type Entry } from "../server/device.ts";
import { CoverCache, SearchIndex } from "../server/library.ts";
import { CoverScanner, describeAlbum } from "../server/covers.ts";
import type { AlbumQuery, ArtworkFinder, FindResult } from "../server/artwork.ts";
import { startFakeDevice, type FakeDevice } from "./fake-device.ts";
import { mp3 } from "./fixtures.ts";

let fake: FakeDevice;
let device: Q2Device;

before(async () => {
  fake = await startFakeDevice();
  device = new Q2Device(() => fake.url);
  for (const a of ["One", "Two", "Three"]) fake.write(`Artist/${a}/01.mp3`, mp3({ artist: "Artist", album: a }));
});
after(() => fake.close());

const NONE: FindResult = { candidates: [], warnings: [] };
const BUSY: FindResult = { candidates: [], warnings: ["MusicBrainz is busy."] };

/** A finder whose answers the test decides. */
function stubFinder(answer: (q: AlbumQuery, call: number) => FindResult | Promise<FindResult>) {
  let calls = 0;
  const finder = { find: async (q: AlbumQuery) => answer(q, ++calls) } as unknown as ArtworkFinder;
  return { finder, calls: () => calls };
}

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 500; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

test("turning lookup off stops a running scan from going online", async () => {
  let online = true;
  const { finder, calls } = stubFinder(() => {
    online = false; // the user unticks "Album covers" during the first lookup
    return NONE;
  });
  const scanner = new CoverScanner(device, new SearchIndex(device), finder, () => online);
  scanner.start();
  await until(() => scanner.state.state === "done", "the scan to end");
  assert.equal(calls(), 1);
  const s = scanner.state;
  assert.equal(s.online, false);
  assert.match(s.warnings.join(" "), /turned off/);
  assert.equal(s.albums.filter((a) => a.status === "waiting").length, 2);
});

test("turning lookup off cancels the lookup in progress", async () => {
  let online = true;
  let calls = 0;
  const finder = {
    // Like a real lookup: only ends when its signal is cancelled.
    find: (_q: AlbumQuery, opts: { signal?: AbortSignal }) => {
      calls++;
      return new Promise<FindResult>((_resolve, reject) => {
        opts.signal?.addEventListener("abort", () => reject(new Error("Cancelled.")), { once: true });
      });
    },
  } as unknown as ArtworkFinder;
  const scanner = new CoverScanner(device, new SearchIndex(device), finder, () => online);
  scanner.start();
  await until(() => calls === 1, "the first lookup");
  online = false;
  scanner.stopLookups(); // what Settings does
  await until(() => scanner.state.state === "done", "the scan to end");
  const s = scanner.state;
  assert.equal(calls, 1);
  assert.equal(s.online, false);
  assert.match(s.warnings.join(" "), /turned off/);
  assert.ok(s.albums.every((a) => a.status === "waiting"));
});

test("a cancelled scan doesn't write into the next one", async () => {
  const held = deferred();
  const { finder, calls } = stubFinder(async (_q, call) => {
    if (call === 1) await held.promise; // ignores the cancel, like a slow request
    return NONE;
  });
  const scanner = new CoverScanner(device, new SearchIndex(device), finder, () => true);
  scanner.start();
  await until(() => calls() === 1, "the first lookup");
  scanner.start();
  await until(() => scanner.state.state === "done", "the second scan");
  held.resolve();
  await new Promise((r) => setTimeout(r, 30));
  const s = scanner.state;
  assert.equal(s.done, s.total, "the old run didn't count its late answer here");
  assert.ok(s.albums.every((a) => a.status === "no-match"));
});

test("the retry pass skips albums saved while it waited", async () => {
  const { finder, calls } = stubFinder(() => BUSY);
  const scanner = new CoverScanner(device, new SearchIndex(device), finder, () => true, { retryDelay: 300 });
  scanner.start();
  await until(() => calls() === 3, "the first pass");
  await until(() => scanner.state.albums.every((a) => a.status === "error"), "the first pass to finish");
  const saved = scanner.state.albums[0].folder;
  scanner.markSaved(saved);
  await until(() => scanner.state.state === "done", "the scan to end");
  assert.equal(calls(), 5, "only the two unsaved albums were retried");
  assert.equal(scanner.state.albums.find((a) => a.folder === saved)?.status, "saved");
});

test("cached tags belong to one player", async () => {
  const other = await startFakeDevice();
  try {
    const old = new Date("2001-01-01T00:00:00Z");
    // Same path, size and date on two players, different albums.
    fake.write("Same/Place/01.mp3", mp3({ album: "AAAA" }));
    other.write("Same/Place/01.mp3", mp3({ album: "BBBB" }));
    fs.utimesSync(`${fake.dir}/Same/Place/01.mp3`, old, old);
    fs.utimesSync(`${other.dir}/Same/Place/01.mp3`, old, old);
    assert.equal((await describeAlbum(device, "/mnt/mmc/Same/Place/")).album, "AAAA");
    assert.equal((await describeAlbum(new Q2Device(() => other.url), "/mnt/mmc/Same/Place/")).album, "BBBB");
  } finally {
    fs.rmSync(`${fake.dir}/Same`, { recursive: true, force: true });
    await other.close();
  }
});

// ------------------------------------------------------------------ library

const file = (path: string, size = 1): Entry => ({ name: path.slice(path.lastIndexOf("/") + 1), path, type: "file", size, mtime: 0 });
const folder = (path: string): Entry => ({ name: path.slice(0, -1).slice(path.slice(0, -1).lastIndexOf("/") + 1), path, type: "folder", size: null, mtime: 0 });

test("a cover that loaded across an invalidate isn't cached", async () => {
  let content = "OLD";
  let hold: Promise<void> | null = null;
  const stub = {
    list: async () => [file("/mnt/mmc/A/Folder.jpg")],
    download: async () => {
      const data = Buffer.from(content); // read now...
      if (hold) await hold; // ...delivered later
      return { stream: Readable.from([data]), size: data.length };
    },
  } as unknown as Q2Device;
  const covers = new CoverCache(stub);
  const held = deferred();
  hold = held.promise;
  const first = covers.get("/mnt/mmc/A/");
  await new Promise((r) => setTimeout(r, 10));
  content = "NEW"; // the cover is replaced while the old one is still loading
  covers.invalidate(["/mnt/mmc/A/"]);
  hold = null;
  held.resolve();
  assert.equal((await first)?.data.toString(), "OLD");
  assert.equal((await covers.get("/mnt/mmc/A/"))?.data.toString(), "NEW");
});

test("changes made while the search index is being built aren't lost", async () => {
  const tree = new Map<string, Entry[]>([
    ["/mnt/mmc/", [folder("/mnt/mmc/X/"), folder("/mnt/mmc/Y/")]],
    ["/mnt/mmc/X/", [file("/mnt/mmc/X/a.mp3")]],
    ["/mnt/mmc/Y/", [file("/mnt/mmc/Y/b.mp3")]],
  ]);
  const holdY = deferred();
  let listedX = false;
  const stub = {
    list: async (dir: string) => {
      if (dir === "/mnt/mmc/Y/") await holdY.promise;
      const out = [...(tree.get(dir) ?? [])];
      if (dir === "/mnt/mmc/X/") listedX = true;
      return out;
    },
  } as unknown as Q2Device;
  const index = new SearchIndex(stub);
  index.ensure();
  await until(() => listedX, "X to be crawled");
  // An upload lands in X after the crawl read it, while Y is still being read.
  tree.get("/mnt/mmc/X/")!.push(file("/mnt/mmc/X/new.mp3"));
  const refreshed = index.refresh(["/mnt/mmc/X/"]);
  holdY.resolve();
  await index.whenReady();
  await refreshed;
  assert.equal(index.search("new").total, 1);
});
