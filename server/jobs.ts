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

/** What the source looked like when the copy started, by relative path ("" for a single file). */
type Snapshot = Map<string, { type: Entry["type"]; size: number | null; mtime: number }>;

interface Plan {
  src: Entry;
  from: string; // normalized, no trailing slash
  to: string;
  folders: string[]; // source subfolders (relative), parents first
  files: { rel: string; size: number }[]; // supported files to copy (relative)
  leftBehind: string[]; // relative paths of unsupported files
  caseOnly: boolean;
  /** For a letter-case-only rename: the temporary name the files go through. */
  mid: string | null;
  snapshot: Snapshot;
}

interface Claim {
  paths: string[];
  /** A move: nothing else may touch its paths. Other writes only exclude moves. */
  exclusive: boolean;
}

const overlaps = (a: string, b: string) => isWithin(a, b) || isWithin(b, a);

/**
 * Paths in use by moves and other writes. A move claims its source, destination
 * and temporary name for its whole life (including planning and rollback), so
 * an upload, delete or another move can't change files under it.
 */
export class PathClaims {
  private claims = new Set<Claim>();

  get active(): boolean {
    return this.claims.size > 0;
  }

  private check(paths: string[], exclusive: boolean, self?: Claim) {
    for (const c of this.claims) {
      if (c === self || !(exclusive || c.exclusive)) continue;
      if (paths.some((p) => c.paths.some((q) => overlaps(p, q)))) {
        throw new DeviceError("conflict", c.exclusive
          ? "A move involving this location is still running. Wait for it to finish."
          : "Files in this location are being changed right now. Wait for that to finish.");
      }
    }
  }

  claim(paths: string[], exclusive: boolean): Claim {
    this.check(paths, exclusive);
    const c = { paths: [...paths], exclusive };
    this.claims.add(c);
    return c;
  }

  extend(c: Claim, paths: string[]): void {
    this.check(paths, c.exclusive, c);
    c.paths.push(...paths);
  }

  release(c: Claim): void {
    this.claims.delete(c);
  }

  /** Whether a move involves this path. */
  moving(p: string): boolean {
    return [...this.claims].some((c) => c.exclusive && c.paths.some((q) => overlaps(p, q)));
  }
}

/** Called after a job: folders to re-read shallowly, and folders to re-read entirely. */
export type ChangeListener = (folders: string[], deep: string[]) => void;

export class JobManager {
  private device: Q2Device;
  private jobs = new Map<string, { state: JobState; abort: AbortController }>();
  private onChange: ChangeListener;
  private claims = new PathClaims();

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

  /** Whether a move involves this path (as its source, destination or temporary name, or inside one). */
  isBusy(p: string): boolean {
    return this.claims.moving(p);
  }

  /** Whether any move or write is in progress (the player address mustn't change then). */
  get busy(): boolean {
    return this.claims.active;
  }

  /**
   * Runs a write (upload, delete, new folder, cover) that touches `paths`.
   * Refused if a move involves any of them; moves can't start on them meanwhile.
   */
  async writing<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
    const claim = this.claims.claim(paths.map((p) => normalize(p)), false);
    try {
      return await fn();
    } finally {
      this.claims.release(claim);
    }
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
    const { from, to } = this.names(fromInput, toInput);
    // Claimed before planning reads anything, so nothing changes under the plan.
    let claim: Claim;
    try {
      claim = this.claims.claim([from, to], true);
    } catch (err) {
      if (this.isBusy(from) || this.isBusy(to)) {
        throw new DeviceError("conflict", "Another move involving this location is still running. Wait for it to finish.");
      }
      throw err;
    }
    let plan: Plan;
    try {
      plan = await this.plan(from, to, force);
      if (plan.mid) this.claims.extend(claim, [plan.mid]);
    } catch (err) {
      this.claims.release(claim);
      throw err;
    }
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
    void this.run(plan, state, abort.signal, () => this.claims.release(claim))
      .catch((err) => {
        // run() publishes its own outcome; this is only a safety net.
        if (state.status === "running") {
          state.status = "failed";
          state.error = messageOf(err);
          state.finishedAt = Date.now();
        }
      })
      .finally(() => this.claims.release(claim));
    return state;
  }

  private prune() {
    const cutoff = Date.now() - 30 * 60_000;
    for (const [id, j] of this.jobs) {
      if (j.state.finishedAt && j.state.finishedAt < cutoff) this.jobs.delete(id);
    }
  }

  /** Checks and normalizes the two names (no device access). */
  private names(fromInput: string, toInput: string): { from: string; to: string } {
    const from = normalize(fromInput);
    const toRaw = normalize(toInput);
    if (from === ROOT) throw new PathError("The card root can't be moved.");
    if (toRaw === ROOT) throw new PathError("Choose a name for the destination.");
    const to = join(parentOf(toRaw), validateName(baseName(toRaw)));
    if (from === to) throw new PathError("The new location is the same as the old one.");
    return { from, to };
  }

  private async plan(from: string, to: string, force: boolean): Promise<Plan> {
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
        mid: caseOnly ? midName(src, to) : null, snapshot: snapshotOf([src], src.path),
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
    return {
      src, from, to, folders, files, leftBehind, caseOnly, mid: caseOnly ? midName(src, to) : null,
      snapshot: snapshotOf(tree, base),
    };
  }

  private async run(plan: Plan, state: JobState, signal: AbortSignal, releaseClaim: () => void) {
    const changed = new Set<string>([parentOf(plan.from), parentOf(plan.to)]);
    let final: JobState["status"] = "failed";
    let error: string | null = null;
    let tmp: string | null = null;
    let parked: string | null = null; // the temporary name, once the files are only there
    try {
      try {
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "q2altft-"));
      } catch (err) {
        throw new Error(`Couldn't create a temporary folder on this computer (${messageOf(err)}).`);
      }
      if (plan.mid) {
        // The card's filesystem is case-insensitive, so "abc" -> "ABC" has to go via
        // an intermediate name, otherwise the copy would land on top of the original.
        const mid = plan.mid;
        await this.copyAndDelete(plan, plan.from, mid, state, signal, tmp, plan.snapshot);
        parked = mid;
        await this.copyAndDelete(plan, mid, plan.to, state, signal, tmp);
        parked = null;
      } else {
        await this.copyAndDelete(plan, plan.from, plan.to, state, signal, tmp, plan.snapshot);
      }
      final = "done";
    } catch (err) {
      final = signal.aborted ? "cancelled" : "failed";
      error = signal.aborted ? null : messageOf(err);
      if (parked) {
        const there = await this.device.stat(parked).catch(() => null);
        error = there
          ? `${error ?? "Cancelled."} Your files are safe under the temporary name "${there.name}".`
          : `${error ?? "Cancelled."} Check the folder for "${baseName(parked)}".`;
      }
    } finally {
      if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
      // The source folder may still exist (unsupported files left behind), so re-read it fully.
      this.onChange([...changed], plan.src.type === "folder" ? [plan.from] : []);
      // Publish the outcome last, so anyone polling sees a fully finished job
      // (and can start the next move on these paths straight away).
      releaseClaim();
      state.currentFile = null;
      state.error = error;
      state.finishedAt = Date.now();
      state.status = final;
    }
  }

  /** What's at `from` now, as a snapshot. */
  private async snapshot(from: string, isFolder: boolean): Promise<Snapshot> {
    if (isFolder) return snapshotOf(await this.device.walk(from), asFolder(from));
    const e = await this.device.stat(from);
    if (!e) throw new DeviceError("not-found", `"${baseName(from)}" doesn't exist on the player any more.`);
    return snapshotOf([e], e.path);
  }

  /**
   * Copies plan's tree from `from` to `to`, verifies it, then deletes the source.
   * On failure or cancel, removes only what this copy created.
   */
  private async copyAndDelete(
    plan: Plan, from: string, to: string, state: JobState, signal: AbortSignal, tmp: string, snapshot?: Snapshot,
  ) {
    const isFolder = plan.src.type === "folder";
    const taken = await this.device.stat(to);
    if (taken) throw new DeviceError("conflict", `"${taken.name}" already exists in the destination folder.`);
    const before = snapshot ?? (await this.snapshot(from, isFolder));

    const createdFolders: string[] = [];
    const createdFiles: string[] = [];
    const rollback = async () => {
      for (const f of [...createdFiles].reverse()) await this.device.removeQuietly(f);
      // Folders only if nothing else was put in them meanwhile.
      for (const d of [...createdFolders].reverse()) await this.removeIfEmpty(d);
    };

    try {
      if (isFolder) {
        for (const rel of ["", ...plan.folders]) {
          throwIfAborted(signal);
          const dir = rel ? join(to, rel) : to;
          await this.device.mkdirp(dir);
          createdFolders.push(dir);
        }
      }
      for (const f of plan.files) {
        throwIfAborted(signal);
        const srcFile = isFolder ? join(from, f.rel) : from;
        const dstFile = isFolder ? join(to, f.rel) : to;
        await this.copyFile(srcFile, dstFile, f.size, state, signal, tmp);
        createdFiles.push(dstFile);
        state.doneFiles++;
      }
      throwIfAborted(signal);
    } catch (err) {
      await rollback();
      throw err;
    }

    // Everything arrived intact; now remove the original. First make sure nothing
    // in the source was added or changed while we were copying, so we never
    // delete something that wasn't copied.
    state.currentFile = null;
    const now = await this.snapshot(from, isFolder);
    const differs = [...now].some(([rel, e]) => {
      const was = before.get(rel);
      if (!was || was.type !== e.type) return true;
      return e.type === "file" && (was.size !== e.size || was.mtime !== e.mtime);
    });
    if (differs) {
      throw new Error(
        `"${baseName(from)}" changed while it was being copied, so the original was kept. Both copies are on the player now.`);
    }
    // Last chance to cancel: once deleting starts, the move is committed.
    if (signal.aborted) {
      await rollback();
      throwIfAborted(signal);
    }
    if (plan.leftBehind.length) {
      for (const f of plan.files) await this.device.remove(join(from, f.rel));
    } else {
      await this.device.remove(from);
    }
  }

  private async removeIfEmpty(dir: string) {
    try {
      if (!(await this.device.list(dir)).length) await this.device.removeQuietly(dir);
    } catch {
      /* best effort */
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
      const body = fs.createReadStream(local);
      try {
        await this.device.uploadFile(parentOf(dstFile), baseName(dstFile), body, size, {
          signal,
          onProgress: (sent) => {
            state.doneBytes = before + size + sent;
          },
        });
      } finally {
        // An upload that failed early may not have read the file at all; close it
        // so it can be deleted (Windows won't delete an open file).
        if (!body.closed) {
          const closed = new Promise((resolve) => body.once("close", resolve));
          body.destroy();
          await closed;
        }
      }
      state.doneBytes = before + size * 2;
    } finally {
      await fsp.rm(local, { force: true }).catch(() => {});
    }
  }
}

/** A temporary name next to `to`, keeping a file's extension. */
function midName(src: Entry, to: string): string {
  const ext = src.type === "file" ? "." + extOf(src.name).toLowerCase() : "";
  const stem = src.type === "file" ? baseName(to).slice(0, -ext.length) : baseName(to);
  return join(parentOf(to), `${stem}.q2altft-${Date.now().toString(36)}${ext}`);
}

function snapshotOf(entries: Entry[], base: string): Snapshot {
  const m: Snapshot = new Map();
  for (const e of entries) {
    m.set(e.path.slice(base.length).replace(/\/$/, ""), { type: e.type, size: e.size, mtime: e.mtime });
  }
  return m;
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw new DeviceError("aborted", "Cancelled.");
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
