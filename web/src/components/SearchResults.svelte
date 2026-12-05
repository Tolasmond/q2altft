<script lang="ts">
  import { LoaderCircle, RefreshCw, SearchX, Play, Pause } from "@lucide/svelte";
  import EntryIcon from "./EntryIcon.svelte";
  import { api, displayPath, type SearchResult, type SearchStatus } from "../lib/api";
  import { app, navigate } from "../lib/state.svelte";
  import { canPlay, formatSize, plural } from "../lib/format";
  import { player } from "../lib/player.svelte";

  let results = $state<SearchResult[]>([]);
  let total = $state(0);
  let status = $state<SearchStatus | null>(null);
  let error = $state<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;

  async function run(q: string) {
    const mine = ++seq;
    try {
      const r = await api.search(q, app.showHidden);
      if (mine !== seq) return;
      results = r.results;
      total = r.total;
      status = r.status;
      error = null;
      // Poll while the index is being built so results fill in.
      if (r.status.state === "building") timer = setTimeout(() => run(q), 700);
    } catch (err) {
      if (mine === seq) error = (err as Error).message;
    }
  }

  $effect(() => {
    const q = app.query.trim();
    void app.showHidden;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => run(q), 200);
    return () => {
      if (timer) clearTimeout(timer);
    };
  });

  async function rescan() {
    await api.rescan();
    void run(app.query.trim());
  }

  function open(r: SearchResult) {
    app.query = "";
    if (r.type === "folder") navigate(r.path);
    else {
      app.highlight = r.path;
      navigate(r.parent);
    }
  }

  const files = $derived(results.filter((r) => r.type === "file" && canPlay(r.name)));
</script>

<section class="search">
  <div class="head">
    <h1>Results for “{app.query.trim()}”</h1>
    <div class="meta muted">
      {#if status?.state === "building"}
        <LoaderCircle size={14} class="spin" />
        Scanning your library… {plural(status.folders, "folder")}, {plural(status.files, "file")} so far
      {:else if status?.state === "ready"}
        {plural(total, "match", "matches")}{total > results.length ? ` (showing the best ${results.length})` : ""}
        · Library: {plural(status.files, "file")}, {formatSize(status.totalBytes)}
        <button class="btn ghost sm" onclick={rescan} title="Re-read every folder on the card"><RefreshCw size={13} /> Rescan</button>
      {:else if status?.state === "error"}
        <span class="bad">Scanning failed: {status.error}</span>
        <button class="btn ghost sm" onclick={rescan}><RefreshCw size={13} /> Try again</button>
      {/if}
    </div>
  </div>

  {#if error}
    <div class="empty"><p class="bad">{error}</p></div>
  {:else if results.length}
    <ul class="list">
      {#each results as r (r.path)}
        {@const playing = player.isPlaying(r)}
        <li>
          <button class="hit" onclick={() => open(r)}>
            <EntryIcon entry={r} size={16} />
            <span class="text">
              <span class="name">{r.name}</span>
              <span class="where muted">{displayPath(r.parent) || "SD card"}</span>
            </span>
            <span class="size muted num">{r.type === "file" ? formatSize(r.size) : "Folder"}</span>
          </button>
          {#if r.type === "file" && canPlay(r.name)}
            <button
              class="icon-btn sm"
              onclick={() => player.playOrToggle(r, files)}
              aria-label={playing ? "Pause" : "Play preview"}
            >
              {#if playing}<Pause size={15} />{:else}<Play size={15} />{/if}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if status && status.state !== "building"}
    <div class="empty">
      <SearchX size={36} />
      <p>Nothing matches “{app.query.trim()}”.</p>
    </div>
  {/if}
</section>

<style>
  .head {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 16px;
  }

  h1 {
    margin: 0;
    font-size: 18px;
    font-weight: 650;
    overflow-wrap: anywhere;
  }

  .meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 13px;
    min-height: 28px;
  }

  .bad {
    color: var(--danger);
  }

  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    box-shadow: var(--shadow-sm);
  }

  li {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-right: 10px;
    border-top: 1px solid var(--border);
  }

  li:first-child {
    border-top: 0;
  }

  li:hover {
    background: var(--row-hover);
  }

  .hit {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 14px;
    border: 0;
    background: none;
    text-align: left;
    cursor: pointer;
  }

  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .name,
  .where {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name {
    font-weight: 600;
  }

  .where {
    font-size: 12.5px;
  }

  .size {
    font-size: 13px;
  }

  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 64px 16px;
    color: var(--text-3);
  }
</style>
