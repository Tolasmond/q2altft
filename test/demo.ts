// Runs the app against a fake Q2 with a small sample library, for trying the UI
// (or developing it) without a real player:  npm run demo

import http from "node:http";
import zlib from "node:zlib";
import { createApp } from "../server/api.ts";
import { Q2Device } from "../server/device.ts";
import type { Options } from "../server/config.ts";
import { startFakeDevice } from "./fake-device.ts";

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
    fake.write(`${artist}/${album}/Folder.png`, gradientPng(240, shift(colors[0]), colors[1]));
    tracks.forEach((t, k) => {
      const size = 3_000_000 + ((n++ * 7919) % 9_000_000);
      fake.write(`${artist}/${album}/${String(k + 1).padStart(2, "0")} - ${t}.flac`, Buffer.alloc(size));
    });
    fake.write(`${artist}/${album}/${album}.cue`, `TITLE "${album}"\n`);
    i++;
  }
}
fake.write("Playlists/Road Trip.m3u8", "#EXTM3U\n");
fake.write(".sldp/0f76ed2720d44ddf0.jpg", Buffer.alloc(3211));

const opts: Options = { deviceUrl: fake.url, port: Number(process.env.PORT) || 8898, open: false, dev: true };
const device = new Q2Device(() => opts.deviceUrl);
const handle = createApp(device, opts);
http.createServer((req, res) => void handle(req, res)).listen(opts.port, "127.0.0.1", () => {
  console.log(`\n  Demo running at http://localhost:${opts.port} (fake player at ${fake.url})\n  Files live in ${fake.dir}\n`);
});
const shutdown = async () => {
  await fake.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
