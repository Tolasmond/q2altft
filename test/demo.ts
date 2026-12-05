// Runs the app against a fake Q2 with a small sample library, for trying the UI
// (or developing it) without a real player:  npm run demo

import http from "node:http";
import zlib from "node:zlib";
import { createApp } from "../server/api.ts";
import { Q2Device } from "../server/device.ts";
import type { Options } from "../server/config.ts";
import { ArtworkFinder } from "../server/artwork.ts";
import { startFakeDevice } from "./fake-device.ts";
import { mp3, startFakeServices } from "./fixtures.ts";

/** A solid two-colour diagonal gradient PNG, so album tiles have something to show. */
function gradientPng(size: number, a: [number, number, number], b: [number, number, number]): Buffer {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * size);
      const o = y * (size * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(a[c] + (b[c] - a[c]) * t);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const LIBRARY: Record<string, { albums: Record<string, string[]>; colors: [number, number, number][] }> = {
  "Aurora Fields": { albums: { "Northern Lights": ["Dawn", "Glacier", "Polar Night", "Aurora"], "Low Sun": ["Morning", "Drift"] }, colors: [[46, 196, 182], [24, 56, 120]] },
  "The Copper Kettles": { albums: { "Steam": ["Boil Over", "Whistle", "Simmer"] }, colors: [[234, 140, 60], [120, 40, 30]] },
  "Mono Lake": { albums: { "Salt Flats": ["Mirage", "Tufa", "Brine Shrimp", "Evaporation"], "Live at the Shore": ["Intro", "Mirage (Live)"] }, colors: [[160, 120, 220], [30, 20, 60]] },
  "Night Ferry": { albums: { "Crossing": ["Departure", "Open Water", "Fog Horn"] }, colors: [[30, 40, 60], [220, 200, 120]] },
  "Velvet Static": { albums: { "Signal": ["Carrier", "Noise Floor", "Squelch"] }, colors: [[230, 80, 120], [60, 20, 80]] },
};

const fake = await startFakeDevice();
let n = 0;
for (const [artist, { albums, colors }] of Object.entries(LIBRARY)) {
  let i = 0;
  for (const [album, tracks] of Object.entries(albums)) {
    const shift = (c: [number, number, number]) => c.map((v) => Math.min(255, v + i * 40)) as [number, number, number];
    // One album is left without a cover, for "Missing covers".
    if (album !== "Low Sun") fake.write(`${artist}/${album}/Folder.png`, gradientPng(240, shift(colors[0]), colors[1]));
    tracks.forEach((t, k) => {
      const size = 3_000_000 + ((n++ * 7919) % 9_000_000);
      fake.write(`${artist}/${album}/${String(k + 1).padStart(2, "0")} - ${t}.flac`, Buffer.alloc(size));
    });
    fake.write(`${artist}/${album}/${album}.cue`, `TITLE "${album}"\n`);
    i++;
  }
}
fake.write("Playlists/Road Trip.m3u8", "#EXTM3U\n");

// Albums without covers, for "Missing covers". The fake MusicBrainz/iTunes below
// knows some of them.
for (const [folder, tracks] of Object.entries({
  "Glass Harbor/Tidal": ["Undertow", "Breakwater", "Slack Tide"],
  "Paper Lanterns/Night Market": ["Lantern Row", "Steam Buns"],
  "Paper Lanterns/Night Market (Live) [Disc 2]": ["Lantern Row (Live)"],
  "Static Bloom/Untitled Demos": ["Demo 1", "Demo 2"],
})) {
  const [artist, album] = folder.split("/");
  tracks.forEach((t, k) => fake.write(`${folder}/${String(k + 1).padStart(2, "0")} - ${t}.mp3`, mp3({ artist, album }, 400_000)));
}
fake.write("Velvet Static/B-Sides/01 - Feedback.mp3", mp3({ artist: "Velvet Static", album: "B-Sides", picture: gradientPng(64, [200, 60, 90], [40, 10, 60]) }));

const services = await startFakeServices([
  { id: "tidal", artist: "Glass Harbor", title: "Tidal", year: "2019", mb: true, itunes: true, image: gradientPng(600, [40, 120, 200], [10, 30, 70]) },
  { id: "lowsun", artist: "Aurora Fields", title: "Low Sun", year: "2021", mb: true, image: gradientPng(600, [250, 190, 90], [120, 50, 40]) },
  { id: "market", artist: "Paper Lanterns", title: "Night Market", year: "2022", itunes: true, image: gradientPng(600, [230, 70, 50], [60, 20, 40]) },
  { id: "marketlive", artist: "Paper Lanterns", title: "Night Market Live in Osaka", year: "2023", itunes: true, image: gradientPng(600, [240, 150, 60], [90, 30, 30]) },
  { id: "bsides", artist: "Velvet Static", title: "B-Sides", year: "2018", mb: true, image: gradientPng(600, [230, 80, 120], [20, 20, 40]) },
]);
const finder = new ArtworkFinder({
  userAgent: "Q2Transfer-demo",
  endpoints: { musicbrainz: services.url, coverArtArchive: services.url, itunes: services.url },
  extraImageHosts: ["127.0.0.1"],
  musicbrainzInterval: 300,
  itunesInterval: 300,
});
fake.write(".sldp/0f76ed2720d44ddf0.jpg", Buffer.alloc(3211));

const opts: Options = { deviceUrl: fake.url, port: Number(process.env.PORT) || 8898, open: false, dev: true, onlineArtwork: true };
const device = new Q2Device(() => opts.deviceUrl);
const handle = createApp(device, opts, { finder });
http.createServer((req, res) => void handle(req, res)).listen(opts.port, "127.0.0.1", () => {
  console.log(`\n  Demo running at http://localhost:${opts.port} (fake player at ${fake.url})\n  Files live in ${fake.dir}\n`);
});
const shutdown = async () => {
  await services.close();
  await fake.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
