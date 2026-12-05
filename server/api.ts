// The local HTTP API used by the web UI, plus static file serving.

import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DeviceError, type Entry, type Q2Device } from "./device.ts";
import { JobManager, UnsupportedFilesError, messageOf } from "./jobs.ts";
import { CoverCache, SearchIndex } from "./library.ts";
import { ArtworkError, ArtworkFinder, checkCoverJpeg, isUnknown, type AlbumQuery } from "./artwork.ts";
import { CoverScanner, describeAlbum } from "./covers.ts";
import {
  ROOT, PathError, SUPPORTED_TYPES, asFile, asFolder, baseName, join, mimeOf, normalize, parentOf, validateName,
} from "./paths.ts";
import { APP_DIR, USER_AGENT, normalizeDeviceUrl, saveConfig, type Options } from "./config.ts";

type Req = http.IncomingMessage;
type Res = http.ServerResponse;

class HttpError extends Error {
  status: number;
  code: string;
  extra?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const DEVICE_STATUS: Record<string, number> = {
  offline: 503, refused: 502, timeout: 504, "bad-response": 502, "not-found": 404,
  conflict: 409, unsupported: 415, "verify-failed": 502, aborted: 499,
};

function sendJson(res: Res, status: number, body: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
  });
  res.end(data);
}

function sendError(res: Res, err: unknown) {
  if (err instanceof HttpError) {
    return sendJson(res, err.status, { error: { code: err.code, message: err.message, ...err.extra } });
  }
  if (err instanceof DeviceError) {
    return sendJson(res, DEVICE_STATUS[err.code] ?? 500, { error: { code: err.code, message: err.message } });
  }
  if (err instanceof UnsupportedFilesError) {
    return sendJson(res, 409, { error: { code: "unsupported-files", message: err.message, files: err.files } });
  }
  if (err instanceof PathError) {
    return sendJson(res, 400, { error: { code: "bad-path", message: err.message } });
  }
  if (err instanceof ArtworkError) {
    const status = { disabled: 403, unavailable: 502, "bad-image": 422, forbidden: 403 }[err.code];
    return sendJson(res, status, { error: { code: `artwork-${err.code}`, message: err.message } });
  }
  console.error(err);
  sendJson(res, 500, { error: { code: "internal", message: messageOf(err) } });
}

async function readJson(req: Req): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, "too-large", "Request too large.");
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {
    /* fall through */
  }
  throw new HttpError(400, "bad-json", "Expected a JSON object.");
}

async function readBody(req: Req, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new HttpError(413, "too-large", "That file is too large.");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

function str(v: unknown, field: string): string {
  if (typeof v !== "string" || !v) throw new HttpError(400, "bad-request", `Missing "${field}".`);
  return v;
}

/** RFC 6266 Content-Disposition that works for non-ASCII names. */
function disposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

const COVER_NAME = "Folder.jpg";
const MAX_COVER_BYTES = 1024 * 1024;

export function createApp(device: Q2Device, opts: Options, deps: { finder?: ArtworkFinder } = {}) {
  const search = new SearchIndex(device);
  const covers = new CoverCache(device);
  const finder = deps.finder ?? new ArtworkFinder({ userAgent: USER_AGENT });
  const online = () => opts.onlineArtwork !== false;
  const scanner = new CoverScanner(device, search, finder, online);
  const requireOnline = () => {
    if (!online()) throw new ArtworkError("disabled", "Online cover lookup is turned off in Settings.");
  };
  const changed = (folders: string[], deep: string[] = []) => {
    covers.invalidate([...folders, ...deep]);
    void search.refresh(folders, deep);
  };
  const jobs = new JobManager(device, changed);
  // Writes in progress outside jobs (uploads, deletes, new folders, covers).
  let activeWrites = 0;
  const writing = async <T>(fn: () => Promise<T>): Promise<T> => {
    activeWrites++;
    try {
      return await fn();
    } finally {
      activeWrites--;
    }
  };
  const requireDevice = () => {
    if (!device.baseUrl) throw new HttpError(503, "not-configured", "Enter your player's address first.");
  };

  // ------------------------------------------------------------- handlers

  const routes: Record<string, (req: Req, res: Res, url: URL, params: string[]) => Promise<void>> = {
    "GET /api/info": async (_req, res) => {
      sendJson(res, 200, {
        root: ROOT, supportedTypes: SUPPORTED_TYPES, deviceUrl: device.baseUrl, onlineArtwork: online(),
      });
    },

    "GET /api/status": async (_req, res) => {
      if (!device.baseUrl) return sendJson(res, 200, { connected: false, configured: false, deviceUrl: "" });
      try {
        const latency = await device.ping();
        sendJson(res, 200, { connected: true, configured: true, deviceUrl: device.baseUrl, latency });
      } catch (err) {
        sendJson(res, 200, { connected: false, configured: true, deviceUrl: device.baseUrl, error: messageOf(err) });
      }
    },

    "PUT /api/config": async (req, res) => {
      const body = await readJson(req);
      let url: string | undefined;
      if (body.deviceUrl !== undefined) {
        try {
          url = normalizeDeviceUrl(str(body.deviceUrl, "deviceUrl"));
        } catch (err) {
          throw new HttpError(400, "bad-address", messageOf(err));
        }
        // A move or upload half-way through would carry on with the new player.
        if (url !== opts.deviceUrl && (activeWrites > 0 || jobs.list().some((j) => j.status === "running"))) {
          throw new HttpError(409, "busy",
            "Files are still being uploaded, moved or deleted. Wait for that to finish before changing the player's address.");
        }
      }
      if (typeof body.onlineArtwork === "boolean") {
        opts.onlineArtwork = body.onlineArtwork;
        saveConfig({ onlineArtwork: body.onlineArtwork });
      }
      if (url !== undefined) {
        if (url !== opts.deviceUrl) {
          search.reset();
          scanner.reset();
          covers.invalidate([ROOT]);
        }
        opts.deviceUrl = url;
        saveConfig({ deviceUrl: url });
      }
      sendJson(res, 200, { deviceUrl: opts.deviceUrl, onlineArtwork: online() });
    },

    "GET /api/list": async (_req, res, url) => {
      requireDevice();
      const folder = asFolder(url.searchParams.get("path") || ROOT);
      const entries = await device.list(folder);
      sendJson(res, 200, { path: folder, entries });
    },

    "GET /api/file": async (req, res, url) => {
      requireDevice();
      const file = asFile(str(url.searchParams.get("path"), "path"));
      const download = url.searchParams.get("download") === "1";
      const ac = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) ac.abort();
      });
      const { stream, size } = await device.download(file, ac.signal);
      const headers: Record<string, string | number> = {
        "Content-Type": download ? "application/octet-stream" : mimeOf(file),
        "Content-Disposition": disposition(download ? "attachment" : "inline", baseName(file)),
        "Cache-Control": "no-store",
      };
      // The device ignores Range, so emulate it by skipping bytes. Good enough for
      // seeking in the audio preview.
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
      if (size >= 0) headers["Accept-Ranges"] = "bytes";
      if (range && size >= 0 && (range[1] || range[2])) {
        let start = range[1] ? Number(range[1]) : size - Number(range[2]);
        let end = range[1] && range[2] ? Number(range[2]) : size - 1;
        start = Math.max(0, start);
        end = Math.min(end, size - 1);
        if (start > end) {
          stream.destroy();
          res.writeHead(416, { "Content-Range": `bytes */${size}` });
          return void res.end();
        }
        res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
        await sendRange(stream, res, start, end);
        return;
      }
      if (size >= 0) headers["Content-Length"] = size;
      res.writeHead(200, headers);
      await pipeline(stream, res).catch(() => stream.destroy());
    },

    "GET /api/cover": async (_req, res, url) => {
      requireDevice();
      const folder = asFolder(str(url.searchParams.get("path"), "path"));
      const cover = await covers.get(folder);
      if (!cover) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        return void res.end();
      }
      res.writeHead(200, { "Content-Type": cover.type, "Content-Length": cover.data.length, "Cache-Control": "no-store" });
      res.end(cover.data);
    },

    /**
     * Which of these files already exist in a folder (case-insensitive)? Send
     * `files: [{name, size}]` (or just `names`). `same` is true when the existing
     * entry is a file of the same size, so a re-upload can skip it.
     */
    "POST /api/upload/check": async (req, res) => {
      requireDevice();
      const body = await readJson(req);
      const folder = asFolder(str(body.folder, "folder"));
      const wanted: { name: string; size?: number }[] = [];
      if (Array.isArray(body.files)) {
        for (const f of body.files) {
          if (f && typeof f.name === "string") wanted.push({ name: f.name, size: Number.isFinite(f.size) ? f.size : undefined });
        }
      } else if (Array.isArray(body.names)) {
        for (const n of body.names) if (typeof n === "string") wanted.push({ name: n });
      }
      let entries: Entry[] = [];
      try {
        entries = await device.list(folder);
      } catch (err) {
        if (!(err instanceof DeviceError && err.code === "not-found")) throw err;
      }
      const existing = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
      const conflicts = wanted.flatMap((w) => {
        const e = existing.get(w.name.toLowerCase());
        if (!e) return [];
        const same = e.type === "file" && w.size !== undefined && e.size === w.size;
        return [{ name: w.name, type: e.type, size: e.size, same }];
      });
      sendJson(res, 200, { conflicts });
    },

    "PUT /api/upload": async (req, res, url) => {
      requireDevice();
      const folder = asFolder(str(url.searchParams.get("folder"), "folder"));
      const name = validateName(str(url.searchParams.get("name"), "name"));
      const overwrite = url.searchParams.get("overwrite") === "1";
      const size = Number(req.headers["content-length"]);
      if (!Number.isFinite(size) || size < 0) throw new HttpError(411, "length-required", "Content-Length is required.");
      const ac = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) ac.abort();
      });
      try {
        const entry = await writing(() => device.uploadFile(folder, name, req, size, { overwrite, signal: ac.signal }));
        changed([folder]);
        sendJson(res, 201, { entry });
      } catch (err) {
        req.resume(); // drain whatever the browser is still sending
        throw err;
      }
    },

    "POST /api/folder": async (req, res) => {
      requireDevice();
      const body = await readJson(req);
      const parent = asFolder(str(body.parent, "parent"));
      const name = validateName(str(body.name, "name"));
      const created = await writing(() => device.createFolder(parent, name));
      changed([parent]);
      sendJson(res, 201, { path: created });
    },

    "POST /api/delete": async (req, res) => {
      requireDevice();
      const body = await readJson(req);
      const paths = Array.isArray(body.paths) ? body.paths.filter((p): p is string => typeof p === "string") : [];
      if (!paths.length) throw new HttpError(400, "bad-request", "Nothing to delete.");
      const results: { path: string; ok: boolean; error?: string }[] = [];
      await writing(async () => {
        for (const p of paths) {
          try {
            const n = normalize(p);
            if (n === ROOT) throw new PathError("The card root can't be deleted.");
            if (jobs.isBusy(n)) throw new DeviceError("conflict", `"${baseName(n)}" is being moved right now.`);
            await device.remove(n);
            results.push({ path: p, ok: true });
          } catch (err) {
            results.push({ path: p, ok: false, error: messageOf(err) });
          }
        }
      });
      changed([...new Set(paths.map((p) => {
        try { return parentOf(p); } catch { return ROOT; }
      }))]);
      sendJson(res, 200, { results });
    },

    "POST /api/move": async (req, res) => {
      requireDevice();
      const body = await readJson(req);
      const from = str(body.from, "from");
      let to: string;
      if (typeof body.newName === "string") {
        to = join(parentOf(from), validateName(body.newName));
      } else {
        to = join(asFolder(str(body.toFolder, "toFolder")), baseName(from));
      }
      const job = await jobs.startMove(from, to, body.force === true);
      sendJson(res, 202, { job });
    },

    // ----------------------------------------------------------- covers

    /** What an album folder is: artist/album from tags or folder names, and whether it has a cover. */
    "GET /api/artwork/album": async (_req, res, url) => {
      requireDevice();
      const info = await describeAlbum(device, asFolder(str(url.searchParams.get("path"), "path")));
      sendJson(res, 200, { album: info, online: online() });
    },

    /** Searches online for covers. Body: {artist, album, mbReleaseGroupId?, mbReleaseId?}. */
    "POST /api/artwork/search": async (req, res) => {
      requireOnline();
      const body = await readJson(req);
      const q: AlbumQuery = {
        artist: typeof body.artist === "string" ? body.artist.trim().slice(0, 300) : "",
        album: typeof body.album === "string" ? body.album.trim().slice(0, 300) : "",
      };
      const id = /^[0-9a-f-]{36}$/i;
      if (typeof body.mbReleaseGroupId === "string" && id.test(body.mbReleaseGroupId)) q.mbReleaseGroupId = body.mbReleaseGroupId;
      if (typeof body.mbReleaseId === "string" && id.test(body.mbReleaseId)) q.mbReleaseId = body.mbReleaseId;
      if (isUnknown(q.album) && !q.mbReleaseGroupId && !q.mbReleaseId) {
        throw new HttpError(400, "bad-request", "Enter the album's name to search for it.");
      }
      const ac = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) ac.abort();
      });
      const result = await finder.find(q, { thorough: true, signal: ac.signal });
      sendJson(res, 200, result);
    },

    /** Proxies a cover image from an allowed host (so the page can resize it on a canvas). */
    "GET /api/artwork/image": async (_req, res, url) => {
      requireOnline();
      const ac = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) ac.abort();
      });
      const img = await finder.fetchImage(str(url.searchParams.get("src"), "src"), ac.signal);
      res.writeHead(200, {
        "Content-Type": img.type,
        "Content-Length": img.data.length,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(img.data);
    },

    /**
     * Saves a cover as Folder.jpg. The body is the finished JPEG (resized in the
     * page). Refuses progressive JPEGs, which small players often can't show.
     */
    "PUT /api/artwork": async (req, res, url) => {
      requireDevice();
      const folder = asFolder(str(url.searchParams.get("folder"), "folder"));
      if (folder === ROOT) throw new HttpError(400, "bad-request", "Covers belong in an album folder.");
      const replace = url.searchParams.get("replace") === "1";
      const data = await readBody(req, MAX_COVER_BYTES);
      checkCoverJpeg(data);
      const entry = await writing(async () => {
        const entries = await device.list(folder);
        const existing = entries.find((e) => e.type === "file" && /\.(jpe?g|png)$/i.test(e.name) && !e.name.startsWith("."));
        if (existing && !replace) {
          throw new HttpError(409, "conflict", `This folder already has a cover image (${existing.name}).`, { existing: existing.name });
        }
        return device.uploadFile(folder, COVER_NAME, Readable.from([data]), data.length, { overwrite: true });
      });
      changed([folder]);
      scanner.markSaved(folder);
      sendJson(res, 201, { entry });
    },

    "GET /api/artwork/scan": async (_req, res) => sendJson(res, 200, { scan: scanner.state }),

    "POST /api/artwork/scan": async (req, res) => {
      requireDevice();
      const body = await readJson(req);
      sendJson(res, 202, { scan: scanner.start({ rescanCard: body.rescanCard === true }) });
    },

    "POST /api/artwork/scan/cancel": async (_req, res) => {
      scanner.cancel();
      sendJson(res, 200, { scan: scanner.state });
    },

    "GET /api/jobs": async (_req, res) => sendJson(res, 200, { jobs: jobs.list() }),

    "GET /api/jobs/:id": async (_req, res, _url, [id]) => {
      const job = jobs.get(id);
      if (!job) throw new HttpError(404, "not-found", "No such job.");
      sendJson(res, 200, { job });
    },

    "POST /api/jobs/:id/cancel": async (_req, res, _url, [id]) => {
      sendJson(res, 200, { cancelled: jobs.cancel(id) });
    },

    "GET /api/search": async (_req, res, url) => {
      requireDevice();
      search.ensure();
      const q = url.searchParams.get("q") ?? "";
      const { results, total } = search.search(q, { hidden: url.searchParams.get("hidden") === "1" });
      sendJson(res, 200, { status: search.getStatus(), results, total });
    },

    "POST /api/search/rescan": async (_req, res) => {
      requireDevice();
      search.ensure(true);
      sendJson(res, 200, { status: search.getStatus() });
    },
  };

  const routeTable = Object.entries(routes).map(([key, handler]) => {
    const [method, pattern] = key.split(" ");
    const re = new RegExp("^" + pattern.replace(/:[a-z]+/g, "([^/]+)") + "$");
    return { method, re, handler };
  });

  // ------------------------------------------------------------- security

  const allowedHosts = () => new Set([`localhost:${opts.port}`, `127.0.0.1:${opts.port}`, `[::1]:${opts.port}`]);

  /**
   * The local server can delete files on the player, so make sure requests come
   * from our own page: the Host must be loopback (blocks DNS rebinding), and
   * state-changing requests need a custom header (forces a CORS preflight that
   * we never approve) and a same-origin Origin.
   */
  function checkRequest(req: Req) {
    const host = req.headers.host ?? "";
    if (!allowedHosts().has(host)) throw new HttpError(403, "forbidden", "Unexpected Host header.");
    if (req.method === "GET" || req.method === "HEAD") return;
    if (req.headers["x-q2altft"] !== "1") throw new HttpError(403, "forbidden", "Missing client header.");
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}` && !(opts.dev && /^http:\/\/localhost:\d+$/.test(origin))) {
      throw new HttpError(403, "forbidden", "Cross-origin requests aren't allowed.");
    }
  }

  // ------------------------------------------------------------- static files

  const distDir = path.join(APP_DIR, "web", "dist");
  const STATIC_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".json": "application/json",
  };

  function serveStatic(url: URL, res: Res) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/" || !path.extname(rel)) rel = "/index.html";
    const file = path.join(distDir, path.normalize(rel));
    if (!file.startsWith(distDir + path.sep)) throw new HttpError(403, "forbidden", "Forbidden.");
    fs.readFile(file, (err, data) => {
      if (err) {
        if (rel === "/index.html") {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          return res.end("The web UI hasn't been built. Run: npm run build");
        }
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("Not found");
      }
      const immutable = rel.startsWith("/assets/");
      res.writeHead(200, {
        "Content-Type": STATIC_TYPES[path.extname(file)] ?? "application/octet-stream",
        "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(data);
    });
  }

  // ------------------------------------------------------------- dispatch

  return async function handle(req: Req, res: Res) {
    try {
      checkRequest(req);
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method", "Method not allowed.");
        return serveStatic(url, res);
      }
      for (const r of routeTable) {
        const m = r.re.exec(url.pathname);
        if (m && r.method === req.method) {
          return await r.handler(req, res, url, m.slice(1).map(decodeURIComponent));
        }
      }
      throw new HttpError(404, "not-found", "Unknown API endpoint.");
    } catch (err) {
      sendError(res, err);
    }
  };
}

/** Writes bytes [start, end] (inclusive) of `src` to `res`, then stops reading the device. */
async function sendRange(src: http.IncomingMessage, res: Res, start: number, end: number) {
  let pos = 0;
  try {
    for await (const chunk of src as AsyncIterable<Buffer>) {
      const chunkStart = pos;
      pos += chunk.length;
      if (pos <= start) continue;
      const slice = chunk.subarray(Math.max(0, start - chunkStart), Math.min(chunk.length, end - chunkStart + 1));
      if (!res.write(slice)) {
        await new Promise<void>((resolve) => {
          const done = () => {
            res.off("drain", done);
            res.off("close", done);
            resolve();
          };
          res.on("drain", done);
          res.on("close", done);
        });
        if (res.destroyed) break;
      }
      if (pos > end) break;
    }
  } catch {
    /* client went away or device stream failed */
  } finally {
    src.destroy();
    res.end();
  }
}
