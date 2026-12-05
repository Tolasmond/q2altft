// Client for the Shanling Q2's CGI API. All of the device's quirks (see docs/API.md)
// are handled here, so the rest of the server can treat it like a sane filesystem.

import http from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  ROOT, asFile, asFolder, baseName, join, normalize, parentOf, ancestry, isSupportedType, extOf,
} from "./paths.ts";

export interface Entry {
  name: string;
  path: string; // folders end with "/"
  type: "file" | "folder";
  size: number | null; // null for folders
  mtime: number; // unix seconds
}

export type DeviceErrorCode = "offline" | "refused" | "timeout" | "bad-response" | "not-found"
  | "conflict" | "unsupported" | "verify-failed" | "aborted";

export class DeviceError extends Error {
  code: DeviceErrorCode;
  constructor(code: DeviceErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** A tiny counting semaphore. */
export class Semaphore {
  private queue: (() => void)[] = [];
  private active = 0;
  private limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  /** Runs `fn` when a slot is free. A cancelled signal stops the wait for a slot. */
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.active < this.limit) {
      this.active++;
    } else {
      // Woken with the releasing task's slot (it isn't freed in between, so a
      // newcomer can't take it first).
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          this.queue = this.queue.filter((x) => x !== go);
          reject(new DeviceError("aborted", "Cancelled."));
        };
        const go = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        if (signal?.aborted) return reject(new DeviceError("aborted", "Cancelled."));
        signal?.addEventListener("abort", onAbort, { once: true });
        this.queue.push(go);
      });
    }
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}

/**
 * Runs tasks one at a time per key (here: a lower-cased device path, since the
 * card is case-insensitive). Tasks with different keys run concurrently.
 */
export class KeyedLock {
  private tails = new Map<string, Promise<void>>();
  /** A cancelled signal stops the wait; whoever is queued behind keeps their place. */
  async run<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const tail = prev.then(() => mine);
    this.tails.set(key, tail);
    const done = () => {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    };
    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(new DeviceError("aborted", "Cancelled."));
        const onAbort = () => reject(new DeviceError("aborted", "Cancelled."));
        signal?.addEventListener("abort", onAbort, { once: true });
        void prev.then(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        });
      });
    } catch (err) {
      done();
      throw err;
    }
    try {
      return await fn();
    } finally {
      done();
    }
  }
}

interface RequestOptions {
  method: "GET" | "POST";
  path: string;
  headers?: Record<string, string | number>;
  body?: Buffer | Readable | AsyncIterable<Buffer>;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  /** Called once the connection to the player is open (nothing reaches it before that). */
  onConnect?: () => void;
}

const CONNECT_TIMEOUT = 5_000;
const LIST_TIMEOUT = 15_000;
const TRANSFER_IDLE_TIMEOUT = 60_000;

export class Q2Device {
  private getBaseUrl: () => string;
  private reads = new Semaphore(4);
  private writes = new Semaphore(1);
  private targets = new KeyedLock();

  constructor(getBaseUrl: () => string) {
    this.getBaseUrl = getBaseUrl;
  }

  get baseUrl(): string {
    return this.getBaseUrl();
  }

  // ---------------------------------------------------------------- transport

  private request(opts: RequestOptions): Promise<http.IncomingMessage> {
    const base = new URL(this.baseUrl);
    if (opts.signal?.aborted) return Promise.reject(new DeviceError("aborted", "Cancelled."));
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const req = http.request({
        protocol: base.protocol,
        hostname: base.hostname,
        port: base.port || 80,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
        agent: false,
        // The device's CGIs end some headers with a bare "\n" instead of "\r\n",
        // which Node's strict parser rejects.
        insecureHTTPParser: true,
      });

      const onAbort = () => req.destroy(new DeviceError("aborted", "Cancelled."));
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      // Give up quickly when the player isn't on the network at all.
      req.on("socket", (socket) => {
        if (!socket.connecting) {
          opts.onConnect?.();
          return;
        }
        if (opts.onConnect) socket.once("connect", opts.onConnect);
        const timer = setTimeout(() => {
          req.destroy(new DeviceError("offline",
            `Can't reach the player at ${this.baseUrl}. Is Wi-Fi transfer turned on?`));
        }, CONNECT_TIMEOUT);
        socket.once("connect", () => clearTimeout(timer));
        socket.once("close", () => clearTimeout(timer));
      });

      req.setTimeout(opts.idleTimeoutMs ?? LIST_TIMEOUT, () => {
        req.destroy(new DeviceError("timeout", "The player stopped responding."));
      });

      req.on("response", (res) => {
        settled = true;
        const detach = () => opts.signal?.removeEventListener("abort", onAbort);
        res.on("end", detach);
        res.on("close", detach);
        // A cancel can destroy the response after its consumer has finished with it;
        // make sure that late error doesn't go unhandled. Consumers still get errors
        // through their own listeners.
        res.on("error", () => {});
        resolve(res);
      });

      req.on("error", (err: NodeJS.ErrnoException) => {
        opts.signal?.removeEventListener("abort", onAbort);
        if (err instanceof DeviceError) return fail(err);
        const code = err.code ?? "";
        if (["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"]
          .includes(code)) {
          return fail(new DeviceError("offline",
            `Can't reach the player at ${this.baseUrl}. Is Wi-Fi transfer turned on?`));
        }
        // The device's CGIs signal every failure by closing the connection without
        // sending a response (quirk #2).
        if (code === "ECONNRESET" || err.message === "socket hang up") {
          return fail(new DeviceError("refused", "The player refused the request."));
        }
        fail(new DeviceError("bad-response", `Unexpected error talking to the player: ${err.message}`));
      });

      if (!opts.body) {
        req.end();
      } else if (Buffer.isBuffer(opts.body)) {
        req.end(opts.body);
      } else {
        const src = opts.body instanceof Readable ? opts.body : Readable.from(opts.body);
        pipeline(src, req).catch((err) => {
          req.destroy();
          fail(err instanceof DeviceError ? err
            : new DeviceError("aborted", "The upload was interrupted."));
        });
      }
    });
  }

  private async readBody(res: http.IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  }

  private async postForm(endpoint: string, fields: Record<string, string>): Promise<void> {
    const body = Buffer.from(new URLSearchParams(fields).toString());
    const res = await this.request({
      method: "POST",
      path: endpoint,
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": body.length },
      body,
    });
    const text = await this.readBody(res);
    if (res.statusCode === 404) throw new DeviceError("bad-response", `The player doesn't support ${endpoint}.`);
    if (res.statusCode !== 200) {
      throw new DeviceError("bad-response", `The player answered ${res.statusCode}: ${text.slice(0, 200)}`);
    }
  }

  // ---------------------------------------------------------------- raw endpoints

  /** Lists a folder. Throws DeviceError("not-found") if the folder doesn't exist. */
  async list(folder: string): Promise<Entry[]> {
    const path = asFolder(folder);
    return this.reads.run(async () => {
      let res: http.IncomingMessage;
      try {
        res = await this.request({ method: "GET", path: "/list?path=" + encodeURIComponent(path) });
      } catch (err) {
        if (err instanceof DeviceError && err.code === "refused") {
          throw new DeviceError("not-found", `The folder "${path}" doesn't exist on the player.`);
        }
        throw err;
      }
      const text = await this.readBody(res);
      if (res.statusCode !== 200) {
        throw new DeviceError("bad-response", `The player answered ${res.statusCode} when listing ${path}.`);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(text || "[]");
      } catch {
        throw new DeviceError("bad-response", "The player sent a folder listing that couldn't be read.");
      }
      if (!Array.isArray(raw)) throw new DeviceError("bad-response", "Unexpected folder listing format.");
      return raw.map((e: Record<string, string>) => {
        const isFolder = e.size === undefined || e.size === null;
        const name = String(e.name);
        return {
          name,
          path: isFolder ? path + name + "/" : path + name,
          type: isFolder ? "folder" : "file",
          size: isFolder ? null : Number(e.size),
          mtime: Number(e.ctime) || 0,
        } satisfies Entry;
      });
    });
  }

  /** Opens a download stream. The caller must consume or destroy the returned stream. */
  async download(file: string, signal?: AbortSignal): Promise<{ stream: http.IncomingMessage; size: number }> {
    const path = asFile(file);
    let res: http.IncomingMessage;
    try {
      res = await this.request({
        method: "GET",
        path: "/download?path=" + encodeURIComponent(path),
        idleTimeoutMs: TRANSFER_IDLE_TIMEOUT,
        signal,
      });
    } catch (err) {
      if (err instanceof DeviceError && err.code === "refused") {
        throw new DeviceError("not-found", `"${baseName(path)}" doesn't exist on the player.`);
      }
      throw err;
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new DeviceError("bad-response", `The player answered ${res.statusCode} for a download.`);
    }
    return { stream: res, size: Number(res.headers["content-length"] ?? -1) };
  }

  /**
   * Uploads one file with no safety checks. Prefer uploadFile(), which creates
   * folders, checks for conflicts and verifies the result.
   */
  async rawUpload(
    folder: string, name: string, body: Readable | AsyncIterable<Buffer>, size: number,
    opts: { signal?: AbortSignal; onProgress?: (sent: number) => void; onConnect?: () => void } = {},
  ): Promise<void> {
    const dir = asFolder(folder);
    const boundary = "----q2altft" + Math.random().toString(16).slice(2);
    // Quirk #8: the device URL-decodes the filename, so encode it. The path is used raw.
    const prefix = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="path"\r\n\r\n${dir}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="files[]"; filename="${encodeURIComponent(name)}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    );
    const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);

    async function* multipart() {
      yield prefix;
      let sent = 0;
      for await (const chunk of body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        sent += buf.length;
        if (sent > size) throw new DeviceError("aborted", "The file is larger than announced.");
        opts.onProgress?.(sent);
        yield buf;
      }
      if (sent !== size) throw new DeviceError("aborted", "The upload ended before the whole file was sent.");
      yield suffix;
    }

    const res = await this.request({
      method: "POST",
      path: "/upload",
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": prefix.length + size + suffix.length,
      },
      body: multipart(),
      idleTimeoutMs: TRANSFER_IDLE_TIMEOUT,
      signal: opts.signal,
      onConnect: opts.onConnect,
    });
    await this.readBody(res);
    if (res.statusCode !== 200) {
      throw new DeviceError("bad-response", `The player answered ${res.statusCode} to the upload.`);
    }
  }

  async rawCreate(folder: string): Promise<void> {
    const path = normalize(folder);
    return this.writes.run(() => this.postForm("/create", { path }));
  }

  async rawDelete(path: string): Promise<void> {
    const p = normalize(path);
    if (p === ROOT) throw new DeviceError("refused", "The card root can't be deleted.");
    return this.writes.run(() => this.postForm("/delete", { path: p }));
  }

  // ---------------------------------------------------------------- safe operations

  /** Ping the device. Resolves with the round-trip time in ms. */
  async ping(): Promise<number> {
    const start = performance.now();
    await this.list(ROOT);
    return Math.round(performance.now() - start);
  }

  /**
   * Looks an entry up in its parent folder. The SD card's filesystem is
   * case-insensitive, so this matches names case-insensitively, preferring an
   * exact match. Returns null when either the entry or its parent is missing.
   */
  async stat(path: string): Promise<Entry | null> {
    const p = normalize(path);
    if (p === ROOT) return { name: "", path: ROOT, type: "folder", size: null, mtime: 0 };
    let entries: Entry[];
    try {
      entries = await this.list(parentOf(p));
    } catch (err) {
      if (err instanceof DeviceError && err.code === "not-found") return null;
      throw err;
    }
    return findName(entries, baseName(p));
  }

  /** Creates a folder and any missing parents (the device's create can't do that). */
  async mkdirp(folder: string): Promise<void> {
    const target = asFolder(folder);
    try {
      await this.list(target);
      return; // already there
    } catch (err) {
      if (!(err instanceof DeviceError && err.code === "not-found")) throw err;
    }
    for (const dir of ancestry(target)) {
      const existing = await this.stat(dir);
      if (existing?.type === "folder") continue;
      if (existing) {
        throw new DeviceError("conflict", `Can't create folder "${baseName(dir)}": a file with that name exists.`);
      }
      await this.rawCreate(dir);
    }
    // The device reports success even when it fails, so check.
    try {
      await this.list(target);
    } catch {
      throw new DeviceError("verify-failed", `The player didn't create the folder "${target}".`);
    }
  }

  /** Creates a single new folder. Throws "conflict" if anything with that name exists. */
  async createFolder(parent: string, name: string): Promise<string> {
    const path = join(parent, name);
    const existing = await this.stat(path);
    if (existing) throw new DeviceError("conflict", `"${existing.name}" already exists here.`);
    await this.mkdirp(path);
    return path + "/";
  }

  /**
   * Uploads a file safely: checks the type, creates the folder, refuses to
   * overwrite unless asked, sends exactly one file, then verifies the size.
   * If the upload fails or is cancelled after it reached the player, the
   * partial file is removed. Uploads to the same path run one at a time, so the
   * "does it exist?" check can't be raced by another upload.
   */
  async uploadFile(
    folder: string, name: string, body: Readable | AsyncIterable<Buffer>, size: number,
    opts: { overwrite?: boolean; signal?: AbortSignal; onProgress?: (sent: number) => void } = {},
  ): Promise<Entry> {
    const dir = asFolder(folder);
    if (!isSupportedType(name)) {
      throw new DeviceError("unsupported",
        `The player doesn't accept ${extOf(name) ? "." + extOf(name).toLowerCase() : "extension-less"} files.`);
    }
    const target = join(dir, name);
    return this.targets.run(target.toLowerCase(), async () => {
      if (opts.signal?.aborted) throw new DeviceError("aborted", "Cancelled.");
      await this.mkdirp(dir);
      const existing = await this.stat(target);
      if (existing) {
        if (existing.type === "folder") {
          throw new DeviceError("conflict", `A folder named "${existing.name}" already exists here.`);
        }
        if (!opts.overwrite) throw new DeviceError("conflict", `"${existing.name}" already exists here.`);
      }
      // Same name in different case: the device would write into the existing
      // file under its old name, so it has to go first for the new name to stick.
      const caseVariant = existing && existing.name !== name ? existing.path : null;

      // Until the connection is open, nothing on the card has changed: a failure
      // before that (offline, cancelled while queued) must not delete anything.
      let touched = false;
      try {
        await this.writes.run(async () => {
          if (opts.signal?.aborted) throw new DeviceError("aborted", "Cancelled.");
          if (caseVariant) {
            touched = true;
            await this.postForm("/delete", { path: caseVariant }); // already holding the write lock
          }
          await this.rawUpload(dir, name, body, size, { ...opts, onConnect: () => (touched = true) });
        }, opts.signal);
      } catch (err) {
        if (touched) {
          // The player may have hung up before writing anything (it reports every
          // error that way). Keep a file that's still exactly the original;
          // anything else is a partial upload.
          const now = await this.stat(target).catch(() => undefined);
          const original = existing && !caseVariant && now?.type === "file"
            && now.size === existing.size && now.mtime === existing.mtime;
          if (!original) await this.removeQuietly(target);
        }
        throw err;
      }

      const result = await this.stat(target);
      if (!result || result.type !== "file") {
        throw new DeviceError("verify-failed", `The player didn't save "${name}".`);
      }
      if (result.size !== size) {
        await this.removeQuietly(target);
        throw new DeviceError("verify-failed",
          `"${name}" arrived incomplete (${result.size} of ${size} bytes), so it was removed.`);
      }
      return result;
    }, opts.signal);
  }

  async remove(path: string): Promise<void> {
    const p = normalize(path);
    const existing = await this.stat(p);
    if (!existing) throw new DeviceError("not-found", `"${baseName(p)}" doesn't exist on the player.`);
    await this.rawDelete(existing.path);
    if (await this.stat(p)) throw new DeviceError("verify-failed", `The player didn't delete "${baseName(p)}".`);
  }

  async removeQuietly(path: string): Promise<void> {
    try {
      if (await this.stat(path)) await this.rawDelete(path);
    } catch {
      /* best effort */
    }
  }

  /** Recursively lists everything below a folder (depth-first). */
  async walk(folder: string, signal?: AbortSignal): Promise<Entry[]> {
    const out: Entry[] = [];
    const visit = async (dir: string) => {
      if (signal?.aborted) throw new DeviceError("aborted", "Cancelled.");
      const entries = await this.list(dir);
      for (const e of entries) {
        out.push(e);
        if (e.type === "folder") await visit(e.path);
      }
    };
    await visit(asFolder(folder));
    return out;
  }
}

export function findName(entries: Entry[], name: string): Entry | null {
  return entries.find((e) => e.name === name)
    ?? entries.find((e) => e.name.toLowerCase() === name.toLowerCase())
    ?? null;
}
