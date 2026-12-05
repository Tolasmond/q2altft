// Builders for tagged audio files and JPEGs, and a fake MusicBrainz / Cover Art
// Archive / iTunes server, for the cover-finder tests and the demo.

import http from "node:http";
import type { AddressInfo } from "node:net";

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const synchsafe = (n: number) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

/** A minimal baseline (or progressive) JPEG header with the given size. Not a decodable image. */
export function fakeJpeg(width = 500, height = 500, progressive = false, padding = 100): Buffer {
  const sof = Buffer.from([0xff, progressive ? 0xc2 : 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(padding, 0x11), Buffer.from([0xff, 0xd9])]);
}

export interface Tags {
  artist?: string;
  albumArtist?: string;
  album?: string;
  mbReleaseGroupId?: string;
  mbReleaseId?: string;
  picture?: Buffer;
}

/** An MP3 that's just an ID3v2.3 tag (UTF-16 text) followed by some fake audio. */
export function mp3(tags: Tags, audioBytes = 2000): Buffer {
  const text = (s: string) => Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(s, "utf16le")]);
  const frame = (id: string, data: Buffer) => Buffer.concat([Buffer.from(id), u32(data.length), Buffer.from([0, 0]), data]);
  const frames: Buffer[] = [];
  if (tags.artist) frames.push(frame("TPE1", text(tags.artist)));
  if (tags.albumArtist) frames.push(frame("TPE2", text(tags.albumArtist)));
  if (tags.album) frames.push(frame("TALB", text(tags.album)));
  const txxx = (desc: string, v: string) => frame("TXXX", Buffer.concat([Buffer.from([3]), Buffer.from(desc + "\0" + v, "utf8")]));
  if (tags.mbReleaseGroupId) frames.push(txxx("MusicBrainz Release Group Id", tags.mbReleaseGroupId));
  if (tags.mbReleaseId) frames.push(txxx("MusicBrainz Album Id", tags.mbReleaseId));
  if (tags.picture) {
    frames.push(frame("APIC", Buffer.concat([Buffer.from([0]), Buffer.from("image/jpeg\0", "latin1"), Buffer.from([3, 0]), tags.picture])));
  }
  const body = Buffer.concat([...frames, Buffer.alloc(64)]); // plus padding
  const header = Buffer.concat([Buffer.from("ID3"), Buffer.from([3, 0, 0]), synchsafe(body.length)]);
  return Buffer.concat([header, body, Buffer.alloc(audioBytes, 0xfb)]);
}

/** An ID3v2.4 MP3 with UTF-8 text and synchsafe frame sizes. */
export function mp3v24(tags: Tags): Buffer {
  const frame = (id: string, data: Buffer) => Buffer.concat([Buffer.from(id), synchsafe(data.length), Buffer.from([0, 0]), data]);
  const text = (s: string) => Buffer.concat([Buffer.from([3]), Buffer.from(s, "utf8")]);
  const frames: Buffer[] = [];
  if (tags.artist) frames.push(frame("TPE1", text(tags.artist)));
  if (tags.album) frames.push(frame("TALB", text(tags.album)));
  if (tags.picture) frames.push(frame("APIC", Buffer.concat([Buffer.from([3]), Buffer.from("image/jpeg\0"), Buffer.from([3, 0]), tags.picture])));
  const body = Buffer.concat(frames);
  return Buffer.concat([Buffer.from("ID3"), Buffer.from([4, 0, 0]), synchsafe(body.length), body, Buffer.alloc(500)]);
}

export function flac(tags: Tags): Buffer {
  const block = (type: number, data: Buffer, last: boolean) =>
    Buffer.concat([Buffer.from([(last ? 0x80 : 0) | type]), u32(data.length).subarray(1), data]);
  const comments: string[] = [];
  if (tags.artist) comments.push(`ARTIST=${tags.artist}`);
  if (tags.albumArtist) comments.push(`ALBUMARTIST=${tags.albumArtist}`);
  if (tags.album) comments.push(`ALBUM=${tags.album}`);
  if (tags.mbReleaseGroupId) comments.push(`MUSICBRAINZ_RELEASEGROUPID=${tags.mbReleaseGroupId}`);
  const vendor = Buffer.from("test");
  const vc = Buffer.concat([
    u32le(vendor.length), vendor, u32le(comments.length),
    ...comments.flatMap((c) => [u32le(Buffer.byteLength(c)), Buffer.from(c)]),
  ]);
  const blocks = [block(0, Buffer.alloc(34), false), block(4, vc, !tags.picture)];
  if (tags.picture) blocks.push(block(6, Buffer.concat([u32(3), Buffer.alloc(28), tags.picture]), true));
  return Buffer.concat([Buffer.from("fLaC"), ...blocks, Buffer.alloc(1000, 0xff)]);
}

/** An M4A with moov before (or after) mdat. */
export function m4a(tags: Tags, moovFirst = true, mdatBytes = 1000): Buffer {
  const atom = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(body.length + 8), Buffer.from(type, "latin1"), body]);
  };
  const data = (v: Buffer, type = 1) => atom("data", u32(type), u32(0), v);
  const items: Buffer[] = [];
  if (tags.album) items.push(atom("©alb", data(Buffer.from(tags.album))));
  if (tags.artist) items.push(atom("©ART", data(Buffer.from(tags.artist))));
  if (tags.albumArtist) items.push(atom("aART", data(Buffer.from(tags.albumArtist))));
  if (tags.mbReleaseId) {
    items.push(atom("----", atom("mean", u32(0), Buffer.from("com.apple.iTunes")), atom("name", u32(0), Buffer.from("MusicBrainz Album Id")),
      data(Buffer.from(tags.mbReleaseId))));
  }
  if (tags.picture) items.push(atom("covr", data(tags.picture, 13)));
  const moov = atom("moov", atom("mvhd", Buffer.alloc(100)), atom("udta", atom("meta", u32(0), atom("hdlr", Buffer.alloc(25)), atom("ilst", ...items))));
  const ftyp = atom("ftyp", Buffer.from("M4A "), u32(0), Buffer.from("M4A mp42isom"));
  const mdat = atom("mdat", Buffer.alloc(mdatBytes));
  return moovFirst ? Buffer.concat([ftyp, moov, mdat]) : Buffer.concat([ftyp, mdat, moov]);
}

export async function* chunked(b: Buffer, size = 997): AsyncIterable<Buffer> {
  for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size);
}

// ------------------------------------------------------------------ fake services

export interface FakeAlbum {
  id: string;
  artist: string;
  title: string;
  year: string;
  /** Present on MusicBrainz (with a cover). */
  mb?: boolean;
  /** Present on iTunes. */
  itunes?: boolean;
  image?: Buffer;
}

export interface FakeServices {
  url: string;
  requests: { path: string; userAgent: string | undefined }[];
  /** Answer the next n MusicBrainz searches with 503 "busy". */
  busy(n: number): void;
  close(): Promise<void>;
}

/**
 * Pretends to be MusicBrainz (/ws/2/release-group), the Cover Art Archive
 * (/release-group/:id, images redirect like the real archive) and iTunes (/search).
 */
export async function startFakeServices(albums: FakeAlbum[]): Promise<FakeServices> {
  const requests: FakeServices["requests"] = [];
  let base = "";
  let busy = 0;
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2);
  const matches = (q: string, a: FakeAlbum) => {
    const qw = new Set(words(q));
    return words(a.title).some((w) => qw.has(w));
  };
  const json = (res: http.ServerResponse, body: unknown) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    requests.push({ path: url.pathname + url.search, userAgent: req.headers["user-agent"] });
    if (url.pathname === "/ws/2/release-group/") {
      if (busy > 0) {
        busy--;
        res.writeHead(503, { "Retry-After": "1" });
        return res.end();
      }
      const q = url.searchParams.get("query") ?? "";
      const hits = albums.filter((a) => a.mb && matches(q, a));
      return json(res, {
        "release-groups": hits.map((a) => ({
          id: a.id, title: a.title, "primary-type": "Album", "secondary-types": [], "first-release-date": a.year,
          "artist-credit": [{ name: a.artist }], score: 100,
        })),
      });
    }
    let m = /^\/release(?:-group)?\/([^/]+)$/.exec(url.pathname);
    if (m) {
      const a = albums.find((x) => x.id === m![1] && x.mb);
      if (!a) {
        res.writeHead(404);
        return res.end();
      }
      return json(res, {
        images: [{ front: true, image: `${base}/caa/${a.id}.jpg`, thumbnails: { "250": `${base}/caa/${a.id}-250.jpg`, "500": `${base}/caa/${a.id}-500.jpg` } }],
      });
    }
    if (url.pathname === "/search") {
      const term = url.searchParams.get("term") ?? "";
      const hits = albums.filter((a) => a.itunes && matches(term, a));
      return json(res, {
        results: hits.map((a, i) => ({
          collectionId: 1000 + i, collectionName: a.title, artistName: a.artist, releaseDate: `${a.year}-01-01T00:00:00Z`,
          trackCount: 10, artworkUrl100: `${base}/it/${a.id}/100x100bb.jpg`,
        })),
      });
    }
    // Cover Art Archive images redirect to the archive's storage.
    m = /^\/caa\/([^/]+)\.jpg$/.exec(url.pathname);
    if (m) {
      res.writeHead(307, { Location: `/store/${m[1]}.jpg` });
      return res.end();
    }
    m = /^\/(?:store|it)\/([^/-]+)/.exec(url.pathname);
    if (m) {
      const a = albums.find((x) => x.id === m![1]);
      if (a) {
        const img = a.image ?? fakeJpeg();
        const type = img[0] === 0x89 ? "image/png" : "image/jpeg";
        res.writeHead(200, { "Content-Type": type, "Content-Length": img.length });
        return res.end(img);
      }
    }
    if (url.pathname === "/escape") {
      res.writeHead(302, { Location: "http://example.com/cover.jpg" });
      return res.end();
    }
    if (url.pathname === "/not-image") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end("<html>");
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base,
    requests,
    busy: (n) => {
      busy = n;
    },
    close: () => {
      server.closeAllConnections();
      return new Promise((r) => server.close(() => r()));
    },
  };
}
