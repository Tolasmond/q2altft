import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../server/api.ts";
import { Q2Device } from "../server/device.ts";
import { ArtworkFinder } from "../server/artwork.ts";
import type { Options } from "../server/config.ts";
import { startFakeDevice, type FakeDevice } from "./fake-device.ts";
import { fakeJpeg, m4a, mp3, startFakeServices, type FakeServices } from "./fixtures.ts";

let fake: FakeDevice;
let svc: FakeServices;
let server: http.Server;
let base: string;
let opts: Options;
const H = { "X-Q2altft": "1", "Content-Type": "application/json" };
const q = (p: string) => encodeURIComponent(p);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: Response): Promise<any> => r.json();

before(async () => {
  fake = await startFakeDevice();
  // No cover, no embedded art: should be searched for.
  fake.write("Paul McCartney/All The Best/01 - Band On The Run.mp3", mp3({ artist: "Paul McCartney & Wings", album: "All The Best" }));
  fake.write("Paul McCartney/All The Best/02 - Jet.mp3", mp3({ artist: "Paul McCartney & Wings", album: "All The Best" }));
  // No cover, but art inside the music: listed, not searched.
  fake.write("Holly Humberstone/Deep End/01 - Deep End.mp3", mp3({ artist: "Holly Humberstone", album: "Deep End", picture: fakeJpeg() }));
  // No tags at all: folder names are used. Disc marker is dropped.
  fake.write("Lissie/Live EP [Disc 1]/01.m4a", m4a({}));
  // Has a cover already: not listed.
  fake.write("Queen/Innuendo/01 Innuendo.mp3", mp3({ album: "Innuendo" }));
  fake.write("Queen/Innuendo/Folder.jpg", fakeJpeg());
  svc = await startFakeServices([
    { id: "rg1", artist: "Paul McCartney", title: "All the Best!", year: "1987", mb: true },
    { id: "rg3", artist: "Lissie", title: "Live EP", year: "2009", itunes: true },
  ]);
  const finder = new ArtworkFinder({
    userAgent: "test", endpoints: { musicbrainz: svc.url, coverArtArchive: svc.url, itunes: svc.url },
    extraImageHosts: ["127.0.0.1"], musicbrainzInterval: 0, itunesInterval: 0,
  });
  opts = { deviceUrl: fake.url, port: 0, open: false, dev: false, onlineArtwork: true };
  const device = new Q2Device(() => opts.deviceUrl);
  server = http.createServer(createApp(device, opts, { finder }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  opts.port = (server.address() as AddressInfo).port;
  base = `http://localhost:${opts.port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await fake.close();
  await svc.close();
});

test("describes an album from its tags and folder names", async () => {
  let r = await json(await fetch(`${base}/api/artwork/album?path=${q("/mnt/mmc/Paul McCartney/All The Best/")}`));
  assert.equal(r.album.artist, "Paul McCartney", "the folder (album artist) beats the track artist");
  assert.equal(r.album.album, "All The Best");
  assert.equal(r.album.embeddedArt, false);
  assert.equal(r.album.cover, null);
  r = await json(await fetch(`${base}/api/artwork/album?path=${q("/mnt/mmc/Lissie/Live EP [Disc 1]/")}`));
  assert.deepEqual([r.album.artist, r.album.album], ["Lissie", "Live EP"]);
  r = await json(await fetch(`${base}/api/artwork/album?path=${q("/mnt/mmc/Queen/Innuendo/")}`));
  assert.equal(r.album.cover, "Folder.jpg");
});

test("search returns candidates; the image proxy only serves allowed hosts", async () => {
  let r = await fetch(`${base}/api/artwork/search`, { method: "POST", headers: H, body: JSON.stringify({ artist: "Paul McCartney", album: "All The Best" }) });
  const { candidates } = await json(r);
  assert.equal(candidates[0].album, "All the Best!");
  r = await fetch(`${base}/api/artwork/image?src=${q(candidates[0].imageUrl)}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/jpeg");
  r = await fetch(`${base}/api/artwork/image?src=${q("http://192.168.4.1/router.jpg")}`);
  assert.equal(r.status, 403);
  r = await fetch(`${base}/api/artwork/search`, { method: "POST", headers: H, body: JSON.stringify({ artist: "x", album: "" }) });
  assert.equal(r.status, 400);
});

test("online lookups can be switched off", async () => {
  opts.onlineArtwork = false;
  try {
    const r = await fetch(`${base}/api/artwork/search`, { method: "POST", headers: H, body: JSON.stringify({ artist: "a", album: "b" }) });
    assert.equal(r.status, 403);
    assert.equal((await json(r)).error.code, "artwork-disabled");
  } finally {
    opts.onlineArtwork = true;
  }
});

test("saving a cover writes Folder.jpg, refuses progressive JPEGs and asks before replacing", async () => {
  const put = (body: Buffer, replace = false, folder = "/mnt/mmc/Paul McCartney/All The Best/") =>
    fetch(`${base}/api/artwork?folder=${q(folder)}${replace ? "&replace=1" : ""}`, { method: "PUT", headers: { "X-Q2altft": "1" }, body });
  let r = await put(fakeJpeg(500, 500, true));
  assert.equal(r.status, 422);
  assert.ok(!fake.exists("Paul McCartney/All The Best/Folder.jpg"));
  r = await put(Buffer.from("not a jpeg"));
  assert.equal(r.status, 422);

  const cover = fakeJpeg(500, 500, false, 3000);
  r = await put(cover);
  assert.equal(r.status, 201);
  assert.deepEqual(fake.read("Paul McCartney/All The Best/Folder.jpg"), cover);

  r = await put(fakeJpeg(400, 400));
  assert.equal(r.status, 409);
  assert.equal((await json(r)).error.existing, "Folder.jpg");
  r = await put(fakeJpeg(400, 400), true);
  assert.equal(r.status, 201);
  assert.equal(fake.read("Paul McCartney/All The Best/Folder.jpg")!.length, fakeJpeg(400, 400).length);

  // The browser's cover endpoint picks it up straight away.
  r = await fetch(`${base}/api/cover?path=${q("/mnt/mmc/Paul McCartney/All The Best/")}`);
  assert.equal(r.status, 200);

  r = await put(fakeJpeg(), false, "/mnt/mmc/");
  assert.equal(r.status, 400);
  // Remove it again for the scan test below.
  await fetch(`${base}/api/delete`, { method: "POST", headers: H, body: JSON.stringify({ paths: ["/mnt/mmc/Paul McCartney/All The Best/Folder.jpg"] }) });
});

test("the scan lists albums without covers and finds matches", async () => {
  let r = await fetch(`${base}/api/artwork/scan`, { method: "POST", headers: H, body: JSON.stringify({ rescanCard: true }) });
  assert.equal(r.status, 202);
  let scan;
  for (let i = 0; i < 100; i++) {
    scan = (await json(await fetch(`${base}/api/artwork/scan`))).scan;
    if (["done", "failed"].includes(scan.state)) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.equal(scan.state, "done", scan.error ?? "");
  assert.equal(scan.albumCount, 4);
  const by = Object.fromEntries(scan.albums.map((a: { name: string }) => [a.name, a]));
  assert.deepEqual(Object.keys(by).sort(), ["All The Best", "Deep End", "Live EP [Disc 1]"]);
  assert.equal(by["Deep End"].status, "skipped");
  assert.equal(by["Deep End"].embeddedArt, true);
  assert.equal(by["All The Best"].status, "found");
  assert.equal(by["All The Best"].candidates[0].source, "musicbrainz");
  assert.equal(by["Live EP [Disc 1]"].status, "found");
  assert.equal(by["Live EP [Disc 1]"].candidates[0].source, "itunes");

  // Saving one marks it in the scan.
  r = await fetch(`${base}/api/artwork?folder=${q("/mnt/mmc/Lissie/Live EP [Disc 1]/")}`, { method: "PUT", headers: { "X-Q2altft": "1" }, body: fakeJpeg() });
  assert.equal(r.status, 201);
  scan = (await json(await fetch(`${base}/api/artwork/scan`))).scan;
  assert.equal(scan.albums.find((a: { name: string }) => a.name === "Live EP [Disc 1]").status, "saved");
});

test("saving needs the client header like every other change", async () => {
  const r = await fetch(`${base}/api/artwork?folder=${q("/mnt/mmc/Queen/Innuendo/")}&replace=1`, { method: "PUT", body: fakeJpeg() });
  assert.equal(r.status, 403);
});
