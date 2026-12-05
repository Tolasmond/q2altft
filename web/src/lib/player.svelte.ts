import type { Entry } from "./api";
import { canPlay } from "./format";

class Player {
  queue = $state<Entry[]>([]);
  index = $state(-1);
  current = $derived<Entry | null>(this.queue[this.index] ?? null);
  paused = $state(true);
  el: HTMLAudioElement | null = null;

  /** Pause or resume the current track. */
  toggle() {
    if (!this.el) return;
    if (this.el.paused) void this.el.play();
    else this.el.pause();
  }

  /** Play/pause button behaviour for a list row: toggle if it's the current track, else start it. */
  playOrToggle(entry: Entry, list: Entry[]) {
    if (this.current?.path === entry.path) this.toggle();
    else this.play(entry, list);
  }

  isPlaying(entry: Entry) {
    return this.current?.path === entry.path && !this.paused;
  }

  /** Plays `entry`, with the other playable files in `list` as the queue. */
  play(entry: Entry, list: Entry[]) {
    const queue = list.filter((e) => e.type === "file" && canPlay(e.name));
    const i = queue.findIndex((e) => e.path === entry.path);
    this.queue = i >= 0 ? queue : [entry];
    this.index = Math.max(0, i);
  }

  next() {
    if (this.index < this.queue.length - 1) this.index++;
  }

  prev() {
    if (this.index > 0) this.index--;
  }

  get hasNext() {
    return this.index < this.queue.length - 1;
  }

  get hasPrev() {
    return this.index > 0;
  }

  stop() {
    this.queue = [];
    this.index = -1;
  }
}

export const player = new Player();
