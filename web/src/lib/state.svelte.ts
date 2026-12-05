import { SvelteSet } from "svelte/reactivity";
import { api, ApiError, ROOT, displayPath, type AlbumInfo, type CoverCandidate, type Entry, type Status } from "./api";
import { canPlay, collator } from "./format";

// ------------------------------------------------------------- preferences

function pref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem("q2." + key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}

export function savePref(key: string, value: unknown) {
  try {
    localStorage.setItem("q2." + key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

// ------------------------------------------------------------- navigation

export function pathFromHash(): string {
  const raw = location.hash.replace(/^#\/?/, "");
  if (!raw) return ROOT;
  try {
    const segs = raw.split("/").filter(Boolean).map(decodeURIComponent);
    return ROOT + segs.map((s) => s + "/").join("");
  } catch {
    return ROOT;
  }
}

/** The "Missing covers" screen lives at #covers; everything else is a folder. */
export const COVERS_HASH = "#covers";
export const screenFromHash = (): "files" | "covers" => (location.hash === COVERS_HASH ? "covers" : "files");

export function hashFor(path: string): string {
  const rel = displayPath(path);
  return "#/" + rel.split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

export function navigate(path: string) {
  const h = hashFor(path);
  if (location.hash === h || (h === "#/" && !location.hash)) void app.load(path);
  else location.hash = h;
}

// ------------------------------------------------------------- browser state

export type SortKey = "name" | "size" | "mtime";

class AppState {
  status = $state<Status | null>(null);
  path = $state(ROOT);
  entries = $state<Entry[]>([]);
  loading = $state(false);
  loadedPath = $state<string | null>(null);
  error = $state<ApiError | null>(null);
  selection = new SvelteSet<string>();
  anchor: string | null = null;
  sortKey = $state<SortKey>(pref("sortKey", "name"));
  sortDir = $state<1 | -1>(pref("sortDir", 1));
  view = $state<"list" | "grid">(pref("view", "list"));
  showHidden = $state<boolean>(pref("hidden", false));
  highlight = $state<string | null>(null);
  query = $state("");
  screen = $state<"files" | "covers">("files");
  /** Whether covers may be looked up online (Settings). */
  onlineArtwork = $state(true);
  /** Bumped when a cover changes, so cover images reload. */
  coverVersion = $state(0);

  visible = $derived.by(() => {
    const list = this.showHidden ? this.entries : this.entries.filter((e) => !e.name.startsWith("."));
    const key = this.sortKey;
    const dir = this.sortDir;
    return [...list].sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      let c = 0;
      if (key === "size") c = (a.size ?? 0) - (b.size ?? 0);
      else if (key === "mtime") c = a.mtime - b.mtime;
      if (c === 0) c = collator.compare(a.name, b.name);
      return c * dir;
    });
  });

  selected = $derived(this.visible.filter((e) => this.selection.has(e.path)));
  playable = $derived(this.visible.filter((e) => e.type === "file" && canPlay(e.name)));

  private seq = 0;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;

  async load(path: string, opts: { quiet?: boolean } = {}) {
    const seq = ++this.seq;
    const changed = path !== this.path;
    this.path = path;
    if (changed) {
      this.selection.clear();
      this.anchor = null;
    }
    if (!opts.quiet) this.loading = true;
    try {
      const { entries } = await api.list(path);
      if (seq !== this.seq) return;
      this.entries = entries;
      this.loadedPath = path;
      this.error = null;
      for (const p of [...this.selection]) if (!entries.some((e) => e.path === p)) this.selection.delete(p);
    } catch (err) {
      if (seq !== this.seq) return;
      this.error = err instanceof ApiError ? err : new ApiError(0, "error", String(err));
      if (changed) this.entries = [];
    } finally {
      if (seq === this.seq) this.loading = false;
    }
  }

  refresh() {
    return this.load(this.path, { quiet: true });
  }

  /** Coalesces bursts of refresh requests (e.g. during a batch upload). */
  scheduleRefresh(delay = 400) {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, delay);
  }

  setSort(key: SortKey) {
    if (this.sortKey === key) this.sortDir = this.sortDir === 1 ? -1 : 1;
    else {
      this.sortKey = key;
      this.sortDir = key === "name" ? 1 : -1;
    }
    savePref("sortKey", this.sortKey);
    savePref("sortDir", this.sortDir);
  }

  setView(view: "list" | "grid") {
    this.view = view;
    savePref("view", view);
  }

  toggleHidden() {
    this.showHidden = !this.showHidden;
    savePref("hidden", this.showHidden);
  }

  /** Click selection with Ctrl/Cmd (toggle) and Shift (range) support. */
  select(entry: Entry, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, toggleOnly = false) {
    const list = this.visible;
    if (e.shiftKey && this.anchor) {
      const a = list.findIndex((x) => x.path === this.anchor);
      const b = list.findIndex((x) => x.path === entry.path);
      if (a >= 0 && b >= 0) {
        if (!(e.ctrlKey || e.metaKey)) this.selection.clear();
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) this.selection.add(list[i].path);
        return;
      }
    }
    if (toggleOnly || e.ctrlKey || e.metaKey) {
      if (this.selection.has(entry.path)) this.selection.delete(entry.path);
      else this.selection.add(entry.path);
    } else {
      const only = this.selection.size === 1 && this.selection.has(entry.path);
      this.selection.clear();
      if (!only) this.selection.add(entry.path);
    }
    this.anchor = entry.path;
  }

  selectAll() {
    for (const e of this.visible) this.selection.add(e.path);
  }
}

export const app = new AppState();

// ------------------------------------------------------------- toasts

export interface Toast {
  id: number;
  kind: "info" | "success" | "error" | "warning";
  message: string;
  detail?: string;
}

class Toasts {
  items = $state<Toast[]>([]);
  private next = 1;

  show(kind: Toast["kind"], message: string, detail?: string) {
    const id = this.next++;
    this.items.push({ id, kind, message, detail });
    if (this.items.length > 4) this.items.shift();
    setTimeout(() => this.dismiss(id), kind === "error" || kind === "warning" ? 9000 : 4500);
  }

  dismiss(id: number) {
    const i = this.items.findIndex((t) => t.id === id);
    if (i >= 0) this.items.splice(i, 1);
  }
}

export const toasts = new Toasts();

// ------------------------------------------------------------- dialogs

export type ConflictChoice = "replace" | "skip" | "cancel";

export type Dialog =
  | { kind: "newFolder" }
  | { kind: "rename"; entry: Entry }
  | { kind: "move"; entries: Entry[] }
  | { kind: "delete"; entries: Entry[] }
  | { kind: "settings" }
  | { kind: "shortcuts" }
  | {
      kind: "cover";
      folder: string;
      /** Already known from a scan, to avoid looking it up again. */
      initial?: { album: AlbumInfo; candidates: CoverCandidate[] };
      onsaved?: () => void;
    }
  | { kind: "conflict"; folder: string; names: string[]; resolve: (c: ConflictChoice) => void }
  | { kind: "unsupported"; entry: Entry; files: string[]; resolve: (ok: boolean) => void };

class UI {
  dialog = $state<Dialog | null>(null);

  open(d: Dialog) {
    this.dialog = d;
  }

  close() {
    const d = this.dialog;
    this.dialog = null;
    // Closing a question dialog without answering counts as "cancel".
    if (d?.kind === "conflict") d.resolve("cancel");
    if (d?.kind === "unsupported") d.resolve(false);
  }

  askConflict(folder: string, names: string[]): Promise<ConflictChoice> {
    return new Promise((resolve) => {
      this.dialog = {
        kind: "conflict", folder, names,
        resolve: (c) => {
          this.dialog = null;
          resolve(c);
        },
      };
    });
  }

  askUnsupported(entry: Entry, files: string[]): Promise<boolean> {
    return new Promise((resolve) => {
      this.dialog = {
        kind: "unsupported", entry, files,
        resolve: (ok) => {
          this.dialog = null;
          resolve(ok);
        },
      };
    });
  }
}

export const ui = new UI();
