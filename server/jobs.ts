// Rename and move. The device has no move endpoint, so a move is emulated:
// copy everything to the new location (download, upload, verify size), and only
// once every file has arrived intact, delete the original. If anything fails or
// the user cancels, the partial copy is removed and the original is untouched.

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { DeviceError, type Entry, type Q2Device } from "./device.ts";
import {
  ROOT, PathError, asFolder, baseName, extOf, isSupportedType, isWithin, join, normalize, parentOf,
  validateName,
} from "./paths.ts";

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
  leftBehind: string[]; // unsupported files left in the old folder
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export class UnsupportedFilesError extends Error {
  files: string[];
  constructor(files: string[]) {
    super(`${files.length} file(s) can't be moved because the player won't accept them as uploads.`);
    this.files = files;
  }
}

interface Plan {
  src: Entry;
  from: string; // normalized, no trailing slash
  to: string;
  folders: string[]; // source subfolders (relative), parents first
  files: { rel: string; size: number }[]; // supported files to copy (relative)
  leftBehind: string[]; // relative paths of unsupported files
  caseOnly: boolean;
}

/** Called after a job: folders to re-read shallowly, and folders to re-read entirely. */
export type ChangeListener = (folders: string[], deep: string[]) => void;

export class JobManager {
  private device: Q2Device;
  private jobs = new Map<string, { state: JobState; abort: AbortController }>();
  private onChange: ChangeListener;

  constructor(device: Q2Device, onChange: ChangeListener) {
    this.device = device;
    this.onChange = onChange;
  }

  get(id: string): JobState | null {
    return this.jobs.get(id)?.state ?? null;
  }

  list(): JobState[] {
    return [...this.jobs.values()].map((j) => j.state);
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.state.status !== "running") return false;
    job.abort.abort();
    return true;
  }

  /**
   * Validates a move and starts it in the background. Throws (synchronously with
   * respect to the caller's await) for anything that can be detected up front.
   */
  async startMove(fromInput: string, toInput: string, force: boolean): Promise<JobState> {
    const plan = await this.plan(fromInput, toInput, force);
    const abort = new AbortController();
    const state: JobState = {
      id: randomUUID(),
      kind: "move",
      from: plan.src.path,
      to: plan.src.type === "folder" ? plan.to + "/" : plan.to,
      entryType: plan.src.type,
      status: "running",
      totalBytes: plan.files.reduce((n, f) => n + f.size, 0) * 2 * (plan.caseOnly ? 2 : 1),
      doneBytes: 0,
      totalFiles: plan.files.length * (plan.caseOnly ? 2 : 1),
      doneFiles: 0,
      currentFile: null,
      leftBehind: plan.leftBehind,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.jobs.set(state.id, { state, abort });
    this.prune();
    void this.run(plan, state, abort.signal);
    return state;
  }

  private prune() {
    const cutoff = Date.now() - 30 * 60_000;
    for (const [id, j] of this.jobs) {
      if (j.state.finishedAt && j.state.finishedAt < cutoff) this.jobs.delete(id);
    }
  }

  private async plan(fromInput: string, toInput: string, force: boolean): Promise<Plan> {
    const from = normalize(fromInput);
    const toRaw = normalize(toInput);
    if (from === ROOT) throw new PathError("The card root can't be moved.");
    if (toRaw === ROOT) throw new PathError("Choose a name for the destination.");
    const to = join(parentOf(toRaw), validateName(baseName(toRaw)));

    if (from === to) throw new PathError("The new location is the same as the old one.");
    const src = await this.device.stat(from);
    if (!src) throw new DeviceError("not-found", `"${baseName(from)}" doesn't exist on the player.`);

    const caseOnly = from.toLowerCase() === to.toLowerCase();
    if (!caseOnly) {
      if (src.type === "folder" && isWithin(to, from)) {
        throw new PathError("A folder can't be moved inside itself.");
      }
      const existing = await this.device.stat(to);
      if (existing) {
        throw new DeviceError("conflict", `"${existing.name}" already exists in the destination folder.`);
      }
      const destParent = await this.device.stat(parentOf(to));
      if (!destParent || destParent.type !== "folder") {
        throw new DeviceError("not-found", "The destination folder doesn't exist.");
      }
    }

    if (src.type === "file") {
      if (!isSupportedType(src.name)) {
        throw new DeviceError("unsupported",
          `"${src.name}" can't be renamed: the player won't accept .${extOf(src.name).toLowerCase() || "?"} files as uploads, so it can't be copied.`);
      }
      if (!isSupportedType(baseName(to))) {
        throw new DeviceError("unsupported",
          "The new name must keep a file type the player accepts (for example .flac or .mp3).");
      }
      return {
        src, from, to, folders: [], files: [{ rel: "", size: src.size ?? 0 }], leftBehind: [], caseOnly,
      };
    }

    const tree = await this.device.walk(src.path);
    const base = asFolder(src.path);
    const folders: string[] = [];
    const files: { rel: string; size: number }[] = [];
    const leftBehind: string[] = [];
    for (const e of tree) {
      const rel = e.path.slice(base.length).replace(/\/$/, "");
      if (e.type === "folder") folders.push(rel);
      else if (isSupportedType(e.name)) files.push({ rel, size: e.size ?? 0 });
      else leftBehind.push(rel);
    }
    if (leftBehind.length && !force) throw new UnsupportedFilesError(leftBehind);
    if (leftBehind.length && caseOnly) {
      throw new DeviceError("unsupported",
        "This folder contains files the player won't accept as uploads, so it can't be renamed by changing letter case alone. Rename it to a different name instead.");
    }
    return { src, from, to, folders, files, leftBehind, caseOnly };
  }

  private async run(plan: Plan, state: JobState, signal: AbortSignal) {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "q2altft-"));
    const changed = new Set<string>([parentOf(plan.from), parentOf(plan.to)]);
    let final: JobState["status"] = "failed";
    let error: string | null = null;
    try {
      if (plan.caseOnly) {
        // The card's filesystem is case-insensitive, so "abc" -> "ABC" has to go via
        // an intermediate name, otherwise the copy would land on top of the original.
        const ext = plan.src.type === "file" ? "." + extOf(plan.src.name).toLowerCase() : "";
        const stem = plan.src.type === "file" ? baseName(plan.to).slice(0, -ext.length) : baseName(plan.to);
        const mid = join(parentOf(plan.to), `${stem}.q2altft-${Date.now().toString(36)}${ext}`);
        await this.copyAndDelete({ ...plan, to: mid }, plan.from, mid, state, signal, tmp);
        try {
          await this.copyAndDelete(plan, mid, plan.to, state, signal, tmp);
        } catch (err) {
          throw new Error(`${messageOf(err)} Your files are safe under the temporary name "${baseName(mid)}".`);
        }
      } else {
        await this.copyAndDelete(plan, plan.from, plan.to, state, signal, tmp);
      }
      final = "done";
    } catch (err) {
      final = signal.aborted ? "cancelled" : "failed";
      error = signal.aborted ? null : messageOf(err);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
      // The source folder may still exist (unsupported files left behind), so re-read it fully.
      this.onChange([...changed], plan.src.type === "folder" ? [plan.from] : []);
      // Publish the outcome last, so anyone polling sees a fully finished job.
      state.currentFile = null;
      state.error = error;
      state.finishedAt = Date.now();
      state.status = final;
    }
  }

  /** Copies plan's tree from `from` to `to`, verifies it, then deletes the source. */
  private async copyAndDelete(
    plan: Plan, from: string, to: string, state: JobState, signal: AbortSignal, tmp: string,
  ) {
    const isFolder = plan.src.type === "folder";
    try {
      if (isFolder) {
        await this.device.mkdirp(to);
        for (const rel of plan.folders) {
          throwIfAborted(signal);
          await this.device.mkdirp(join(to, rel));
        }
      }
      for (const f of plan.files) {
        throwIfAborted(signal);
        const srcFile = isFolder ? join(from, f.rel) : from;
        const dstFile = isFolder ? join(to, f.rel) : to;
        await this.copyFile(srcFile, dstFile, f.size, state, signal, tmp);
        state.doneFiles++;
      }
    } catch (err) {
      // Roll back: the destination didn't exist before we started.
      await this.device.removeQuietly(to);
      throw err;
    }

    // Everything arrived intact; now remove the original. First make sure nothing
    // was added to the source while we were copying, so we never delete something
    // that wasn't copied.
    state.currentFile = null;
    if (isFolder) {
      const base = asFolder(from);
      const known = new Set([...plan.files.map((f) => f.rel), ...plan.leftBehind, ...plan.folders]);
      const now = await this.device.walk(from);
      const extra = now.map((e) => e.path.slice(base.length).replace(/\/$/, "")).filter((r) => !known.has(r));
      if (extra.length) {
        throw new Error(
          `"${baseName(from)}" changed while it was being copied, so the original was kept. Both copies are on the player now.`);
      }
    }
    if (plan.leftBehind.length) {
      for (const f of plan.files) await this.device.remove(join(from, f.rel));
    } else {
      await this.device.remove(from);
    }
  }

  private async copyFile(
    srcFile: string, dstFile: string, size: number, state: JobState, signal: AbortSignal, tmp: string,
  ) {
    state.currentFile = baseName(dstFile);
    const local = path.join(tmp, randomUUID());
    const before = state.doneBytes;
    try {
      const { stream } = await this.device.download(srcFile, signal);
      let got = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          got += chunk.length;
          state.doneBytes = before + got;
          cb(null, chunk);
        },
      });
      await pipeline(stream, counter, fs.createWriteStream(local), { signal });
      if (got !== size) {
        throw new DeviceError("verify-failed",
          `Downloading "${baseName(srcFile)}" stopped early (${got} of ${size} bytes).`);
      }
      await this.device.uploadFile(parentOf(dstFile), baseName(dstFile), fs.createReadStream(local), size, {
        signal,
        onProgress: (sent) => {
          state.doneBytes = before + size + sent;
        },
      });
      state.doneBytes = before + size * 2;
    } finally {
      await fsp.rm(local, { force: true }).catch(() => {});
    }
  }
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw new DeviceError("aborted", "Cancelled.");
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
