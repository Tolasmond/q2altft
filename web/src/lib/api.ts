export const ROOT = "/mnt/mmc/";

export interface Entry {
  name: string;
  path: string;
  type: "file" | "folder";
  size: number | null;
  mtime: number;
}

export interface SearchResult extends Entry {
  parent: string;
}

export interface Status {
  connected: boolean;
  configured: boolean;
  deviceUrl: string;
  latency?: number;
  error?: string;
}

export interface SearchStatus {
  state: "idle" | "building" | "ready" | "error";
  folders: number;
  files: number;
  totalBytes: number;
  builtAt: number | null;
  error: string | null;
}

export interface JobState {
  id: string;
  kind: "move";
  from: string;
  to: string;
  entryType: "file" | "folder";
  status: "running" | "done" | "failed" | "cancelled";
  totalBytes: number;
  doneBytes: number;
  totalFiles: number;
  doneFiles: number;
  currentFile: string | null;
  leftBehind: string[];
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface AlbumInfo {
  folder: string;
  name: string;
  artist: string;
  album: string;
  mbReleaseGroupId?: string;
  mbReleaseId?: string;
  embeddedArt: boolean | null;
  cover: string | null;
}

export interface CoverCandidate {
  id: string;
  source: "musicbrainz" | "itunes";
  artist: string;
  album: string;
  detail: string;
  thumbUrl: string;
  imageUrl: string;
  confidence: number;
}

/** Matches at or above this are ticked for saving without a second look. */
export const CONFIDENT = 0.85;

export interface ScanAlbum extends AlbumInfo {
  status: "waiting" | "searching" | "found" | "no-match" | "error" | "saved" | "skipped";
  candidates: CoverCandidate[];
  error?: string;
}

export interface ScanState {
  state: "idle" | "indexing" | "reading" | "searching" | "done" | "failed" | "cancelled";
  online: boolean;
  albums: ScanAlbum[];
  albumCount: number;
  done: number;
  total: number;
  error: string | null;
  warnings: string[];
  startedAt: number | null;
  finishedAt: number | null;
}

export class ApiError extends Error {
  status: number;
  code: string;
  data: Record<string, unknown>;
  constructor(status: number, code: string, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

const enc = encodeURIComponent;

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? { "X-Q2altft": "1" } : { "X-Q2altft": "1", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "app-offline", "Lost contact with Q2 Transfer. Is it still running?");
  }
  const text = await res.text();
  let data: Record<string, any> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const err = data.error ?? {};
    throw new ApiError(res.status, err.code ?? "error", err.message ?? `Request failed (${res.status}).`, err);
  }
  return data as T;
}

export const api = {
  status: () => call<Status>("GET", "/api/status"),
  setDevice: (deviceUrl: string) => call<{ deviceUrl: string }>("PUT", "/api/config", { deviceUrl }),
  list: (path: string) => call<{ path: string; entries: Entry[] }>("GET", `/api/list?path=${enc(path)}`),
  createFolder: (parent: string, name: string) => call<{ path: string }>("POST", "/api/folder", { parent, name }),
  remove: (paths: string[]) =>
    call<{ results: { path: string; ok: boolean; error?: string }[] }>("POST", "/api/delete", { paths }),
  rename: (from: string, newName: string, force = false) =>
    call<{ job: JobState }>("POST", "/api/move", { from, newName, force }),
  moveTo: (from: string, toFolder: string, force = false) =>
    call<{ job: JobState }>("POST", "/api/move", { from, toFolder, force }),
  job: (id: string) => call<{ job: JobState }>("GET", `/api/jobs/${enc(id)}`),
  cancelJob: (id: string) => call<{ cancelled: boolean }>("POST", `/api/jobs/${enc(id)}/cancel`),
  checkUpload: (folder: string, files: { name: string; size: number }[]) =>
    call<{ conflicts: { name: string; type: "file" | "folder"; size: number | null; same: boolean }[] }>(
      "POST", "/api/upload/check", { folder, files }),
  search: (q: string, hidden: boolean) =>
    call<{ status: SearchStatus; results: SearchResult[]; total: number }>(
      "GET", `/api/search?q=${enc(q)}${hidden ? "&hidden=1" : ""}`),
  rescan: () => call<{ status: SearchStatus }>("POST", "/api/search/rescan"),
  info: () => call<{ root: string; deviceUrl: string; onlineArtwork: boolean }>("GET", "/api/info"),
  setOnlineArtwork: (onlineArtwork: boolean) =>
    call<{ deviceUrl: string; onlineArtwork: boolean }>("PUT", "/api/config", { onlineArtwork }),
  album: (path: string) => call<{ album: AlbumInfo; online: boolean }>("GET", `/api/artwork/album?path=${enc(path)}`),
  findCovers: (q: { artist: string; album: string; mbReleaseGroupId?: string; mbReleaseId?: string }) =>
    call<{ candidates: CoverCandidate[]; warnings: string[] }>("POST", "/api/artwork/search", q),
  scan: () => call<{ scan: ScanState }>("GET", "/api/artwork/scan"),
  startScan: (rescanCard = false) => call<{ scan: ScanState }>("POST", "/api/artwork/scan", { rescanCard }),
  cancelScan: () => call<{ scan: ScanState }>("POST", "/api/artwork/scan/cancel"),
  /** Saves a finished JPEG as the folder's Folder.jpg. */
  saveCover: async (folder: string, jpeg: Blob, replace: boolean) => {
    let res: Response;
    try {
      res = await fetch(`/api/artwork?folder=${enc(folder)}${replace ? "&replace=1" : ""}`, {
        method: "PUT", headers: { "X-Q2altft": "1", "Content-Type": "image/jpeg" }, body: jpeg,
      });
    } catch {
      throw new ApiError(0, "app-offline", "Lost contact with Q2 Transfer. Is it still running?");
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))).error ?? {};
      throw new ApiError(res.status, err.code ?? "error", err.message ?? `Saving failed (${res.status}).`, err);
    }
  },
  /** A remote cover image, fetched through the local server. */
  coverImageUrl: (src: string) => `/api/artwork/image?src=${enc(src)}`,
  fileUrl: (path: string, download = false) => `/api/file?path=${enc(path)}${download ? "&download=1" : ""}`,
  coverUrl: (folder: string, version = 0) => `/api/cover?path=${enc(folder)}${version ? `&v=${version}` : ""}`,
};

/** Uploads one file with progress. Uses XHR because fetch can't report upload progress. */
export function uploadFile(
  file: Blob, folder: string, name: string, overwrite: boolean, onProgress: (loaded: number) => void,
): { promise: Promise<void>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<void>((resolve, reject) => {
    xhr.open("PUT", `/api/upload?folder=${enc(folder)}&name=${enc(name)}${overwrite ? "&overwrite=1" : ""}`);
    xhr.setRequestHeader("X-Q2altft", "1");
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = `Upload failed (${xhr.status}).`;
      let code = "error";
      try {
        const err = JSON.parse(xhr.responseText).error;
        message = err.message ?? message;
        code = err.code ?? code;
      } catch {
        /* ignore */
      }
      reject(new ApiError(xhr.status, code, message));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "The connection was lost during the upload."));
    xhr.onabort = () => reject(new ApiError(0, "aborted", "Cancelled."));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}

// ------------------------------------------------------------- paths

export function parentOf(path: string): string {
  const p = path.replace(/\/$/, "");
  return p.slice(0, p.lastIndexOf("/") + 1);
}

export function baseName(path: string): string {
  const p = path.replace(/\/$/, "");
  return p.slice(p.lastIndexOf("/") + 1);
}

/** "/mnt/mmc/Queen/Innuendo/" -> "Queen/Innuendo" */
export function displayPath(path: string): string {
  return path.startsWith(ROOT) ? path.slice(ROOT.length).replace(/\/$/, "") : path;
}

export function crumbs(folder: string): { name: string; path: string }[] {
  const out = [{ name: "SD card", path: ROOT }];
  let cur = ROOT;
  for (const seg of displayPath(folder).split("/").filter(Boolean)) {
    cur += seg + "/";
    out.push({ name: seg, path: cur });
  }
  return out;
}
