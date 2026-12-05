// Works out what an album folder is (from its first track's tags and the folder
// names), and runs the "missing covers" scan across the whole card.

import type { Entry, Q2Device } from "./device.ts";
import type { SearchIndex } from "./library.ts";
import { pickCover } from "./library.ts";
import { AUDIO_TYPES, ROOT, asFolder, baseName, extOf, parentOf } from "./paths.ts";
import { readTrackInfo, type TrackInfo } from "./tags.ts";
import { cleanAlbum, isUnknown, type ArtworkFinder, type CoverCandidate } from "./artwork.ts";

export interface AlbumInfo {
  folder: string;
  /** The folder's own name, for display. */
  name: string;
  artist: string;
  album: string;
  mbReleaseGroupId?: string;
  mbReleaseId?: string;
  /** Whether the first track has a cover inside it (null: couldn't tell). */
  embeddedArt: boolean | null;
  /** Name of the image already in the folder, if any. */
  cover: string | null;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const tagCache = new Map<string, TrackInfo>();

async function trackInfo(device: Q2Device, track: Entry, signal?: AbortSignal): Promise<TrackInfo> {
  // The same path can hold a different file on another player.
  const key = `${device.baseUrl}|${track.path}|${track.size}|${track.mtime}`;
  const hit = tagCache.get(key);
  if (hit) return hit;
  let info: TrackInfo = { embeddedArt: null };
  try {
    const { stream } = await device.download(track.path, signal);
    try {
      info = await readTrackInfo(stream, track.name);
    } finally {
      // Stop the transfer: only the start of the file was needed.
      stream.destroy();
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    return info; // unreadable: fall back to folder names, don't cache
  }
  if (tagCache.size > 5000) tagCache.clear();
  tagCache.set(key, info);
  return info;
}

export async function describeAlbum(
  device: Q2Device, folder: string, opts: { entries?: Entry[]; signal?: AbortSignal } = {},
): Promise<AlbumInfo> {
  const dir = asFolder(folder);
  const entries = opts.entries ?? (await device.list(dir));
  const tracks = entries
    .filter((e) => e.type === "file" && AUDIO_TYPES.includes(extOf(e.name)) && !e.name.startsWith("."))
    .sort((a, b) => collator.compare(a.name, b.name));
  const tags: TrackInfo = tracks.length ? await trackInfo(device, tracks[0], opts.signal) : { embeddedArt: null };

  const name = baseName(dir);
  const parent = parentOf(dir);
  const parentName = parent !== ROOT ? baseName(parent) : "";
  const pick = (...xs: (string | undefined)[]) => xs.find((x) => x && !isUnknown(x))?.trim() ?? "";

  return {
    folder: dir,
    name,
    // The folder layout usually follows the album artist, which suits a search
    // better than a track artist like "Paul McCartney & Wings".
    artist: pick(tags.albumArtist, parentName, tags.artist),
    album: cleanAlbum(pick(tags.album, name)),
    mbReleaseGroupId: tags.mbReleaseGroupId,
    mbReleaseId: tags.mbReleaseId,
    embeddedArt: tags.embeddedArt,
    cover: pickCover(entries)?.name ?? null,
  };
}

// ------------------------------------------------------------------ scan

export type ScanAlbumStatus = "waiting" | "searching" | "found" | "no-match" | "error" | "saved" | "skipped";

export interface ScanAlbum extends AlbumInfo {
  status: ScanAlbumStatus;
  candidates: CoverCandidate[];
  error?: string;
}

export interface ScanState {
  state: "idle" | "indexing" | "reading" | "searching" | "done" | "failed" | "cancelled";
  online: boolean;
  /** Album folders without a cover image (including ones with embedded art only). */
  albums: ScanAlbum[];
  /** How many album folders were looked at in total. */
  albumCount: number;
  done: number;
  total: number;
  error: string | null;
  warnings: string[];
  startedAt: number | null;
  finishedAt: number | null;
}

export class CoverScanner {
  private device: Q2Device;
  private index: SearchIndex;
  private finder: ArtworkFinder;
  private online: () => boolean;
  private ac: AbortController | null = null;
  /** Cancels just the online lookups (when lookup is turned off), not the scan. */
  private lookups = new AbortController();
  private s: ScanState = blank(false);
  private retryDelay: number;

  constructor(device: Q2Device, index: SearchIndex, finder: ArtworkFinder, online: () => boolean, opts: { retryDelay?: number } = {}) {
    this.retryDelay = opts.retryDelay ?? 10_000;
    this.device = device;
    this.index = index;
    this.finder = finder;
    this.online = online;
  }

  get state(): ScanState {
    return structuredClone(this.s);
  }

  get running(): boolean {
    return ["indexing", "reading", "searching"].includes(this.s.state);
  }

  start(opts: { rescanCard?: boolean } = {}): ScanState {
    this.ac?.abort();
    const ac = new AbortController();
    this.ac = ac;
    this.s = blank(this.online());
    this.s.state = "indexing";
    this.s.startedAt = Date.now();
    if (opts.rescanCard) this.index.ensure(true);
    void this.run(ac.signal).catch((err) => {
      if (ac.signal.aborted) return;
      this.s.state = "failed";
      this.s.error = err instanceof Error ? err.message : String(err);
      this.s.finishedAt = Date.now();
    });
    return this.state;
  }

  cancel(): void {
    if (!this.running) return;
    this.ac?.abort();
    this.s.state = "cancelled";
    this.s.finishedAt = Date.now();
    for (const a of this.s.albums) if (a.status === "searching") a.status = "waiting";
  }

  /** Called when online lookup is turned off: stops any request in progress. */
  stopLookups(): void {
    this.lookups.abort();
    this.lookups = new AbortController();
  }

  reset(): void {
    this.ac?.abort();
    this.s = blank(this.online());
  }

  /** Called after a cover was saved, from the scan screen or anywhere else. */
  markSaved(folder: string): void {
    const a = this.s.albums.find((x) => x.folder.toLowerCase() === asFolder(folder).toLowerCase());
    if (a) {
      a.status = "saved";
      a.cover = "Folder.jpg";
    }
  }

  private async run(signal: AbortSignal) {
    // A newer scan replaces this.s; this run keeps writing only to its own state.
    const s = this.s;
    await this.index.whenReady();
    if (signal.aborted) return;
    const folders = this.index.albumFolders().sort((a, b) => collator.compare(a.folder, b.folder));
    s.albumCount = folders.length;
    const missing = folders.filter((f) => !f.hasImage);

    // Read each album's first track (tags and embedded art), a few at a time.
    s.state = "reading";
    s.total = missing.length;
    const albums: (ScanAlbum | null)[] = new Array(missing.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < missing.length && !signal.aborted) {
        const i = next++;
        try {
          // Re-list: the index may be older than the card.
          const info = await describeAlbum(this.device, missing[i].folder, { signal });
          if (signal.aborted) return;
          if (!info.cover) {
            albums[i] = { ...info, status: info.embeddedArt ? "skipped" : "waiting", candidates: [] };
          }
        } catch (err) {
          if (signal.aborted) return;
          const f = missing[i].folder;
          albums[i] = {
            folder: f, name: baseName(f), artist: "", album: cleanAlbum(baseName(f)), embeddedArt: null, cover: null,
            status: "error", candidates: [], error: (err as Error).message,
          };
        }
        s.done++;
        s.albums = albums.filter((a): a is ScanAlbum => a !== null);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (signal.aborted) return;
    s.albums = albums.filter((a): a is ScanAlbum => a !== null);

    // Look each one up online (rate-limited by the finder).
    const todo = s.albums.filter((a) => a.status === "waiting");
    s.state = "searching";
    s.done = 0;
    s.total = s.online ? todo.length : 0;
    if (s.online) {
      // Turning lookup off in Settings stops the scan from going online.
      const stillOnline = () => {
        if (this.online()) return true;
        if (s.online) {
          s.online = false;
          for (const a of todo) if (a.status === "searching") a.status = "waiting";
          s.warnings.push("Online cover lookup was turned off, so the scan stopped looking albums up.");
        }
        return false;
      };
      const lookUp = async (a: ScanAlbum) => {
        a.status = "searching";
        a.error = undefined;
        const stop = this.lookups.signal;
        try {
          const r = await this.finder.find(a, { signal: AbortSignal.any([signal, stop]) });
          if (signal.aborted) return;
          if (stop.aborted) {
            a.status = "waiting"; // lookup was turned off meanwhile: ignore the answer
            return;
          }
          if ((a.status as ScanAlbumStatus) === "saved") return; // saved meanwhile
          a.candidates = r.candidates;
          a.status = r.candidates.length ? "found" : r.warnings.length ? "error" : "no-match";
          if (!r.candidates.length && r.warnings.length) a.error = r.warnings[0];
        } catch (err) {
          if (signal.aborted) return;
          if ((a.status as ScanAlbumStatus) === "saved") return;
          if (stop.aborted) {
            a.status = "waiting";
            return;
          }
          a.status = "error";
          a.error = (err as Error).message;
        }
      };
      const lookUpAll = async (list: ScanAlbum[], status: ScanAlbumStatus) => {
        for (const a of list) {
          if (signal.aborted) return false;
          if (a.status !== status) continue; // saved meanwhile
          if (!stillOnline()) return false;
          await lookUp(a);
          s.done++;
        }
        return !signal.aborted && stillOnline();
      };
      if (!(await lookUpAll(todo, "waiting"))) return this.stopped(s, signal);
      // A service that was busy often answers a little later: try those once more.
      const retry = todo.filter((a) => a.status === "error");
      if (retry.length) {
        s.total += retry.length;
        try {
          await sleep(this.retryDelay, signal);
        } catch {
          return;
        }
        if (!(await lookUpAll(retry, "error"))) return this.stopped(s, signal);
      }
      const failed = todo.filter((a) => a.status === "error");
      if (failed.length) {
        s.warnings.push(`${failed.length === 1 ? "One album" : `${failed.length} albums`} couldn't be looked up because a service was busy. Use “Scan again” later, or “Choose…” to try one.`);
      }
    }
    s.state = "done";
    s.finishedAt = Date.now();
  }

  /** Ends a scan that stopped looking albums up (cancelled, or lookup turned off). */
  private stopped(s: ScanState, signal: AbortSignal) {
    if (signal.aborted) return;
    s.state = "done";
    s.finishedAt = Date.now();
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Cancelled."));
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("Cancelled."));
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function blank(online: boolean): ScanState {
  return {
    state: "idle", online, albums: [], albumCount: 0, done: 0, total: 0, error: null, warnings: [],
    startedAt: null, finishedAt: null,
  };
}
