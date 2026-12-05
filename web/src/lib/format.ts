export const SUPPORTED = {
  audio: ["ISO", "DFF", "DSF", "APE", "FLAC", "AIF", "AIFF", "WAV", "M4A", "AAC", "MP2", "AC3", "DTS", "MP3", "OGG", "OPUS", "WMA"],
  playlist: ["CUE", "M3U", "M3U8"],
  image: ["PNG", "JPG", "JPEG"],
  lyrics: ["LRC"],
  firmware: ["BIN"],
};
const ALL = Object.values(SUPPORTED).flat();

export type FileKind = "folder" | "audio" | "playlist" | "image" | "lyrics" | "firmware" | "other";

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : "";
}

export function kindOf(name: string, type: "file" | "folder" = "file"): FileKind {
  if (type === "folder") return "folder";
  const ext = extOf(name);
  for (const [kind, list] of Object.entries(SUPPORTED)) {
    if (list.includes(ext)) return kind as FileKind;
  }
  return "other";
}

export function isSupported(name: string): boolean {
  return ALL.includes(extOf(name));
}

/** Operating-system clutter that should never be uploaded. */
export function isJunk(name: string): boolean {
  return name.startsWith("._") || [".ds_store", "thumbs.db", "desktop.ini"].includes(name.toLowerCase());
}

const PLAYABLE: Record<string, string> = {
  MP3: "audio/mpeg", FLAC: "audio/flac", WAV: "audio/wav", OGG: "audio/ogg", OPUS: 'audio/ogg; codecs="opus"', M4A: "audio/mp4", AAC: "audio/aac",
  AIF: "audio/aiff", AIFF: "audio/aiff",
};
let probe: HTMLAudioElement | null = null;
export function canPlay(name: string): boolean {
  const mime = PLAYABLE[extOf(name)];
  if (!mime) return false;
  probe ??= document.createElement("audio");
  return probe.canPlayType(mime) !== "";
}

export function formatSize(bytes: number | null | undefined): string {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const dateFmt = new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric" });
const fullFmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

export function formatDate(unixSeconds: number): string {
  if (!unixSeconds) return "";
  const diff = unixSeconds * 1000 - Date.now();
  const abs = Math.abs(diff);
  if (abs < 60_000) return "Just now";
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), "minute");
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), "hour");
  if (abs < 7 * 86_400_000) return rtf.format(Math.round(diff / 86_400_000), "day");
  return dateFmt.format(unixSeconds * 1000);
}

export function formatFullDate(unixSeconds: number): string {
  return unixSeconds ? fullFmt.format(unixSeconds * 1000) : "";
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const s = Math.floor(seconds % 60);
  const m = Math.floor(seconds / 60) % 60;
  const h = Math.floor(seconds / 3600);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)} s left`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min left`;
  return `${(seconds / 3600).toFixed(1)} h left`;
}

export function plural(n: number, one: string, many = one + "s"): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const INVALID = /[\\/:*?"<>|\u0000-\u001f]/;
/** Mirrors the server's name rules so dialogs can explain problems as you type. */
export function nameProblem(name: string): string | null {
  const t = name.trim();
  if (!t) return "Enter a name.";
  if (t === "." || t === "..") return "That isn't a valid name.";
  if (INVALID.test(t)) return 'Names can\'t contain \\ / : * ? " < > |';
  if (/[. ]$/.test(t)) return "Names can't end with a dot.";
  if (new TextEncoder().encode(t).length > 255) return "That name is too long.";
  return null;
}
