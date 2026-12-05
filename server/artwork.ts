// Finds album covers online: MusicBrainz + Cover Art Archive first, the iTunes
// Search API as a fallback. Only artist and album names (or MusicBrainz IDs from
// the tags) are sent. Images are fetched only from a fixed list of hosts.

export type CoverSource = "musicbrainz" | "itunes";

export interface CoverCandidate {
  id: string;
  source: CoverSource;
  artist: string;
  album: string;
  /** e.g. "Album · Compilation · 1987" */
  detail: string;
  thumbUrl: string;
  imageUrl: string;
  /** 0..1, how well the result's names match what we searched for. */
  confidence: number;
}

export interface AlbumQuery {
  artist: string;
  album: string;
  mbReleaseGroupId?: string;
  mbReleaseId?: string;
}

export interface FindResult {
  candidates: CoverCandidate[];
  /** Problems worth telling the user about (a source was busy, say). */
  warnings: string[];
}

export interface ArtworkEndpoints {
  musicbrainz: string;
  coverArtArchive: string;
  itunes: string;
}

export const DEFAULT_ENDPOINTS: ArtworkEndpoints = {
  musicbrainz: "https://musicbrainz.org",
  coverArtArchive: "https://coverartarchive.org",
  itunes: "https://itunes.apple.com",
};

/** Hosts covers may be downloaded from (subdomains included). */
const IMAGE_HOSTS = ["coverartarchive.org", "archive.org", "mzstatic.com"];

export function isAllowedImageHost(host: string, extra: string[] = []): boolean {
  const h = host.toLowerCase();
  return [...IMAGE_HOSTS, ...extra].some((d) => h === d || h.endsWith("." + d));
}

/** A confident match is saved by the batch review without a second look. */
export const CONFIDENT = 0.85;

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT = 15_000;

export class ArtworkError extends Error {
  code: "disabled" | "unavailable" | "bad-image" | "forbidden";
  constructor(code: ArtworkError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

// ------------------------------------------------------------------ names

/** Removes disc markers that aren't part of the album's real title. */
export function cleanAlbum(s: string): string {
  return s
    .replace(/[[(]\s*(?:disc|disk|cd)\s*\d+[^\])]*[\])]/gi, "")
    .replace(/\s+-\s*(?:disc|disk|cd)\s*\d+\b.*$/i, "")
    .replace(/\s+(?:disc|disk|cd)\s*\d+$/i, "")
    .replace(EDITION, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s,:;–-]+$/, "")
    .trim();
}

const UNKNOWN = /^(?:unknown(?: artist| album)?|various|untitled)$/i;
export const isUnknown = (s: string | undefined) => !s || UNKNOWN.test(s.trim());

function compact(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    // Letters that don't decompose into a base letter plus an accent.
    .replace(/[æǽ]/g, "ae").replace(/œ/g, "oe").replace(/ø/g, "o").replace(/ß/g, "ss")
    .replace(/ð/g, "d").replace(/þ/g, "th").replace(/ł/g, "l").replace(/đ/g, "d")
    .replace(/&/g, "and")
    .replace(/^the\s+/, "")
    // "Vol. 1" and "Volume 1" are the same; the numbers are compared separately.
    .replace(/\bvol(?:ume)?\b\.?/g, "")
    // Keep letters and digits of every script, so "東京事変" isn't reduced to "".
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

function dice(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrams(a);
  const B = bigrams(b);
  let overlap = 0;
  for (const [g, n] of A) overlap += Math.min(n, B.get(g) ?? 0);
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

/** Bracketed extras that don't change the cover: "(Remastered)", "[Deluxe Edition]". */
const EDITION = /\s*[[(][^\])]*\b(?:remaster(?:ed)?|deluxe|edition|expanded|anniversary|bonus|special|mono|stereo|explicit|clean|exclusive|amazon|itunes)\b[^\])]*[\])]/gi;

/** Words that mean a different release, usually with a different cover. */
const VERSION_WORDS = ["live", "remix", "remixes", "acoustic", "demo", "demos", "instrumental", "karaoke", "unplugged", "sessions"];

const words = (s: string) => new Set(compactWords(s));
function compactWords(s: string): string[] {
  return s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Similarity of two names, ignoring case, accents, punctuation and edition notes like "(Remastered)". */
export function nameSimilarity(a: string, b: string): number {
  const strip = (s: string) => s.replace(EDITION, "");
  return Math.max(dice(compact(a), compact(b)), dice(compact(strip(a)), compact(strip(b))));
}

const ROMAN: Record<string, string> = { i: "1", ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };

/** Numbers in a title ("Vol. 2", "Volume II", "Part 3"), ignoring years. */
function titleNumbers(s: string): string {
  const w = compactWords(s);
  const nums = new Set<string>();
  w.forEach((x, i) => {
    const after = ["vol", "volume", "part", "pt", "no", "book", "chapter"].includes(w[i - 1] ?? "");
    if (after && ROMAN[x]) nums.add(ROMAN[x]);
    else if (/^\d+$/.test(x) && !/^(?:19|20)\d\d$/.test(x)) nums.add(String(Number(x)));
  });
  return [...nums].sort().join(",");
}

const MINOR_WORDS = new Set(["the", "and", "with", "from", "for", "album", "single", "version", "original", "soundtrack",
  "motion", "picture", "music", "songs", "collection"]);

/** Words of four or more letters that identify an album, after removing disc and edition notes. */
function significantWords(album: string): Set<string> {
  return new Set(compactWords(cleanAlbum(album)).filter((w) => w.length >= 4 && !MINOR_WORDS.has(w) && !/^vol(?:ume)?$/.test(w)));
}

const isVarious = (s: string) => /^(?:various(?: artists)?|va|soundtrack|original soundtrack|ost|cast)$/i.test(s.trim());

export function matchConfidence(q: AlbumQuery, artist: string, album: string): number {
  const albumSim = nameSimilarity(cleanAlbum(q.album), cleanAlbum(album));
  let confidence: number;
  if (isUnknown(q.artist)) {
    // Nothing to check the album name against: never certain.
    confidence = Math.min(albumSim * 0.8, 0.7);
  } else {
    const qa = compact(q.artist);
    const ra = compact(artist);
    const artistSim = Math.max(
      nameSimilarity(q.artist, artist),
      // "Paul McCartney" vs "Paul McCartney & Wings" (an empty name contains nothing)
      qa && ra && (ra.includes(qa) || qa.includes(ra)) ? 0.9 : 0,
    );
    // For compilations, "Various Artists" matches thousands of albums, so the
    // album name has to carry the match.
    confidence = isVarious(q.artist) ? 0.85 * albumSim + 0.15 * artistSim : 0.6 * albumSim + 0.4 * artistSim;
  }
  // "Night Market (Live)" is not "Night Market": never treat that as certain.
  const qw = words(q.album);
  const rw = words(album);
  if (VERSION_WORDS.some((w) => qw.has(w) !== rw.has(w))) confidence = Math.min(confidence, 0.7);
  // A distinctive word on only one side ("By Request" vs "The Very Best of")
  // usually means a different album with a similar name: check those by eye.
  const qs = significantWords(q.album);
  const rs = significantWords(album);
  if ([...qs].some((w) => !rs.has(w)) || [...rs].some((w) => !qs.has(w))) confidence = Math.min(confidence, 0.8);
  // Generic compilation titles need a near-exact name.
  if (isVarious(q.artist) && albumSim < 0.93) confidence = Math.min(confidence, 0.8);
  // Nor is "Greatest Hits Vol. 1" the same as "Volume III".
  if (titleNumbers(cleanAlbum(q.album)) !== titleNumbers(cleanAlbum(album))) confidence = Math.min(confidence, 0.7);
  return Math.round(confidence * 100) / 100;
}

// ------------------------------------------------------------------ rate limiting

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ArtworkError("unavailable", "Cancelled."));
    const onAbort = () => {
      clearTimeout(t);
      reject(new ArtworkError("unavailable", "Cancelled."));
    };
    const t = setTimeout(() => {
      // A scan reuses one signal for hundreds of waits: don't leave listeners behind.
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Spaces calls at least `interval` ms apart (shared by everyone using the limiter). */
export class RateLimiter {
  private next = 0;
  private interval: number;
  constructor(interval: number) {
    this.interval = interval;
  }
  async wait(signal?: AbortSignal): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.interval;
    if (at > now) await sleep(at - now, signal);
  }
}

// ------------------------------------------------------------------ finder

interface FinderOptions {
  userAgent: string;
  endpoints?: ArtworkEndpoints;
  /** Extra image hosts (tests). */
  extraImageHosts?: string[];
  /** Minimum spacing between calls, in ms. MusicBrainz asks for 1/s, iTunes allows ~20/min. */
  musicbrainzInterval?: number;
  itunesInterval?: number;
  /** Multiplies retry waits (tests use 0). */
  backoffScale?: number;
}

interface CaaImage {
  front?: boolean;
  image?: string;
  thumbnails?: Record<string, string>;
}

export class ArtworkFinder {
  private ua: string;
  private ep: ArtworkEndpoints;
  private extraHosts: string[];
  private mbLimit: RateLimiter;
  private itLimit: RateLimiter;
  private backoffScale: number;

  constructor(opts: FinderOptions) {
    this.ua = opts.userAgent;
    this.ep = opts.endpoints ?? DEFAULT_ENDPOINTS;
    this.extraHosts = opts.extraImageHosts ?? [];
    this.mbLimit = new RateLimiter(opts.musicbrainzInterval ?? 1100);
    this.itLimit = new RateLimiter(opts.itunesInterval ?? 3100);
    this.backoffScale = opts.backoffScale ?? 1;
  }

  /**
   * Looks for covers. With `thorough`, always asks both sources (the
   * single-album dialog); otherwise iTunes is only asked when MusicBrainz has
   * no confident match (batch scans, to stay well inside the rate limits).
   */
  async find(q: AlbumQuery, opts: { thorough?: boolean; signal?: AbortSignal } = {}): Promise<FindResult> {
    const warnings: string[] = [];
    const out: CoverCandidate[] = [];
    const add = (cs: CoverCandidate[]) => {
      for (const c of cs) if (!out.some((o) => o.imageUrl === c.imageUrl)) out.push(c);
    };

    // Exact IDs from the tags beat any search.
    if (q.mbReleaseGroupId || q.mbReleaseId) {
      const kind = q.mbReleaseGroupId ? "release-group" : "release";
      const id = (q.mbReleaseGroupId ?? q.mbReleaseId)!;
      try {
        const img = await this.caaFront(kind, id, opts.signal);
        if (img) {
          add([{
            id: `mb:${id}`, source: "musicbrainz", artist: q.artist, album: q.album,
            detail: "Exact match from the music's tags", ...img, confidence: 1,
          }]);
        }
      } catch (err) {
        if (opts.signal?.aborted) throw err;
      }
    }

    if (!isUnknown(q.album)) {
      try {
        add(await this.searchMusicBrainz(q, opts.signal));
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        warnings.push("MusicBrainz didn't answer. " + (err as Error).message);
      }
      const best = Math.max(0, ...out.map((c) => c.confidence));
      if (opts.thorough || best < CONFIDENT) {
        try {
          add(await this.searchItunes(q, opts.signal));
        } catch (err) {
          if (opts.signal?.aborted) throw err;
          warnings.push("iTunes didn't answer. " + (err as Error).message);
        }
      }
    }

    const rank = (c: CoverCandidate) => c.confidence + (c.source === "musicbrainz" ? 0.001 : 0);
    out.sort((a, b) => rank(b) - rank(a));
    return { candidates: out, warnings };
  }

  // ---------------------------------------------------------------- sources

  private async getJson(url: string, limiter: RateLimiter | null, signal?: AbortSignal): Promise<unknown> {
    const busy = (st: number) => st === 503 || st === 429 || st === 403;
    for (let attempt = 0; ; attempt++) {
      await limiter?.wait(signal);
      const res = await this.fetch(url, signal, "application/json");
      if (res.status === 404) return null;
      if (busy(res.status)) {
        await res.body?.cancel();
        if (attempt >= 3) throw new ArtworkError("unavailable", "It's busy right now; try again in a minute.");
        // Back off: 2, 4, 8 seconds, or what the server asks for (up to 20).
        const asked = Number(res.headers.get("retry-after"));
        const wait = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 20) * 1000 : 2000 * 2 ** attempt;
        await sleep(this.backoffScale * wait, signal);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new ArtworkError("unavailable", `It answered ${res.status}.`);
      }
      return res.json();
    }
  }

  private fetch(url: string, signal: AbortSignal | undefined, accept: string, redirect: "follow" | "manual" = "follow") {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT);
    return fetch(url, {
      headers: { "User-Agent": this.ua, Accept: accept },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect,
    }).catch((err) => {
      if (signal?.aborted) throw new ArtworkError("unavailable", "Cancelled.");
      throw new ArtworkError("unavailable", (err as Error).name === "TimeoutError"
        ? "It took too long to answer." : "Couldn't connect. Are you online?");
    });
  }

  private async caaFront(kind: "release-group" | "release", id: string, signal?: AbortSignal) {
    const data = (await this.getJson(`${this.ep.coverArtArchive}/${kind}/${id}`, null, signal)) as
      { images?: CaaImage[] } | null;
    const img = data?.images?.find((i) => i.front) ?? null;
    if (!img) return null;
    const t = img.thumbnails ?? {};
    // The archive still lists some images as http://; fetch them over https.
    const https = (u: string | undefined) => u?.replace(/^http:\/\/(?=(?:[a-z0-9-]+\.)*(?:coverartarchive|archive)\.org\/)/i, "https://");
    const imageUrl = https(t["500"] ?? t.large ?? img.image);
    const thumbUrl = https(t["250"] ?? t.small ?? imageUrl);
    if (!imageUrl || !thumbUrl) return null;
    return { imageUrl, thumbUrl };
  }

  private async searchMusicBrainz(q: AlbumQuery, signal?: AbortSignal): Promise<CoverCandidate[]> {
    const esc = (s: string) => s.replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, "\\$1");
    const album = cleanAlbum(q.album);
    const parts = [`releasegroup:"${esc(album)}"`];
    if (!isUnknown(q.artist)) parts.push(`artist:"${esc(q.artist)}"`);
    let groups = await this.mbSearch(parts.join(" AND "), signal);
    if (!groups.length) {
      // Retry without exact phrases: "Dont Kill My Vibe" still finds "Don't Kill My Vibe".
      const words = (s: string) => s.split(/\s+/).filter(Boolean).map(esc).join(" ");
      const loose = [`releasegroup:(${words(album)})`];
      if (!isUnknown(q.artist)) loose.push(`artist:(${words(q.artist)})`);
      groups = await this.mbSearch(loose.join(" AND "), signal);
    }
    const scored = groups
      .map((g) => ({ g, confidence: matchConfidence(q, g.artist, g.title) }))
      .filter((x) => x.confidence >= 0.45)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 5);
    const results = await Promise.all(scored.map(async ({ g, confidence }) => {
      const img = await this.caaFront("release-group", g.id, signal).catch(() => null);
      if (!img) return null;
      const c: CoverCandidate = {
        id: `mb:${g.id}`, source: "musicbrainz", artist: g.artist, album: g.title,
        detail: [g.type, ...g.secondary, g.year].filter(Boolean).join(" · "), ...img, confidence,
      };
      return c;
    }));
    return results.filter((c): c is CoverCandidate => c !== null);
  }

  private async mbSearch(query: string, signal?: AbortSignal) {
    const url = `${this.ep.musicbrainz}/ws/2/release-group/?fmt=json&limit=10&query=${encodeURIComponent(query)}`;
    const data = (await this.getJson(url, this.mbLimit, signal)) as {
      "release-groups"?: {
        id: string; title: string; "primary-type"?: string; "secondary-types"?: string[];
        "first-release-date"?: string; "artist-credit"?: { name: string; joinphrase?: string }[];
      }[];
    } | null;
    return (data?.["release-groups"] ?? []).map((g) => ({
      id: g.id,
      title: g.title,
      artist: (g["artist-credit"] ?? []).map((a) => a.name + (a.joinphrase ?? "")).join(""),
      type: g["primary-type"] ?? "",
      secondary: g["secondary-types"] ?? [],
      year: (g["first-release-date"] ?? "").slice(0, 4),
    }));
  }

  private async searchItunes(q: AlbumQuery, signal?: AbortSignal): Promise<CoverCandidate[]> {
    const term = [isUnknown(q.artist) ? "" : q.artist, cleanAlbum(q.album)].filter(Boolean).join(" ");
    const url = `${this.ep.itunes}/search?media=music&entity=album&limit=10&term=${encodeURIComponent(term)}`;
    const data = (await this.getJson(url, this.itLimit, signal)) as {
      results?: {
        collectionId: number; collectionName: string; artistName: string; artworkUrl100?: string;
        releaseDate?: string; trackCount?: number;
      }[];
    } | null;
    const out: CoverCandidate[] = [];
    for (const r of data?.results ?? []) {
      if (!r.artworkUrl100) continue;
      const confidence = matchConfidence(q, r.artistName, r.collectionName);
      if (confidence < 0.45) continue;
      const sized = (n: number) => r.artworkUrl100!.replace(/\/\d+x\d+[a-z]*\.(?:jpg|png|webp)$/i, `/${n}x${n}bb.jpg`);
      out.push({
        id: `it:${r.collectionId}`, source: "itunes", artist: r.artistName, album: r.collectionName,
        detail: [r.trackCount ? `${r.trackCount} tracks` : "", (r.releaseDate ?? "").slice(0, 4)].filter(Boolean).join(" · "),
        thumbUrl: sized(250), imageUrl: sized(600), confidence,
      });
    }
    return out.sort((a, b) => b.confidence - a.confidence).slice(0, 5);
  }

  // ---------------------------------------------------------------- images

  /** Downloads an image, following redirects only to allowed hosts. */
  async fetchImage(src: string, signal?: AbortSignal): Promise<{ data: Buffer; type: string }> {
    let url: URL;
    try {
      url = new URL(src);
    } catch {
      throw new ArtworkError("forbidden", "Not an image address.");
    }
    for (let hop = 0; hop < 6; hop++) {
      const local = this.extraHosts.length > 0 && isAllowedImageHost(url.hostname, this.extraHosts) &&
        !isAllowedImageHost(url.hostname);
      if ((url.protocol !== "https:" && !local) || !isAllowedImageHost(url.hostname, this.extraHosts)) {
        throw new ArtworkError("forbidden", "Covers can only come from the Cover Art Archive or iTunes.");
      }
      const res = await this.fetch(url.href, signal, "image/*", "manual");
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const loc = res.headers.get("location");
        if (!loc) break;
        url = new URL(loc, url);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new ArtworkError("unavailable", `The image couldn't be downloaded (${res.status}).`);
      }
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!/^image\/(jpeg|png|gif|webp)$/.test(type)) {
        await res.body?.cancel();
        throw new ArtworkError("bad-image", "That address isn't an image.");
      }
      const chunks: Buffer[] = [];
      let n = 0;
      for await (const c of res.body as AsyncIterable<Uint8Array>) {
        n += c.length;
        if (n > MAX_IMAGE_BYTES) throw new ArtworkError("bad-image", "That image is too large.");
        chunks.push(Buffer.from(c));
      }
      return { data: Buffer.concat(chunks), type };
    }
    throw new ArtworkError("unavailable", "Too many redirects.");
  }
}

// ------------------------------------------------------------------ JPEG checks

/**
 * Checks that a buffer is a JPEG the player can show: baseline (not
 * progressive) and reasonably small. Returns its dimensions.
 */
export function checkCoverJpeg(b: Buffer): { width: number; height: number } {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new ArtworkError("bad-image", "The cover must be a JPEG image.");
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const m = b[i + 1];
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (m !== 0xc0 && m !== 0xc1) {
        throw new ArtworkError("bad-image", "The cover must be a baseline (not progressive) JPEG.");
      }
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new ArtworkError("bad-image", "That JPEG looks damaged.");
}
