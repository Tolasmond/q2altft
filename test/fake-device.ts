// A fake Shanling Q2 that reproduces the real device's quirks (docs/API.md),
// backed by a temporary directory with case-insensitive name lookup like FAT/exFAT.

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";

const ROOT = "/mnt/mmc/";
// The real device's filter: the documented list plus OPUS (it rejects WV, MKA, M4B, TXT, ...).
const DEVICE_TYPES = new Set(["ISO", "DFF", "DSF", "APE", "FLAC", "AIF", "AIFF", "WAV", "M4A", "AAC", "MP2", "AC3",
  "DTS", "MP3", "OGG", "WMA", "CUE", "M3U", "M3U8", "PNG", "JPG", "JPEG", "LRC", "BIN", "OPUS"]);

export interface FakeDevice {
  url: string;
  dir: string; // the directory standing in for /mnt/mmc/
  requests: string[];
  /** When set, uploads fail after this many body bytes by resetting the connection. */
  failUploadsAfter: number | null;
  /** Test hook, awaited at the start of every request. */
  onRequest: ((method: string, pathname: string, params: URLSearchParams) => void | Promise<void>) | null;
  /** Test hook, awaited once an upload has arrived (with its device path), before it's written. "fail" hangs up instead. */
  onUpload: ((target: string) => "fail" | void | Promise<"fail" | void>) | null;
  close(): Promise<void>;
  write(rel: string, content: string | Buffer): void;
  read(rel: string): Buffer | null;
  exists(rel: string): boolean;
  /** Real on-disk names of a folder's entries (to check letter case). */
  names(rel: string): string[];
}

export async function startFakeDevice(): Promise<FakeDevice> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "fake-q2-"));
  const requests: string[] = [];

  /** Maps a device path to disk, resolving each segment case-insensitively. */
  function resolve(devPath: string): string | null {
    if (!devPath.startsWith(ROOT) && devPath + "/" !== ROOT) return null;
    const segs = devPath.slice(ROOT.length).split("/").filter(Boolean);
    if (segs.some((s) => s === ".." || s === ".")) return null;
    let cur = dir;
    for (const seg of segs) {
      let match = seg;
      try {
        const names = fs.readdirSync(cur);
        match = names.find((n) => n === seg) ?? names.find((n) => n.toLowerCase() === seg.toLowerCase()) ?? seg;
      } catch {
        /* parent missing: keep the name as given */
      }
      cur = path.join(cur, match);
    }
    return cur;
  }

  const hangUp = (res: http.ServerResponse) => res.socket?.destroy();

  /** Like the real CGIs: HTTP/1.0, headers terminated by a bare "\n", no Content-Length. */
  const cgiReply = (res: http.ServerResponse, contentType: string, body: string) => {
    const socket = res.socket!;
    socket.end(`HTTP/1.0 200 OK\r\nContent-type: ${contentType}\n\n${body}`);
  };

  function formDecode(s: string): string {
    const plus = s.replace(/\+/g, " ");
    try {
      return decodeURIComponent(plus);
    } catch {
      return plus.replace(/%[0-9a-f]{2}/gi, (m) => String.fromCharCode(parseInt(m.slice(1), 16)));
    }
  }

  async function body(req: http.IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  }

  const fake: FakeDevice = {
    url: "",
    dir,
    requests,
    failUploadsAfter: null,
    onRequest: null,
    onUpload: null,
    async close() {
      await new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await fsp.rm(dir, { recursive: true, force: true });
    },
    write(rel, content) {
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    },
    read(rel) {
      const p = resolve(ROOT + rel);
      try {
        return p ? fs.readFileSync(p) : null;
      } catch {
        return null;
      }
    },
    exists(rel) {
      const p = resolve(ROOT + rel);
      return !!p && fs.existsSync(p);
    },
    names(rel) {
      const p = resolve(ROOT + rel);
      return p ? fs.readdirSync(p).sort() : [];
    },
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    requests.push(`${req.method} ${url.pathname}`);
    try {
      await fake.onRequest?.(req.method ?? "", url.pathname, url.searchParams);
      if (req.method === "GET" && url.pathname === "/list") {
        const devPath = url.searchParams.get("path") ?? "";
        const p = resolve(devPath);
        if (!p || devPath === "/mnt/" || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) return hangUp(res);
        const base = devPath.endsWith("/") ? devPath : devPath + "/";
        // The real field is called ctime; use the modification time so tests can set it.
        const out = fs.readdirSync(p).map((name) => {
          const st = fs.statSync(path.join(p, name));
          return st.isDirectory()
            ? { path: base + name + "/", name, ctime: String(Math.floor(st.mtimeMs / 1000)) }
            : { path: base + name, name, ctime: String(Math.floor(st.mtimeMs / 1000)), size: String(st.size) };
        });
        return cgiReply(res, "application/json; charset=utf-8", JSON.stringify(out));
      }

      if (req.method === "GET" && url.pathname === "/download") {
        const p = resolve(url.searchParams.get("path") ?? "");
        if (!p || !fs.existsSync(p) || !fs.statSync(p).isFile()) return hangUp(res);
        const size = fs.statSync(p).size;
        res.writeHead(200, {
          "Content-Disposition": `attachment;filename="${path.basename(p)}"`,
          "Content-Length": size,
          "Content-Type": "application/octet-stream",
        });
        return fs.createReadStream(p, { highWaterMark: 16 * 1024 }).pipe(res); // Range ignored
      }

      if (req.method === "POST" && url.pathname === "/upload") {
        let buf: Buffer;
        if (fake.failUploadsAfter !== null) {
          const limit = fake.failUploadsAfter;
          let got = 0;
          for await (const c of req) {
            got += (c as Buffer).length;
            if (got > limit) return req.socket.destroy();
          }
          buf = Buffer.alloc(0);
        } else {
          buf = await body(req);
        }
        const boundary = /boundary=(.+)$/.exec(req.headers["content-type"] ?? "")?.[1];
        if (!boundary) return hangUp(res);
        const parts = splitMultipart(buf, boundary);
        const pathPart = parts.find((p) => p.name === "path");
        const filePart = parts.find((p) => p.name === "files[]"); // only the first file (quirk #3)
        const folder = pathPart?.data.toString("utf8") ?? "";
        const filename = filePart?.filename ? formDecode(filePart.filename) : ""; // quirk #8
        if ((await fake.onUpload?.(folder + filename)) === "fail") return hangUp(res);
        cgiReply(res, "text/html", "");
        if (!pathPart || !filePart?.filename) return;
        const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".") + 1).toUpperCase() : "";
        if (!DEVICE_TYPES.has(ext)) return; // quirk #6
        const target = resolve(folder + filename); // quirk #4: string concatenation
        if (!target || !fs.existsSync(path.dirname(target))) return; // quirk #5
        fs.writeFileSync(target, filePart.data); // quirk #7: overwrite silently
        return;
      }

      if (req.method === "POST" && (url.pathname === "/create" || url.pathname === "/delete")) {
        const form = new URLSearchParams((await body(req)).toString("utf8"));
        const p = resolve(form.get("path") ?? "");
        if (!p) return hangUp(res);
        if (url.pathname === "/create") {
          if (fs.existsSync(p)) return hangUp(res);
          if (fs.existsSync(path.dirname(p))) fs.mkdirSync(p); // missing parent: silently nothing
        } else {
          if (!fs.existsSync(p) || p === dir) return hangUp(res);
          fs.rmSync(p, { recursive: true, force: true });
        }
        return cgiReply(res, "application/json; charset=utf-8", "{}\n\n");
      }

      res.writeHead(404, { "Content-Type": "text/html" });
      res.end("<h2>404 Not Found</h2>");
    } catch {
      hangUp(res);
    }
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}

interface Part {
  name: string;
  filename?: string;
  data: Buffer;
}

function splitMultipart(buf: Buffer, boundary: string): Part[] {
  const delim = Buffer.from("--" + boundary);
  const parts: Part[] = [];
  let pos = buf.indexOf(delim);
  while (pos >= 0) {
    const start = pos + delim.length;
    if (buf.subarray(start, start + 2).toString() === "--") break;
    const next = buf.indexOf(delim, start);
    if (next < 0) break;
    const chunk = buf.subarray(start + 2, next - 2); // skip CRLF after delimiter and before next
    const headerEnd = chunk.indexOf("\r\n\r\n");
    const headers = chunk.subarray(0, headerEnd).toString("utf8");
    const name = /name="([^"]*)"/.exec(headers)?.[1] ?? "";
    const filename = /filename="([^"]*)"/.exec(headers)?.[1];
    parts.push({ name, filename, data: chunk.subarray(headerEnd + 4) });
    pos = next;
  }
  return parts;
}
