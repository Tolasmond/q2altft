// Library-wide features built on top of the device: a search index (built by
// crawling every folder) and album cover lookup with a small memory cache.

import { DeviceError, type Entry, type Q2Device } from "./device.ts";
import { ROOT, AUDIO_TYPES, IMAGE_TYPES, asFolder, extOf, parentOf } from "./paths.ts";

export interface SearchStatus {
  state: "idle" | "building" | "ready" | "error";
  folders: number;
  files: number;
  totalBytes: number;
  builtAt: number | null;
  error: string | null;
}

export interface SearchResult extends Entry {
  parent: string;
}

export class SearchIndex {
  private device: Q2Device;
  private entries = new Map<string, Entry>();
  private status: SearchStatus = { state: "idle", folders: 0, files: 0, totalBytes: 0, builtAt: null, error: null };
  private building: Promise<void> | null = null;
  private generation = 0;

  constructor(device: Q2Device) {
    this.device = device;
  }

  getStatus(): SearchStatus {
    return { ...this.status };
  }

  /** Forgets everything (used when the device address changes). */
  reset(): void {
    this.generation++;
    this.building = null;
    this.entries.clear();
    this.status = { state: "idle", folders: 0, files: 0, totalBytes: 0, builtAt: null, error: null };
  }

  /** Starts building the index if it hasn't been built (or `force`). */
  ensure(force = false): void {
    if (this.building) {
      if (!force) return;
    } else if (this.status.state === "ready" && !force) {
      return;
    }
    const gen = ++this.generation;
    this.entries.clear();
    this.status = { state: "building", folders: 0, files: 0, totalBytes: 0, builtAt: null, error: null };
    this.building = this.crawl(ROOT, gen)
      .then(() => {
        if (gen !== this.generation) return;
        this.status.state = "ready";
        this.status.builtAt = Date.now();
      })
      .catch((err) => {
        if (gen !== this.generation) return;
        this.status.state = "error";
        this.status.error = err instanceof Error ? err.message : String(err);
      })
      .finally(() => {
        if (gen === this.generation) this.building = null;
      });
  }

  private async crawl(start: string, gen: number): Promise<void> {
    const queue: string[] = [asFolder(start)];
    let active = 0;
    let failed = false;
    await new Promise<void>((resolve, reject) => {
      const pump = () => {
        if (failed) return;
        if (gen !== this.generation) return resolve();
        if (!queue.length && !active) return resolve();
        while (queue.length && active < 4) {
          const dir = queue.shift()!;
          active++;
          this.device.list(dir)
            .then((list) => {
              if (gen !== this.generation) return;
              for (const e of list) {
                this.add(e);
                if (e.type === "folder") queue.push(e.path);
              }
            })
            .catch((err) => {
              // A folder that vanished mid-crawl isn't fatal; going offline is.
              if (!(err instanceof DeviceError && err.code === "not-found")) throw err;
            })
            .then(() => {
              active--;
              pump();
            }, (err) => {
              active--;
              failed = true;
              reject(err);
            });
        }
      };
      pump();
    });
  }

  private add(e: Entry) {
    const prev = this.entries.get(e.path);
    if (prev) this.count(prev, -1);
    this.entries.set(e.path, e);
    this.count(e, 1);
  }

  private count(e: Entry, sign: 1 | -1) {
    if (e.type === "folder") this.status.folders += sign;
    else {
      this.status.files += sign;
      this.status.totalBytes += sign * (e.size ?? 0);
    }
  }

  /** Drops everything at or below `path`. */
  private removePrefix(path: string) {
    const lower = path.toLowerCase();
    const folderPrefix = asFolder(path).toLowerCase();
    for (const [p, e] of this.entries) {
      const pl = p.toLowerCase();
      if (pl === lower || pl.startsWith(folderPrefix)) {
        this.entries.delete(p);
        this.count(e, -1);
      }
    }
  }

  /**
   * Updates the index after a change made through this app. `folders` are
   * re-read one level deep (new subfolders are crawled); `deep` folders have
   * their whole subtree re-read.
   */
  async refresh(folders: string[], deep: string[] = []): Promise<void> {
    if (this.building) {
      // The crawl may already have read these folders: re-read them once it's done.
      const gen = this.generation;
      await this.building;
      if (gen !== this.generation) return;
    }
    if (this.status.state !== "ready") return;
    for (const d of deep) {
      const dir = asFolder(d);
      const lower = dir.toLowerCase();
      for (const [p, e] of this.entries) {
        if (p.toLowerCase().startsWith(lower) && p.length > dir.length) {
          this.entries.delete(p);
          this.count(e, -1);
        }
      }
      await this.crawl(dir, this.generation).catch(() => {});
    }
    for (const f of folders) {
      const dir = asFolder(f);
      // A folder we've never seen (e.g. just created by an upload): refresh its
      // parent first, which discovers and crawls it.
      if (dir !== ROOT && !this.entries.has(dir)) {
        await this.refresh([parentOf(dir)]);
        continue;
      }
      let list: Entry[];
      try {
        list = await this.device.list(dir);
      } catch {
        continue;
      }
      // Remove direct children that are gone (and their subtrees), add new ones.
      const present = new Set(list.map((e) => e.path));
      for (const [p] of this.entries) {
        if (p.startsWith(dir) && p !== dir && isDirectChild(dir, p) && !present.has(p)) this.removePrefix(p);
      }
      const newFolders: string[] = [];
      for (const e of list) {
        if (e.type === "folder" && !this.entries.has(e.path)) newFolders.push(e.path);
        this.add(e);
      }
      for (const nf of newFolders) {
        await this.crawl(nf, this.generation).catch(() => {});
      }
    }
  }

  /** Builds the index if needed and waits for it. Throws if the crawl failed. */
  async whenReady(): Promise<void> {
    this.ensure();
    if (this.building) await this.building;
    if (this.status.state !== "ready") throw new Error(this.status.error ?? "Couldn't read the card.");
  }

  /** Every folder that directly contains audio files, with whether it has an image too. */
  albumFolders(): { folder: string; tracks: Entry[]; hasImage: boolean }[] {
    const byFolder = new Map<string, { tracks: Entry[]; hasImage: boolean }>();
    for (const e of this.entries.values()) {
      if (e.type !== "file") continue;
      const rel = e.path.slice(ROOT.length);
      if (rel.split("/").some((seg) => seg.startsWith("."))) continue;
      const folder = parentOf(e.path);
      let f = byFolder.get(folder);
      if (!f) byFolder.set(folder, (f = { tracks: [], hasImage: false }));
      const ext = extOf(e.name);
      if (AUDIO_TYPES.includes(ext)) f.tracks.push(e);
      else if (IMAGE_TYPES.includes(ext)) f.hasImage = true;
    }
    return [...byFolder].filter(([, f]) => f.tracks.length).map(([folder, f]) => ({ folder, ...f }));
  }

  search(query: string, opts: { limit?: number; hidden?: boolean } = {}): { results: SearchResult[]; total: number } {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return { results: [], total: 0 };
    const limit = opts.limit ?? 200;
    const scored: { e: Entry; score: number }[] = [];
    for (const e of this.entries.values()) {
      const rel = e.path.slice(ROOT.length).toLowerCase();
      if (!opts.hidden && rel.split("/").some((seg) => seg.startsWith("."))) continue;
      if (!terms.every((t) => rel.includes(t))) continue;
      const name = e.name.toLowerCase();
      // At least one term must hit the item's own name, otherwise searching for an
      // artist would list every file inside their folders.
      if (!terms.some((t) => name.includes(t))) continue;
      let score = 0;
      for (const t of terms) {
        if (name === t) score += 10;
        else if (name.startsWith(t)) score += 6;
        else if (name.includes(t)) score += 3;
      }
      if (e.type === "folder") score += 2;
      score -= rel.split("/").length * 0.1;
      scored.push({ e, score });
    }
    scored.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name));
    return {
      total: scored.length,
      results: scored.slice(0, limit).map(({ e }) => ({
        ...e,
        parent: e.path.slice(0, e.path.replace(/\/$/, "").lastIndexOf("/") + 1),
      })),
    };
  }
}

function isDirectChild(dir: string, p: string): boolean {
  const rest = p.slice(dir.length).replace(/\/$/, "");
  return rest.length > 0 && !rest.includes("/");
}

// ------------------------------------------------------------------ covers

const COVER_PREFERENCE = [/^folder\./i, /^cover\./i, /^front\./i, /^albumart.*large/i, /^album/i];
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHED_IMAGE = 4 * 1024 * 1024;

export function pickCover(entries: Entry[]): Entry | null {
  const images = entries.filter((e) => e.type === "file" && IMAGE_TYPES.includes(extOf(e.name)) && !e.name.startsWith("."));
  if (!images.length) return null;
  for (const re of COVER_PREFERENCE) {
    const hit = images.find((e) => re.test(e.name));
    if (hit) return hit;
  }
  // Otherwise the largest image is most likely the full-size cover.
  return images.reduce((a, b) => ((b.size ?? 0) > (a.size ?? 0) ? b : a));
}

export interface Cover {
  data: Buffer;
  type: string;
}

export class CoverCache {
  private device: Q2Device;
  private cache = new Map<string, Cover | null>(); // insertion order = LRU order
  private bytes = 0;
  private pending = new Map<string, Promise<Cover | null>>();
  /** Bumped on every invalidate, so loads that started before it aren't cached. */
  private generation = 0;

  constructor(device: Q2Device) {
    this.device = device;
  }

  /** Finds the cover for a folder; for folders without one (e.g. an artist), uses the first subfolder's. */
  async get(folder: string): Promise<Cover | null> {
    const key = asFolder(folder).toLowerCase();
    if (this.cache.has(key)) {
      const hit = this.cache.get(key)!;
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const gen = this.generation;
    let p = this.pending.get(key);
    if (!p) {
      const load: Promise<Cover | null> = this.load(asFolder(folder), 1).finally(() => {
        if (this.pending.get(key) === load) this.pending.delete(key);
      });
      this.pending.set(key, (p = load));
    }
    const cover = await p;
    if (gen === this.generation) this.store(key, cover);
    return cover;
  }

  private async load(folder: string, depth: number): Promise<Cover | null> {
    const entries = await this.device.list(folder);
    const img = pickCover(entries);
    if (img) {
      const { stream } = await this.device.download(img.path);
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      return { data: Buffer.concat(chunks), type: extOf(img.name) === "PNG" ? "image/png" : "image/jpeg" };
    }
    if (depth > 0) {
      const subs = entries
        .filter((e) => e.type === "folder" && !e.name.startsWith("."))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const s of subs.slice(0, 3)) {
        const c = await this.load(s.path, depth - 1);
        if (c) return c;
      }
    }
    return null;
  }

  private store(key: string, cover: Cover | null) {
    if (cover && cover.data.length > MAX_CACHED_IMAGE) return;
    if (this.cache.has(key)) return;
    this.cache.set(key, cover);
    this.bytes += cover?.data.length ?? 0;
    while (this.bytes > MAX_CACHE_BYTES) {
      const [oldKey, oldVal] = this.cache.entries().next().value!;
      this.cache.delete(oldKey);
      this.bytes -= oldVal?.data.length ?? 0;
    }
  }

  /** Forget covers for these folders and their ancestors (an artist tile may show an album's cover). */
  invalidate(paths: string[]) {
    this.generation++;
    this.pending.clear();
    for (const p of paths) {
      const lower = asFolder(p).toLowerCase();
      for (const [key, val] of [...this.cache]) {
        if (lower.startsWith(key) || key.startsWith(lower)) {
          this.cache.delete(key);
          this.bytes -= val?.data.length ?? 0;
        }
      }
    }
  }
}
