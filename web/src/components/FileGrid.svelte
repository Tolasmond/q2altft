<script lang="ts">
  import { Play, Pause, Check } from "@lucide/svelte";
  import EntryIcon from "./EntryIcon.svelte";
  import { api, type Entry } from "../lib/api";
  import { app } from "../lib/state.svelte";
  import { canPlay, formatSize, kindOf } from "../lib/format";
  import { player } from "../lib/player.svelte";

  let { onopen }: { onopen: (e: Entry) => void } = $props();

  let failed = $state<Record<string, boolean>>({});

  function art(entry: Entry): string | null {
    if (entry.type === "folder") return api.coverUrl(entry.path, app.coverVersion);
    if (kindOf(entry.name) === "image") return api.fileUrl(entry.path);
    return null;
  }

  function click(e: MouseEvent, entry: Entry) {
    if (e.shiftKey || e.ctrlKey || e.metaKey || app.selection.size > 0) return app.select(entry, e, !e.shiftKey);
    if (entry.type === "folder") return onopen(entry);
    app.select(entry, e);
  }
</script>

<div class="grid">
  {#each app.visible as entry (entry.path)}
    {@const selected = app.selection.has(entry.path)}
    {@const src = art(entry)}
    {@const playing = player.isPlaying(entry)}
    <div class="tile" class:selected class:flash={app.highlight === entry.path}>
      <button
        class="cover"
        onclick={(e) => click(e, entry)}
        ondblclick={() => entry.type === "file" && onopen(entry)}
        aria-label={entry.type === "folder" ? `Open ${entry.name}` : entry.name}
      >
        {#if src && !failed[src]}
          <img {src} alt="" loading="lazy" decoding="async" onerror={() => (failed[src] = true)} />
        {:else}
          <span class="placeholder"><EntryIcon {entry} size={34} /></span>
        {/if}
      </button>
      <button
        class="check"
        class:visible={selected || app.selection.size > 0}
        onclick={(e) => app.select(entry, e, !e.shiftKey)}
        aria-label="Select {entry.name}"
        aria-pressed={selected}
      >
        {#if selected}<Check size={14} strokeWidth={3} />{/if}
      </button>
      {#if entry.type === "file" && canPlay(entry.name)}
        <button
          class="play"
          class:visible={playing}
          onclick={() => player.playOrToggle(entry, app.playable)}
          aria-label={playing ? "Pause" : "Play preview"}
        >
          {#if playing}<Pause size={16} />{:else}<Play size={16} />{/if}
        </button>
      {/if}
      <div class="meta">
        <div class="title" title={entry.name}>{entry.name}</div>
        <div class="sub muted">{entry.type === "folder" ? "Folder" : formatSize(entry.size)}</div>
      </div>
    </div>
  {/each}
</div>

<style>
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
    gap: 20px 16px;
  }

  .tile {
    position: relative;
    min-width: 0;
  }

  .cover {
    display: block;
    width: 100%;
    aspect-ratio: 1;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
    overflow: hidden;
    cursor: pointer;
    box-shadow: var(--shadow-sm);
    transition: transform 0.12s, box-shadow 0.12s, border-color 0.12s;
  }

  .cover:hover {
    transform: translateY(-2px);
    box-shadow: var(--shadow-md);
  }

  .selected .cover {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }

  .flash .cover {
    animation: flash 2.4s ease-out;
  }

  @keyframes flash {
    0%,
    40% {
      box-shadow: 0 0 0 4px var(--accent);
    }
  }

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .placeholder {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
  }

  .placeholder :global(.icon) {
    width: 64px !important;
    height: 64px !important;
    border-radius: 16px !important;
  }

  .check {
    position: absolute;
    top: 8px;
    left: 8px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border-radius: 50%;
    border: 2px solid #fff;
    background: rgb(0 0 0 / 30%);
    color: #fff;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.1s;
    box-shadow: 0 1px 3px rgb(0 0 0 / 30%);
  }

  .selected .check {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }

  .play {
    position: absolute;
    right: 8px;
    top: calc(100% - 96px);
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: 0;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
    opacity: 0;
    box-shadow: var(--shadow-md);
    transition: opacity 0.1s;
  }

  .tile:hover .check,
  .tile:hover .play,
  .check.visible,
  .play.visible,
  .check:focus-visible,
  .play:focus-visible {
    opacity: 1;
  }

  .meta {
    padding: 8px 2px 0;
  }

  .title {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sub {
    font-size: 12.5px;
  }

  @media (max-width: 600px) {
    .grid {
      grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
      gap: 16px 12px;
    }
  }
</style>
