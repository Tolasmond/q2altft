import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../server/api.ts";
import { Q2Device } from "../server/device.ts";
import type { Options } from "../server/config.ts";
import { startFakeDevice, type FakeDevice } from "./fake-device.ts";

let fake: FakeDevice;
let server: http.Server;
let base: string;
const H = { "X-Q2altft": "1", "Content-Type": "application/json" };

before(async () => {
  fake = await startFakeDevice();
  fake.write("Queen/Innuendo/01 Innuendo.mp3", "0123456789");
  fake.write("Queen/Innuendo/Folder.jpg", "JPEGDATA");
  fake.write("Radiohead/OK Computer/01 Airbag.flac", "flac");
  fake.write(".sldp/cache.jpg", "x");
  const opts: Options = { deviceUrl: fake.url, port: 0, open: false, dev: false };
  const device = new Q2Device(() => opts.deviceUrl);
  server = http.createServer(createApp(device, opts));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  opts.port = (server.address() as AddressInfo).port;
  base = `http://localhost:${opts.port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await fake.close();
});

const q = (p: string) => encodeURIComponent(p);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: Response): Promise<any> => r.json();

test("list returns entries", async () => {
  const r = await fetch(`${base}/api/list?path=${q("/mnt/mmc/Queen/Innuendo/")}`);
  const body = await json(r);
  assert.equal(r.status, 200);
  assert.deepEqual(body.entries.map((e: { name: string }) => e.name).sort(), ["01 Innuendo.mp3", "Folder.jpg"]);
});

test("missing folder is a 404 with a message", async () => {
  const r = await fetch(`${base}/api/list?path=${q("/mnt/mmc/Nope/")}`);
  assert.equal(r.status, 404);
  assert.match((await json(r)).error.message, /doesn't exist/);
});

test("paths outside the card are rejected", async () => {
  const r = await fetch(`${base}/api/list?path=${q("/etc/")}`);
  assert.equal(r.status, 400);
});

test("state-changing requests need the client header and a loopback Host", async () => {
  let r = await fetch(`${base}/api/folder`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ parent: "/mnt/mmc/", name: "X" }),
  });
  assert.equal(r.status, 403);
  r = await fetch(`${base}/api/folder`, {
    method: "POST", headers: { ...H, Origin: "https://evil.example" }, body: JSON.stringify({ parent: "/mnt/mmc/", name: "X" }),
  });
  assert.equal(r.status, 403);
  const status = await new Promise<number>((resolve) => {
    http.get(`${base}/api/list?path=${q("/mnt/mmc/")}`, { headers: { Host: "evil.example" } }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
  });
  assert.equal(status, 403);
  assert.ok(!fake.exists("X"));
});

test("upload, conflict check, and overwrite", async () => {
  const put = (overwrite = false) => fetch(
    `${base}/api/upload?folder=${q("/mnt/mmc/New/Album/")}&name=${q("01 A+B.flac")}${overwrite ? "&overwrite=1" : ""}`,
    { method: "PUT", headers: { "X-Q2altft": "1" }, body: "hello" },
  );
  let r = await put();
  assert.equal(r.status, 201);
  assert.equal(fake.read("New/Album/01 A+B.flac")?.toString(), "hello");

  r = await fetch(`${base}/api/upload/check`, {
    method: "POST", headers: H, body: JSON.stringify({ folder: "/mnt/mmc/New/Album/", names: ["01 a+b.FLAC", "other.mp3"] }),
  });
  assert.deepEqual((await json(r)).conflicts.map((c: { name: string }) => c.name), ["01 a+b.FLAC"]);

  // With sizes: a same-size file is "same" (skippable), a different size is not.
  r = await fetch(`${base}/api/upload/check`, {
    method: "POST", headers: H, body: JSON.stringify({
      folder: "/mnt/mmc/New/Album/",
      files: [{ name: "01 a+b.FLAC", size: 5 }, { name: "other.mp3", size: 5 }],
    }),
  });
  assert.deepEqual((await json(r)).conflicts, [{ name: "01 a+b.FLAC", type: "file", size: 5, same: true }]);
  r = await fetch(`${base}/api/upload/check`, {
    method: "POST", headers: H, body: JSON.stringify({ folder: "/mnt/mmc/New/Album/", files: [{ name: "01 A+B.flac", size: 3 }] }),
  });
  assert.deepEqual((await json(r)).conflicts, [{ name: "01 A+B.flac", type: "file", size: 5, same: false }]);
  r = await fetch(`${base}/api/upload/check`, {
    method: "POST", headers: H, body: JSON.stringify({ folder: "/mnt/mmc/New/", files: [{ name: "Album", size: 0 }] }),
  });
  assert.equal((await json(r)).conflicts[0].same, false, "a folder never counts as the same file");

  r = await put();
  assert.equal(r.status, 409);
  r = await put(true);
  assert.equal(r.status, 201);

  r = await fetch(`${base}/api/upload?folder=${q("/mnt/mmc/")}&name=a.txt`, { method: "PUT", headers: { "X-Q2altft": "1" }, body: "x" });
  assert.equal(r.status, 415);
});

test("file download with Range emulation", async () => {
  const p = q("/mnt/mmc/Queen/Innuendo/01 Innuendo.mp3");
  let r = await fetch(`${base}/api/file?path=${p}`);
  assert.equal(r.headers.get("content-type"), "audio/mpeg");
  assert.equal(await r.text(), "0123456789");
  r = await fetch(`${base}/api/file?path=${p}`, { headers: { Range: "bytes=3-5" } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("content-range"), "bytes 3-5/10");
  assert.equal(await r.text(), "345");
  r = await fetch(`${base}/api/file?path=${p}`, { headers: { Range: "bytes=7-" } });
  assert.equal(await r.text(), "789");
  r = await fetch(`${base}/api/file?path=${p}&download=1`);
  assert.match(r.headers.get("content-disposition") ?? "", /attachment/);
  await r.arrayBuffer();
});

test("covers: album folder, artist folder falls back to an album, none -> 204", async () => {
  let r = await fetch(`${base}/api/cover?path=${q("/mnt/mmc/Queen/Innuendo/")}`);
  assert.equal(await r.text(), "JPEGDATA");
  r = await fetch(`${base}/api/cover?path=${q("/mnt/mmc/Queen/")}`);
  assert.equal(await r.text(), "JPEGDATA");
  r = await fetch(`${base}/api/cover?path=${q("/mnt/mmc/Radiohead/")}`);
  assert.equal(r.status, 204);
});

test("search builds an index and hides dot-folders by default", async () => {
  let body: { status: { state: string }; results: { name: string }[] } = { status: { state: "" }, results: [] };
  for (let i = 0; i < 100; i++) {
    body = await json(await fetch(`${base}/api/search?q=${q("innuendo")}`));
    if (body.status.state === "ready") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(body.status.state, "ready");
  assert.deepEqual(body.results.map((e) => e.name), ["Innuendo", "01 Innuendo.mp3"]);
  body = await json(await fetch(`${base}/api/search?q=cache`));
  assert.equal(body.results.length, 0);
  body = await json(await fetch(`${base}/api/search?q=cache&hidden=1`));
  assert.equal(body.results.length, 1);
});

test("rename via the move endpoint and job polling; search sees the change", async () => {
  let r = await fetch(`${base}/api/move`, {
    method: "POST", headers: H, body: JSON.stringify({ from: "/mnt/mmc/Radiohead/OK Computer/", newName: "OK Computer (1997)" }),
  });
  assert.equal(r.status, 202);
  const { job } = await json(r);
  let state = job;
  while (state.status === "running") {
    await new Promise((res) => setTimeout(res, 10));
    state = (await json(await fetch(`${base}/api/jobs/${job.id}`))).job;
  }
  assert.equal(state.status, "done", state.error);
  assert.deepEqual(fake.names("Radiohead"), ["OK Computer (1997)"]);

  await new Promise((res) => setTimeout(res, 100));
  const body = await json(await fetch(`${base}/api/search?q=${q("1997")}`));
  assert.ok(body.results.some((e: { name: string }) => e.name === "OK Computer (1997)"));
});

test("move a file to another folder", async () => {
  fake.write("Loose/track.mp3", "t");
  const r = await fetch(`${base}/api/move`, {
    method: "POST", headers: H, body: JSON.stringify({ from: "/mnt/mmc/Loose/track.mp3", toFolder: "/mnt/mmc/Queen/" }),
  });
  const { job } = await json(r);
  let state = job;
  while (state.status === "running") {
    await new Promise((res) => setTimeout(res, 10));
    state = (await json(await fetch(`${base}/api/jobs/${job.id}`))).job;
  }
  assert.equal(state.status, "done", state.error);
  assert.ok(fake.exists("Queen/track.mp3"));
});

test("create folder and delete several items", async () => {
  let r = await fetch(`${base}/api/folder`, { method: "POST", headers: H, body: JSON.stringify({ parent: "/mnt/mmc/", name: "Temp" }) });
  assert.equal(r.status, 201);
  r = await fetch(`${base}/api/folder`, { method: "POST", headers: H, body: JSON.stringify({ parent: "/mnt/mmc/", name: "temp" }) });
  assert.equal(r.status, 409);
  fake.write("Temp/a.mp3", "a");
  r = await fetch(`${base}/api/delete`, {
    method: "POST", headers: H, body: JSON.stringify({ paths: ["/mnt/mmc/Temp/", "/mnt/mmc/missing.mp3", "/mnt/mmc/"] }),
  });
  const { results } = await json(r);
  assert.deepEqual(results.map((x: { ok: boolean }) => x.ok), [true, false, false]);
  assert.ok(!fake.exists("Temp"));
});

test("search doesn't show files that a move took out of a folder that still exists", async () => {
  fake.write("Mono/Salt/01 Mirage.flac", "m");
  fake.write("Mono/Salt/notes.txt", "keep");
  await json(await fetch(`${base}/api/search/rescan`, { method: "POST", headers: H }));
  for (let i = 0; i < 100; i++) {
    const b = await json(await fetch(`${base}/api/search?q=mirage`));
    if (b.status.state === "ready") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const r = await fetch(`${base}/api/move`, {
    method: "POST", headers: H, body: JSON.stringify({ from: "/mnt/mmc/Mono/Salt/", newName: "Salt 2", force: true }),
  });
  const { job } = await json(r);
  let state = job;
  while (state.status === "running") {
    await new Promise((res) => setTimeout(res, 10));
    state = (await json(await fetch(`${base}/api/jobs/${job.id}`))).job;
  }
  assert.equal(state.status, "done", state.error);
  await new Promise((res) => setTimeout(res, 150));
  const body = await json(await fetch(`${base}/api/search?q=mirage`));
  assert.deepEqual(body.results.map((e: { path: string }) => e.path), ["/mnt/mmc/Mono/Salt 2/01 Mirage.flac"]);
});

test("while a move runs: its files can't be deleted and the player address can't change", async () => {
  fake.write("Move/Me/01.mp3", "1");
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let uploading!: () => void;
  const started = new Promise<void>((r) => (uploading = r));
  fake.onUpload = () => {
    uploading();
    return held;
  };
  try {
    let r = await fetch(`${base}/api/move`, {
      method: "POST", headers: H, body: JSON.stringify({ from: "/mnt/mmc/Move/Me/", newName: "Moved" }),
    });
    assert.equal(r.status, 202);
    const { job } = await json(r);
    await started;

    r = await fetch(`${base}/api/delete`, { method: "POST", headers: H, body: JSON.stringify({ paths: ["/mnt/mmc/Move/Me/01.mp3"] }) });
    const del = await json(r);
    assert.equal(del.results[0].ok, false);
    assert.match(del.results[0].error, /being moved/);

    // Nor can files be uploaded into it (or its new name).
    for (const folder of ["/mnt/mmc/Move/Me/", "/mnt/mmc/Move/Moved/"]) {
      r = await fetch(`${base}/api/upload?folder=${q(folder)}&name=01.mp3&overwrite=1`, {
        method: "PUT", headers: { "X-Q2altft": "1" }, body: "mine",
      });
      assert.equal(r.status, 409);
    }

    // Refused before anything is saved, so config.json isn't touched.
    r = await fetch(`${base}/api/config`, { method: "PUT", headers: H, body: JSON.stringify({ deviceUrl: "192.168.250.250:8888" }) });
    assert.equal(r.status, 409);
    assert.equal((await json(r)).error.code, "busy");

    release();
    for (let i = 0; i < 200; i++) {
      const s = (await json(await fetch(`${base}/api/jobs/${job.id}`))).job;
      if (s.status !== "running") {
        assert.equal(s.status, "done", s.error ?? "");
        break;
      }
      await new Promise((res) => setTimeout(res, 10));
    }
    assert.equal(fake.read("Move/Moved/01.mp3")?.toString(), "1");
  } finally {
    release();
    fake.onUpload = null;
  }
});

test("while an upload runs, the player address can't change", async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let uploading!: () => void;
  const started = new Promise<void>((r) => (uploading = r));
  fake.onUpload = () => {
    uploading();
    return held;
  };
  try {
    const upload = fetch(`${base}/api/upload?folder=${q("/mnt/mmc/Up/")}&name=a.mp3`, {
      method: "PUT", headers: { "X-Q2altft": "1" }, body: "abc",
    });
    await started;
    const r = await fetch(`${base}/api/config`, { method: "PUT", headers: H, body: JSON.stringify({ deviceUrl: "192.168.250.250:8888" }) });
    assert.equal(r.status, 409);
    release();
    assert.equal((await upload).status, 201);
  } finally {
    release();
    fake.onUpload = null;
  }
});
