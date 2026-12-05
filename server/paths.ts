// Path helpers. Device paths are POSIX-style absolute paths under ROOT.
// Folder paths handed to the device always end with "/"; file paths never do.

export const ROOT = "/mnt/mmc/";

export const AUDIO_TYPES = [
  "ISO", "DFF", "DSF", "APE", "FLAC", "AIF", "AIFF", "WAV", "M4A", "AAC",
  "MP2", "AC3", "DTS", "MP3", "OGG", "OPUS", "WMA",
];
export const PLAYLIST_TYPES = ["CUE", "M3U", "M3U8"];
export const IMAGE_TYPES = ["PNG", "JPG", "JPEG"];
export const LYRIC_TYPES = ["LRC"];
export const FIRMWARE_TYPES = ["BIN"];

export const SUPPORTED_TYPES = [
  ...AUDIO_TYPES, ...PLAYLIST_TYPES, ...IMAGE_TYPES, ...LYRIC_TYPES, ...FIRMWARE_TYPES,
];

export class PathError extends Error {}

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : "";
}

export function isSupportedType(name: string): boolean {
  return SUPPORTED_TYPES.includes(extOf(name));
}

/** Characters FAT/exFAT (and the device) can't store in a name. */
const INVALID_NAME = /[\\/:*?"<>|\u0000-\u001f]/;

export function validateName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new PathError("Name can't be empty.");
  if (trimmed === "." || trimmed === "..") throw new PathError(`"${trimmed}" isn't a valid name.`);
  if (INVALID_NAME.test(trimmed)) {
    throw new PathError('Names can\'t contain any of these characters: \\ / : * ? " < > |');
  }
  if (/[. ]$/.test(trimmed)) throw new PathError("Names can't end with a dot or a space.");
  if (new TextEncoder().encode(trimmed).length > 255) throw new PathError("That name is too long.");
  return trimmed;
}

/**
 * Normalizes a device path: collapses duplicate slashes, rejects "." and ".."
 * segments, and requires it to be inside ROOT. Returns it without a trailing slash
 * (except ROOT itself, which is returned as ROOT).
 */
export function normalize(input: string): string {
  if (typeof input !== "string" || !input.startsWith("/")) {
    throw new PathError("Path must be absolute.");
  }
  const parts = input.split("/").filter((p) => p.length > 0);
  for (const p of parts) {
    if (p === "." || p === "..") throw new PathError("Path can't contain . or .. segments.");
  }
  const joined = "/" + parts.join("/");
  if (joined + "/" === ROOT) return ROOT;
  if (!joined.startsWith(ROOT)) throw new PathError(`Path must be inside ${ROOT}.`);
  return joined;
}

export function asFolder(path: string): string {
  const p = normalize(path);
  return p.endsWith("/") ? p : p + "/";
}

export function asFile(path: string): string {
  const p = normalize(path);
  if (p === ROOT) throw new PathError("The card root isn't a file.");
  return p;
}

export function isRoot(path: string): boolean {
  return normalize(path) === ROOT;
}

export function parentOf(path: string): string {
  const p = normalize(path);
  if (p === ROOT) throw new PathError("The card root has no parent.");
  return p.slice(0, p.lastIndexOf("/") + 1);
}

export function baseName(path: string): string {
  const p = normalize(path);
  if (p === ROOT) return "";
  return p.slice(p.lastIndexOf("/") + 1);
}

export function join(folder: string, ...names: string[]): string {
  let out = asFolder(folder);
  names.forEach((n, i) => {
    out += n.replace(/^\/+|\/+$/g, "");
    if (i < names.length - 1) out += "/";
  });
  return normalize(out);
}

/** True when `child` is `parent` or anything inside it. */
export function isWithin(child: string, parent: string): boolean {
  const c = asFolder(child).toLowerCase();
  const p = asFolder(parent).toLowerCase();
  return c.startsWith(p);
}

/** Every folder from just below ROOT down to `folder`, e.g. /mnt/mmc/a/, /mnt/mmc/a/b/. */
export function ancestry(folder: string): string[] {
  const f = asFolder(folder);
  const rel = f.slice(ROOT.length).split("/").filter(Boolean);
  const out: string[] = [];
  let cur = ROOT;
  for (const seg of rel) {
    cur += seg + "/";
    out.push(cur);
  }
  return out;
}

const MIME: Record<string, string> = {
  MP3: "audio/mpeg", FLAC: "audio/flac", WAV: "audio/wav", OGG: "audio/ogg", OPUS: "audio/ogg",
  M4A: "audio/mp4", AAC: "audio/aac", AIF: "audio/aiff", AIFF: "audio/aiff", WMA: "audio/x-ms-wma",
  APE: "audio/x-ape", DSF: "audio/x-dsf", DFF: "audio/x-dff", MP2: "audio/mpeg", AC3: "audio/ac3",
  DTS: "audio/vnd.dts", JPG: "image/jpeg", JPEG: "image/jpeg", PNG: "image/png",
  LRC: "text/plain; charset=utf-8", CUE: "text/plain; charset=utf-8",
  M3U: "audio/x-mpegurl", M3U8: "application/vnd.apple.mpegurl",
};

export function mimeOf(name: string): string {
  return MIME[extOf(name)] ?? "application/octet-stream";
}
