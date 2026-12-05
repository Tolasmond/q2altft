import { api, ApiError, baseName, displayPath, parentOf, uploadFile, type Entry, type JobState } from "./api";
import { isJunk, isSupported, plural } from "./format";
import { app, toasts, ui } from "./state.svelte";

export interface UploadItem {
  id: number;
  name: string;
  folder: string;
  size: number;
  loaded: number;
  status: "queued" | "uploading" | "done" | "failed" | "cancelled";
  error?: string;
  overwrite: boolean;
}

export interface PendingFile {
  file: File;
  relDir: string; // "" or "Album/CD1"
}

// Non-reactive companions to the reactive items.
const files = new Map<number, File>();
const aborts = new Map<number, () => void>();

class Activity {
  uploads = $state<UploadItem[]>([]);
  jobs = $state<JobState[]>([]);
  expanded = $state(true);
  speed = $state(0); // bytes per second

  private nextId = 1;
  private pumping = false;
  private samples: { t: number; bytes: number }[] = [];
  private sentTotal = 0;
  private batch = { done: 0, failed: 0 };

  activeUploads = $derived(this.uploads.filter((u) => u.status === "queued" || u.status === "uploading"));
  activeJobs = $derived(this.jobs.filter((j) => j.status === "running"));
  busy = $derived(this.activeUploads.length > 0 || this.activeJobs.length > 0);
  hasItems = $derived(this.uploads.length > 0 || this.jobs.length > 0);

  remainingBytes = $derived(this.activeUploads.reduce((n, u) => n + (u.size - u.loaded), 0));

  // ----------------------------------------------------------- uploads

  /** Queues files for upload into `dest`, recreating any relative folders. */
  async addFiles(list: PendingFile[], dest: string) {
    const wanted: PendingFile[] = [];
    const skipped: string[] = [];
    for (const p of list) {
      if (isJunk(p.file.name)) continue;
      if (!isSupported(p.file.name)) skipped.push(p.file.name);
      else wanted.push(p);
    }
    if (skipped.length) {
      toasts.show("warning",
        `Skipped ${plural(skipped.length, "file")} the Q2 doesn't accept`,
        skipped.slice(0, 4).join(", ") + (skipped.length > 4 ? `, and ${skipped.length - 4} more` : ""));
    }
    if (!wanted.length) return;

    // Group by destination folder and look for name clashes.
    const byFolder = new Map<string, PendingFile[]>();
    for (const p of wanted) {
      const folder = dest + (p.relDir ? p.relDir.split("/").filter(Boolean).map((s) => s + "/").join("") : "");
      if (!byFolder.has(folder)) byFolder.set(folder, []);
      byFolder.get(folder)!.push(p);
    }
    // Names already waiting in the queue count as taken, too.
    const queued = new Set(this.activeUploads.map((u) => (u.folder + u.name).toLowerCase()));

    // Files already on the player with the same size were most likely uploaded
    // before (an earlier, interrupted batch), so they're skipped without asking.
    // Same name with a different size (a partial copy, or a different version)
    // goes to the conflict prompt.
    const conflicts: { folder: string; name: string }[] = [];
    const identical = new Set<string>();
    try {
      for (const [folder, items] of byFolder) {
        const { conflicts: c } = await api.checkUpload(folder, items.map((p) => ({ name: p.file.name, size: p.file.size })));
        const found = new Map(c.map((x) => [x.name.toLowerCase(), x]));
        for (const p of items) {
          const key = (folder + p.file.name).toLowerCase();
          const x = found.get(p.file.name.toLowerCase());
          if (queued.has(key)) conflicts.push({ folder, name: p.file.name });
          else if (x?.same) identical.add(key);
          else if (x) conflicts.push({ folder, name: p.file.name });
        }
      }
    } catch (err) {
      toasts.show("error", "Couldn't start the upload", (err as Error).message);
      return;
    }
    if (identical.size) {
      const all = identical.size === wanted.length;
      toasts.show("info",
        all
          ? identical.size === 1 ? "This file is already on the player" : `All ${identical.size} files are already on the player`
          : `Skipped ${plural(identical.size, "file")} already on the player`,
        "Same name and size. To send one again anyway, delete it on the player first.");
      if (all) return;
    }

    let overwrite = false;
    const skip = new Set<string>();
    if (conflicts.length) {
      const folders = new Set(conflicts.map((c) => c.folder));
      const choice = await ui.askConflict(
        folders.size === 1 ? [...folders][0] : dest,
        conflicts.map((c) => (folders.size === 1 ? c.name : displayPath(c.folder + c.name))),
      );
      if (choice === "cancel") return;
      if (choice === "replace") overwrite = true;
      else for (const c of conflicts) skip.add((c.folder + c.name).toLowerCase());
    }

    for (const [folder, items] of byFolder) {
      for (const p of items) {
        const key = (folder + p.file.name).toLowerCase();
        if (skip.has(key) || identical.has(key)) continue;
        const id = this.nextId++;
        files.set(id, p.file);
        this.uploads.push({
          id, name: p.file.name, folder, size: p.file.size, loaded: 0, status: "queued", overwrite,
        });
      }
    }
    this.expanded = true;
    void this.pump();
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    this.batch = { done: 0, failed: 0 };
    try {
      for (;;) {
        const item = this.uploads.find((u) => u.status === "queued");
        if (!item) break;
        await this.uploadOne(item);
      }
    } finally {
      this.pumping = false;
      this.speed = 0;
      this.samples = [];
    }
  }

  private async uploadOne(item: UploadItem) {
    const file = files.get(item.id);
    if (!file) {
      item.status = "failed";
      item.error = "The file is no longer available. Add it again.";
      return;
    }
    item.status = "uploading";
    item.loaded = 0;
    item.error = undefined;
    let last = 0;
    const { promise, abort } = uploadFile(file, item.folder, item.name, item.overwrite, (loaded) => {
      item.loaded = loaded;
      this.sentTotal += loaded - last;
      last = loaded;
      this.sample();
    });
    aborts.set(item.id, abort);
    try {
      await promise;
      item.loaded = item.size;
      item.status = "done";
      this.batch.done++;
      files.delete(item.id);
      // Refresh if the file (or a new subfolder holding it) appears in the current view.
      if (item.folder.toLowerCase().startsWith(app.path.toLowerCase())) app.scheduleRefresh();
    } catch (err) {
      const e = err as ApiError;
      if (e.code === "aborted") item.status = "cancelled";
      else {
        item.status = "failed";
        item.error = e.message;
        this.batch.failed++;
      }
    } finally {
      aborts.delete(item.id);
    }
    if (!this.uploads.some((u) => u.status === "queued")) this.finishBatch();
  }

  private finishBatch() {
    const { done, failed } = this.batch;
    if (failed) toasts.show("error", `${plural(failed, "upload")} failed`, "See the activity panel for details.");
    else if (done) toasts.show("success", "Upload complete", `${plural(done, "file")} on the player.`);
  }

  private sample() {
    const t = performance.now();
    this.samples.push({ t, bytes: this.sentTotal });
    while (this.samples.length > 2 && t - this.samples[0].t > 4000) this.samples.shift();
    const first = this.samples[0];
    const dt = (t - first.t) / 1000;
    if (dt > 0.5) this.speed = (this.sentTotal - first.bytes) / dt;
  }

  cancel(id: number) {
    const item = this.uploads.find((u) => u.id === id);
    if (!item) return;
    if (item.status === "queued") {
      item.status = "cancelled";
      files.delete(id);
    } else if (item.status === "uploading") aborts.get(id)?.();
  }

  cancelAll() {
    for (const u of this.uploads) if (u.status === "queued") this.cancel(u.id);
    for (const u of this.uploads) if (u.status === "uploading") this.cancel(u.id);
    for (const j of this.activeJobs) void this.cancelJob(j.id);
  }

  retry(id: number) {
    const item = this.uploads.find((u) => u.id === id);
    if (!item || !files.has(id)) return;
    item.status = "queued";
    item.loaded = 0;
    item.error = undefined;
    void this.pump();
  }

  canRetry(id: number) {
    return files.has(id);
  }

  clearFinished() {
    this.uploads = this.uploads.filter((u) => u.status === "queued" || u.status === "uploading");
    for (const id of [...files.keys()]) if (!this.uploads.some((u) => u.id === id)) files.delete(id);
    this.jobs = this.jobs.filter((j) => j.status === "running");
  }

  // ----------------------------------------------------------- rename / move

  async rename(entry: Entry, newName: string) {
    await this.runMove(entry, (force) => api.rename(entry.path, newName, force));
  }

  async moveTo(entries: Entry[], folder: string) {
    let moved = 0;
    for (const e of entries) {
      const ok = await this.runMove(e, (force) => api.moveTo(e.path, folder, force), true);
      if (ok) moved++;
    }
    if (moved && entries.length > 1) {
      toasts.show("success", `Moved ${plural(moved, "item")}`, `to ${displayPath(folder) || "SD card"}`);
    }
  }

  /** Starts a move job (asking about unsupported files if needed) and waits for it. */
  private async runMove(
    entry: Entry, start: (force: boolean) => Promise<{ job: JobState }>, quiet = false,
  ): Promise<boolean> {
    let job: JobState;
    try {
      ({ job } = await start(false));
    } catch (err) {
      const e = err as ApiError;
      if (e.code !== "unsupported-files") {
        toasts.show("error", `Couldn't move “${entry.name}”`, e.message);
        return false;
      }
      const ok = await ui.askUnsupported(entry, (e.data.files as string[]) ?? []);
      if (!ok) return false;
      try {
        ({ job } = await start(true));
      } catch (err2) {
        toasts.show("error", `Couldn't move “${entry.name}”`, (err2 as Error).message);
        return false;
      }
    }
    this.jobs.push(job);
    this.expanded = true;
    const final = await this.track(job.id);
    app.scheduleRefresh(0);
    if (final.status === "done") {
      if (!quiet) {
        const sameFolder = parentOf(final.from) === parentOf(final.to);
        toasts.show("success", sameFolder ? `Renamed to “${baseName(final.to)}”` : `Moved “${entry.name}”`);
      }
      if (final.leftBehind.length) {
        toasts.show("warning", `${plural(final.leftBehind.length, "file")} stayed in the old folder`,
          "The Q2 doesn't accept these file types, so they couldn't be copied.");
      }
      return true;
    }
    if (final.status === "failed") toasts.show("error", `Couldn't move “${entry.name}”`, final.error ?? "");
    // A cancelled case-only rename can leave the files under a temporary name: say where.
    else if (final.status === "cancelled" && final.error) toasts.show("warning", `Renaming “${entry.name}” was cancelled`, final.error);
    return false;
  }

  private async track(id: string): Promise<JobState> {
    for (;;) {
      await new Promise((r) => setTimeout(r, 400));
      let job: JobState;
      try {
        ({ job } = await api.job(id));
      } catch {
        continue;
      }
      const i = this.jobs.findIndex((j) => j.id === id);
      if (i >= 0) this.jobs[i] = job;
      if (job.status !== "running") return job;
    }
  }

  async cancelJob(id: string) {
    try {
      await api.cancelJob(id);
    } catch {
      /* it may have just finished */
    }
  }
}

export const activity = new Activity();

// ------------------------------------------------------------- collecting dropped files

/** Reads files (recursively, for folders) from a drop event. Call synchronously in the handler. */
export function filesFromDrop(dt: DataTransfer): Promise<PendingFile[]> {
  const entries = [...dt.items]
    .filter((i) => i.kind === "file")
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return Promise.resolve([...dt.files].map((file) => ({ file, relDir: "" })));

  const out: PendingFile[] = [];
  const walk = async (entry: FileSystemEntry, relDir: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ file, relDir });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const dir = relDir ? `${relDir}/${entry.name}` : entry.name;
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walk(child, dir);
      }
    }
  };
  return Promise.all(entries.map((e) => walk(e, ""))).then(() => out);
}

/** Converts a FileList from <input webkitdirectory> into files with relative folders. */
export function filesFromInput(list: FileList): PendingFile[] {
  return [...list].map((file) => {
    const rel = file.webkitRelativePath || "";
    return { file, relDir: rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "" };
  });
}
