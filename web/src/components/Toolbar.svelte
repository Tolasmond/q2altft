<script lang="ts">
  import {
    ChevronRight, House, Upload, FolderUp, FolderPlus, LayoutGrid, List, Eye, EyeOff, RefreshCw, Trash, Pencil,
    FolderInput, Download, X, ImagePlus, ImageUp,
  } from "@lucide/svelte";
  import { api, crumbs } from "../lib/api";
  import { app, navigate, ui, COVERS_HASH } from "../lib/state.svelte";
  import { kindOf, plural } from "../lib/format";

  let { onUploadFiles, onUploadFolder }: { onUploadFiles: () => void; onUploadFolder: () => void } = $props();

  const trail = $derived(crumbs(app.path));
  const sel = $derived(app.selected);
  const selFiles = $derived(sel.filter((e) => e.type === "file"));
  // An album folder: music directly inside it.
  const isAlbum = $derived(app.loadedPath === app.path && app.entries.some((e) => e.type === "file" && kindOf(e.name) === "audio"));
  const hasCover = $derived(app.entries.some((e) => e.type === "file" && kindOf(e.name) === "image" && !e.name.startsWith(".")));

  // The toolbar stays below the header while the folder scrolls underneath it.
  // On a short window it would take too much of the screen, so it scrolls away.
  let height = $state(0);
  const short = window.matchMedia("(max-height: 560px)");
  let pinned = $state(!short.matches);
  $effect(() => {
    const update = () => (pinned = !short.matches);
    short.addEventListener("change", update);
    return () => short.removeEventListener("change", update);
  });
  // The list's column headings pin just below it.
  $effect(() => {
    const root = document.documentElement.style;
    root.setProperty("--toolbar-h", `${pinned ? height : 0}px`);
    return () => root.removeProperty("--toolbar-h");
  });

  function downloadSelected() {
    // Browsers allow several downloads from one click if they're spaced out a little.
    selFiles.forEach((e, i) => {
      setTimeout(() => {
        const a = document.createElement("a");
        a.href = api.fileUrl(e.path, true);
        a.download = e.name;
        document.body.append(a);
        a.click();
        a.remove();
      }, i * 400);
    });
  }
</script>

<div class="pin" class:pinned bind:offsetHeight={height}>
  <div class="bar">
    <nav class="crumbs" aria-label="Location">
      {#each trail as c, i (c.path)}
        {#if i > 0}<ChevronRight size={14} class="sep" />{/if}
        {#if i === trail.length - 1}
          <span class="crumb current" aria-current="page">
            {#if i === 0}<House size={15} />{/if}{c.name}
          </span>
        {:else}
          <button class="crumb" onclick={() => navigate(c.path)}>
            {#if i === 0}<House size={15} />{/if}{c.name}
          </button>
        {/if}
      {/each}
    </nav>
  </div>

  <div class="bar actions">
    {#if sel.length}
      <div class="group selection">
        <button class="icon-btn sm" onclick={() => app.selection.clear()} aria-label="Clear selection" title="Clear selection (Esc)">
          <X size={16} />
        </button>
        <span class="count">{plural(sel.length, "item")} selected</span>
      </div>
      <div class="group">
        {#if sel.length === 1}
          <button class="btn sm" onclick={() => ui.open({ kind: "rename", entry: sel[0] })} title="Rename (F2)">
            <Pencil size={15} /> Rename
          </button>
        {/if}
        {#if sel.length === 1 && sel[0].type === "folder"}
          <button class="btn sm" onclick={() => ui.open({ kind: "cover", folder: sel[0].path })} title="Find or change this album's cover">
            <ImageUp size={15} /> Cover…
          </button>
        {/if}
        <button class="btn sm" onclick={() => ui.open({ kind: "move", entries: sel })}><FolderInput size={15} /> Move to…</button>
        {#if selFiles.length}
          <button class="btn sm" onclick={downloadSelected} title={selFiles.length < sel.length ? "Folders can't be downloaded" : ""}>
            <Download size={15} /> Download{selFiles.length > 1 ? ` ${selFiles.length}` : ""}
          </button>
        {/if}
        <button class="btn sm danger-outline" onclick={() => ui.open({ kind: "delete", entries: sel })} title="Delete (Del)">
          <Trash size={15} /> Delete
        </button>
      </div>
    {:else}
      <div class="group">
        <button class="btn primary" onclick={onUploadFiles}><Upload size={16} /> Upload files</button>
        <button class="btn" onclick={onUploadFolder}><FolderUp size={16} /> Upload folder</button>
        <button class="btn" onclick={() => ui.open({ kind: "newFolder" })}><FolderPlus size={16} /> New folder</button>
        {#if isAlbum}
          <button class="btn" onclick={() => ui.open({ kind: "cover", folder: app.path })}>
            <ImageUp size={16} /> {hasCover ? "Change cover" : "Add cover"}
          </button>
        {/if}
        <button class="btn" onclick={() => (location.hash = COVERS_HASH)} title="Find albums on the card that have no cover">
          <ImagePlus size={16} /> Missing covers
        </button>
      </div>
    {/if}

    <div class="group view">
      <button
        class="icon-btn"
        onclick={() => app.refresh()}
        aria-label="Refresh"
        title="Refresh"
        disabled={app.loading}
      >
        <RefreshCw size={17} class={app.loading ? "spin" : ""} />
      </button>
      <button
        class="icon-btn"
        class:on={app.showHidden}
        onclick={() => app.toggleHidden()}
        aria-pressed={app.showHidden}
        title={app.showHidden ? "Hide hidden files" : "Show hidden files"}
        aria-label="Show hidden files"
      >
        {#if app.showHidden}<Eye size={17} />{:else}<EyeOff size={17} />{/if}
      </button>
      <div class="segmented" role="group" aria-label="View">
        <button class:on={app.view === "list"} onclick={() => app.setView("list")} aria-pressed={app.view === "list"} title="List view">
          <List size={16} />
        </button>
        <button class:on={app.view === "grid"} onclick={() => app.setView("grid")} aria-pressed={app.view === "grid"} title="Album art grid">
          <LayoutGrid size={16} />
        </button>
      </div>
    </div>
  </div>
</div>

<style>
  .pin {
    margin-top: -12px;
    padding: 12px 0;
    background: var(--bg);
  }

  .pin.pinned {
    position: sticky;
    top: var(--header-h, 0px);
    z-index: 10;
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .crumbs {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px;
    min-width: 0;
    font-size: 15px;
  }

  .crumbs :global(.sep) {
    color: var(--text-3);
    flex: none;
  }

  .crumb {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border-radius: var(--radius-sm);
    border: 0;
    background: none;
    color: var(--text-2);
    cursor: pointer;
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  button.crumb:hover {
    background: var(--surface-3);
    color: var(--text);
  }

  .crumb.current {
    color: var(--text);
    font-weight: 650;
    cursor: default;
  }

  .actions {
    justify-content: space-between;
    flex-wrap: wrap;
    margin-top: 14px;
    min-height: 36px;
  }

  .group {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .selection {
    gap: 6px;
  }

  .count {
    font-weight: 600;
    margin-right: 6px;
  }

  .danger-outline {
    color: var(--danger);
  }

  .danger-outline:hover:not(:disabled) {
    background: var(--danger-soft) !important;
    border-color: var(--danger);
  }

  .view {
    gap: 2px;
    margin-left: auto;
  }

  .icon-btn.on {
    color: var(--accent-text);
  }

  .segmented {
    display: flex;
    margin-left: 6px;
    padding: 2px;
    border-radius: var(--radius-sm);
    background: var(--surface-3);
  }

  .segmented button {
    display: grid;
    place-items: center;
    width: 32px;
    height: 28px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-3);
    cursor: pointer;
  }

  .segmented button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow-sm);
  }
</style>
