// Reads the few tags the cover finder needs (artist, album, MusicBrainz IDs)
// and whether a track has embedded cover art, from the start of an audio file.
// Supports ID3v2 (MP3 and friends), FLAC and MP4/M4A. Other formats report
// "unknown". Only reads as far as it has to, up to a cap.

export interface TrackInfo {
  artist?: string;
  albumArtist?: string;
  album?: string;
  mbReleaseGroupId?: string;
  mbReleaseId?: string;
  /** true/false when known, null when the format isn't supported or the tag was cut off. */
  embeddedArt: boolean | null;
}

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/** Collects bytes from a stream on demand, up to a cap. */
class ByteReader {
  buf = Buffer.alloc(0);
  done = false;
  private iter: AsyncIterator<Buffer>;
  private max: number;

  constructor(src: AsyncIterable<Buffer>, max: number) {
    this.iter = src[Symbol.asyncIterator]();
    this.max = max;
  }

  /** Reads until at least `end` bytes are buffered. Returns false if the stream (or cap) ends first. */
  async ensure(end: number): Promise<boolean> {
    while (this.buf.length < end && !this.done) {
      if (this.buf.length >= this.max) {
        this.done = true;
        break;
      }
      const r = await this.iter.next();
      if (r.done) this.done = true;
      else this.buf = Buffer.concat([this.buf, r.value]);
    }
    return this.buf.length >= end;
  }
}

export async function readTrackInfo(
  src: AsyncIterable<Buffer>, name: string, maxBytes = DEFAULT_MAX_BYTES,
): Promise<TrackInfo> {
  const r = new ByteReader(src, maxBytes);
  await r.ensure(12);
  const b = r.buf;
  if (b.subarray(0, 3).toString("latin1") === "ID3") return readId3(r);
  if (b.subarray(0, 4).toString("latin1") === "fLaC") return readFlac(r);
  if (b.subarray(4, 8).toString("latin1") === "ftyp") return readMp4(r);
  // An MP3 without an ID3v2 tag has no embedded art (ID3v1 can't hold any).
  if (/\.mp3$/i.test(name)) return { embeddedArt: false };
  return { embeddedArt: null };
}

// ------------------------------------------------------------------ ID3v2

const synchsafe = (b: Buffer, o: number) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

function decodeText(data: Buffer): string[] {
  if (!data.length) return [];
  const enc = data[0];
  const body = data.subarray(1);
  let s: string;
  if (enc === 1 || enc === 2) {
    let le = enc === 1;
    let start = 0;
    if (body[0] === 0xff && body[1] === 0xfe) {
      le = true;
      start = 2;
    } else if (body[0] === 0xfe && body[1] === 0xff) {
      le = false;
      start = 2;
    }
    const raw = Buffer.from(body.subarray(start, start + ((body.length - start) & ~1)));
    if (!le) raw.swap16();
    s = raw.toString("utf16le");
    // A BOM can appear again after each null separator.
    s = s.replace(/﻿/g, "");
  } else if (enc === 3) {
    s = body.toString("utf8");
  } else {
    s = body.toString("latin1");
  }
  return s.split("\0").map((x) => x.trim()).filter(Boolean);
}

/** Undoes ID3 "unsynchronisation": every 0xFF 0x00 pair was written for a 0xFF. */
function unsync(b: Buffer): Buffer {
  if (!b.includes(0xff)) return b;
  const out = Buffer.alloc(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0x00) i++;
  }
  return out.subarray(0, n);
}

async function readId3(r: ByteReader): Promise<TrackInfo> {
  await r.ensure(10);
  const h = r.buf;
  const ver = h[3];
  const flags = h[5];
  const size = synchsafe(h, 6);
  const end = 10 + size;
  const complete = await r.ensure(end);
  let b: Buffer = r.buf.subarray(0, Math.min(end, r.buf.length));
  const info: TrackInfo = { embeddedArt: false };
  if (ver < 2 || ver > 4) return { embeddedArt: null };
  // v2.2/v2.3 unsynchronise the whole tag (frame sizes count the decoded bytes);
  // v2.4 does it per frame, below.
  if (flags & 0x80 && ver < 4) b = Buffer.concat([b.subarray(0, 10), unsync(b.subarray(10))]);

  let pos = 10;
  if (flags & 0x40) {
    // Extended header: v2.3 size excludes itself, v2.4 is synchsafe and includes itself.
    pos += ver === 4 ? synchsafe(b, 10) : b.readUInt32BE(10) + 4;
  }
  const v22 = ver === 2;
  const headerLen = v22 ? 6 : 10;
  const names = v22
    ? { art: "PIC", artist: "TP1", albumArtist: "TP2", album: "TAL", user: "TXX" }
    : { art: "APIC", artist: "TPE1", albumArtist: "TPE2", album: "TALB", user: "TXXX" };

  while (pos + headerLen <= b.length) {
    const id = b.subarray(pos, pos + (v22 ? 3 : 4)).toString("latin1");
    if (!/^[A-Z0-9]{3,4}$/.test(id)) break; // padding
    const len = v22 ? b.readUIntBE(pos + 3, 3) : ver === 4 ? synchsafe(b, pos + 4) : b.readUInt32BE(pos + 4);
    const dataStart = pos + headerLen;
    if (id === names.art) info.embeddedArt = true;
    if (dataStart + len > b.length) {
      // Cut off by the cap. A picture frame that started is still a picture.
      break;
    }
    let data: Buffer = b.subarray(dataStart, dataStart + len);
    pos = dataStart + len;
    // Frame format flags: compressed or encrypted frames can't be read here.
    const fmt = v22 ? 0 : b[dataStart - 1];
    if (ver === 3) {
      if (fmt & 0xc0) continue;
      if (fmt & 0x20) data = data.subarray(1); // group identifier
    }
    if (ver === 4) {
      if (fmt & 0x0c) continue;
      if (fmt & 0x40) data = data.subarray(1); // group identifier
      if (fmt & 0x01) data = data.subarray(4); // data length indicator
      if (fmt & 0x02 || flags & 0x80) data = unsync(data);
    }
    if (id === names.artist) info.artist ??= decodeText(data)[0];
    else if (id === names.albumArtist) info.albumArtist ??= decodeText(data)[0];
    else if (id === names.album) info.album ??= decodeText(data)[0];
    else if (id === names.user) {
      const [desc, value] = decodeText(data);
      const d = desc?.toLowerCase();
      if (d === "musicbrainz release group id") info.mbReleaseGroupId = value;
      else if (d === "musicbrainz album id") info.mbReleaseId = value;
    }
  }
  if (!complete && !info.embeddedArt) info.embeddedArt = null;
  return clean(info);
}

// ------------------------------------------------------------------ FLAC

async function readFlac(r: ByteReader): Promise<TrackInfo> {
  const info: TrackInfo = { embeddedArt: false };
  let pos = 4;
  for (;;) {
    if (!(await r.ensure(pos + 4))) {
      info.embeddedArt = info.embeddedArt || null;
      break;
    }
    const head = r.buf[pos];
    const type = head & 0x7f;
    const len = r.buf.readUIntBE(pos + 1, 3);
    if (type === 6) info.embeddedArt = true;
    if (type === 4) {
      if (!(await r.ensure(pos + 4 + len))) {
        // Cut off by the cap: a picture block may still follow.
        info.embeddedArt = info.embeddedArt || null;
        break;
      }
      readVorbisComments(r.buf.subarray(pos + 4, pos + 4 + len), info);
    }
    if (head & 0x80) break; // last metadata block
    pos += 4 + len;
  }
  return clean(info);
}

function readVorbisComments(b: Buffer, info: TrackInfo) {
  let p = 0;
  const vendorLen = b.readUInt32LE(p);
  p += 4 + vendorLen;
  const count = b.readUInt32LE(p);
  p += 4;
  for (let i = 0; i < count && p + 4 <= b.length; i++) {
    const len = b.readUInt32LE(p);
    p += 4;
    const s = b.subarray(p, p + len).toString("utf8");
    p += len;
    const eq = s.indexOf("=");
    if (eq < 0) continue;
    const key = s.slice(0, eq).toUpperCase();
    const value = s.slice(eq + 1).trim();
    if (key === "ARTIST") info.artist ??= value;
    else if (key === "ALBUMARTIST" || key === "ALBUM ARTIST") info.albumArtist ??= value;
    else if (key === "ALBUM") info.album ??= value;
    else if (key === "MUSICBRAINZ_RELEASEGROUPID") info.mbReleaseGroupId = value;
    else if (key === "MUSICBRAINZ_ALBUMID") info.mbReleaseId = value;
    else if (key === "METADATA_BLOCK_PICTURE") info.embeddedArt = true;
  }
}

// ------------------------------------------------------------------ MP4 / M4A

async function readMp4(r: ByteReader): Promise<TrackInfo> {
  // Find the top-level moov atom. If mdat comes first (not "fast start"), it
  // may be past the cap, in which case the answer is unknown.
  let pos = 0;
  for (;;) {
    if (!(await r.ensure(pos + 16))) return { embeddedArt: null };
    let size = r.buf.readUInt32BE(pos);
    const type = r.buf.subarray(pos + 4, pos + 8).toString("latin1");
    let header = 8;
    if (size === 1) {
      size = Number(r.buf.readBigUInt64BE(pos + 8));
      header = 16;
    } else if (size === 0) {
      return { embeddedArt: null };
    }
    if (size < header) return { embeddedArt: null };
    if (type === "moov") {
      if (!(await r.ensure(pos + size))) return { embeddedArt: null };
      const info: TrackInfo = { embeddedArt: false };
      const ilst = findPath(r.buf, pos + header, pos + size, ["udta", "meta", "ilst"]);
      if (ilst) readIlst(r.buf, ilst.start, ilst.end, info);
      return clean(info);
    }
    pos += size;
  }
}

/** Walks nested atoms by name. "meta" is a full atom with 4 extra bytes. */
function findPath(b: Buffer, start: number, end: number, path: string[]): { start: number; end: number } | null {
  let pos = start;
  while (pos + 8 <= end) {
    const size = b.readUInt32BE(pos);
    const type = b.subarray(pos + 4, pos + 8).toString("latin1");
    if (size < 8 || pos + size > end) return null;
    if (type === path[0]) {
      const inner = pos + 8 + (type === "meta" ? 4 : 0);
      if (path.length === 1) return { start: inner, end: pos + size };
      return findPath(b, inner, pos + size, path.slice(1));
    }
    pos += size;
  }
  return null;
}

function readIlst(b: Buffer, start: number, end: number, info: TrackInfo) {
  let pos = start;
  while (pos + 8 <= end) {
    const size = b.readUInt32BE(pos);
    if (size < 8 || pos + size > end) break;
    const type = b.subarray(pos + 4, pos + 8).toString("latin1");
    const itemEnd = pos + size;
    let mean = "";
    let name = "";
    let value: string | undefined;
    let p = pos + 8;
    while (p + 8 <= itemEnd) {
      const s = b.readUInt32BE(p);
      if (s < 8 || p + s > itemEnd) break;
      const t = b.subarray(p + 4, p + 8).toString("latin1");
      if (t === "data") value = b.subarray(p + 16, p + s).toString("utf8");
      else if (t === "mean") mean = b.subarray(p + 12, p + s).toString("utf8");
      else if (t === "name") name = b.subarray(p + 12, p + s).toString("utf8");
      p += s;
    }
    // Atom names are read as latin1, so "©ART" arrives as "\u00a9ART".
    if (type === "covr") info.embeddedArt = true;
    else if (type === "©ART") info.artist ??= value;
    else if (type === "aART") info.albumArtist ??= value;
    else if (type === "©alb") info.album ??= value;
    else if (type === "----" && mean === "com.apple.iTunes") {
      if (name === "MusicBrainz Release Group Id") info.mbReleaseGroupId = value;
      else if (name === "MusicBrainz Album Id") info.mbReleaseId = value;
    }
    pos = itemEnd;
  }
}

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clean(info: TrackInfo): TrackInfo {
  const out: TrackInfo = { embeddedArt: info.embeddedArt };
  for (const k of ["artist", "albumArtist", "album"] as const) {
    const v = info[k]?.trim();
    if (v) out[k] = v;
  }
  if (info.mbReleaseGroupId && MBID.test(info.mbReleaseGroupId.trim())) out.mbReleaseGroupId = info.mbReleaseGroupId.trim().toLowerCase();
  if (info.mbReleaseId && MBID.test(info.mbReleaseId.trim())) out.mbReleaseId = info.mbReleaseId.trim().toLowerCase();
  return out;
}
