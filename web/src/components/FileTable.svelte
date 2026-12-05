<script lang="ts">
  import { ArrowUp, ArrowDown, Play, Pause, Download, Pencil, Trash } from "@lucide/svelte";
  import EntryIcon from "./EntryIcon.svelte";
  import { api, type Entry } from "../lib/api";
  import { app, ui, type SortKey } from "../lib/state.svelte";
  import { canPlay, formatDate, formatFullDate, formatSize } from "../lib/format";
  import { player } from "../lib/player.svelte";

  let { onopen }: { onopen: (e: Entry) => void } = $props();

  const list = $derived(app.visible);
  const allSelected = $derived(list.length > 0 && list.every((e) => app.selection.has(e.path)));
  const someSelected = $derived(!allSelected && list.some((e) => app.selection.has(e.path)));

  const columns: { key: SortKey; label: string; cls: string }[] = [
    { key: "name", label: "Name", cls: "c-name" },
    { key: "size", label: "Size", cls: "c-size" },
    { key: "mtime", label: "Added", cls: "c-date" },
  ];

  function rowClick(e: MouseEvent, entry: Entry) {
    if ((e.target as HTMLElement).closest("button, input, a")) return;
    app.select(entry, e);
  }

  function highlightRow(node: HTMLElement, path: string) {
    if (app.highlight === path) {
      node.scrollIntoView({ block: "center" });
      setTimeout(() => (app.highlight = null), 2500);
    }
  }
</script>

<div class="table" role="grid" aria-rowcount={list.length}>
  <div class="row head" role="row">
    <div class="c-check">
      <input
        type="checkbox"
        class="checkbox"
        checked={allSelected}
        indeterminate={someSelected}
        onchange={() => (allSelected ? app.selection.clear() : app.selectAll())}
        aria-label="Select all"
      />
    </div>
    {#each columns as col (col.key)}
      <div class={col.cls} role="columnheader" aria-sort={app.sortKey === col.key ? (app.sortDir === 1 ? "ascending" : "descending") : "none"}>
        <button class="sort" class:active={app.sortKey === col.key} onclick={() => app.setSort(col.key)}>
          {col.label}
          {#if app.sortKey === col.key}
            {#if app.sortDir === 1}<ArrowUp size={13} />{:else}<ArrowDown size={13} />{/if}
          {/if}
        </button>
      </div>
    {/each}
    <div class="c-actions"></div>
  </div>

  {#each list as entry (entry.path)}
    {@const selected = app.selection.has(entry.path)}
    {@const playing = player.isPlaying(entry)}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="row"
      class:selected
      class:flash={app.highlight === entry.path}
      role="row"
      tabindex="-1"
      aria-selected={selected}
      onclick={(e) => rowClick(e, entry)}
      ondblclick={(e) => !(e.target as HTMLElement).closest("button, input") && onopen(entry)}
      use:highlightRow={entry.path}
    >
      <div class="c-check">
        <input
          type="checkbox"
          class="checkbox"
          checked={selected}
          onclick={(e) => app.select(entry, e, true)}
          aria-label="Select {entry.name}"
        />
      </div>
      <div class="c-name">
        <EntryIcon {entry} size={16} />
        {#if entry.type === "folder"}
          <button class="name link" onclick={() => onopen(entry)} title={entry.name}>{entry.name}</button>
        {:else}
          <span class="name" class:playing={player.current?.path === entry.path} title={entry.name}>{entry.name}</span>
        {/if}
      </div>
      <div class="c-size num muted">{entry.type === "folder" ? "" : formatSize(entry.size)}</div>
      <div class="c-date muted" title={formatFullDate(entry.mtime)}>{formatDate(entry.mtime)}</div>
      <div class="c-actions">
        {#if entry.type === "file" && canPlay(entry.name)}
          <button
            class="icon-btn sm"
            class:pinned={player.current?.path === entry.path}
            onclick={() => player.playOrToggle(entry, app.playable)}
            aria-label={playing ? "Pause" : "Play preview"}
            title={playing ? "Pause" : "Play preview"}
          >
            {#if playing}<Pause size={15} />{:else}<Play size={15} />{/if}
          </button>
        {/if}
        {#if entry.type === "file"}
          <a class="icon-btn sm" href={api.fileUrl(entry.path, true)} download={entry.name} aria-label="Download" title="Download">
            <Download size={15} />
          </a>
        {/if}
        <button class="icon-btn sm" onclick={() => ui.open({ kind: "rename", entry })} aria-label="Rename" title="Rename">
          <Pencil size={15} />
        </button>
        <button class="icon-btn sm danger" onclick={() => ui.open({ kind: "delete", entries: [entry] })} aria-label="Delete" title="Delete">
          <Trash size={15} />
        </button>
      </div>
    </div>
  {/each}
</div>

<style>
  .table {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow-sm);
    /* clip, not hidden, so the column headings can stick to the page */
    overflow: clip;
  }

  .row {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) 96px 130px 148px;
    align-items: center;
    min-height: 46px;
    border-top: 1px solid var(--border);
    transition: background 0.08s;
    user-select: none;
  }

  .row.head {
    border-top: 0;
    min-height: 38px;
    background: var(--surface-2);
    font-size: 12.5px;
    color: var(--text-3);
    font-weight: 600;
    position: sticky;
    top: calc(var(--header-h, 0px) + var(--toolbar-h, 0px));
    z-index: 1;
  }

  .row:not(.head):hover {
    background: var(--row-hover);
  }

  .row.selected,
  .row.selected:hover {
    background: var(--row-selected);
  }

  .row.flash {
    animation: flash 2.4s ease-out;
  }

  @keyframes flash {
    0%,
    40% {
      background: var(--accent-soft);
      box-shadow: inset 3px 0 0 var(--accent);
    }
  }

  .c-check {
    display: grid;
    place-items: center;
  }

  .c-name {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    padding-right: 12px;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
    color: var(--text);
  }

  .name.playing {
    color: var(--accent-text);
    font-weight: 650;
  }

  .link {
    border: 0;
    background: none;
    padding: 0;
    text-align: left;
    cursor: pointer;
    font-weight: 600;
  }

  .link:hover {
    color: var(--accent-text);
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .c-size {
    text-align: right;
    padding-right: 20px;
  }

  .head .c-size .sort {
    margin-left: auto;
  }

  .c-actions {
    display: flex;
    justify-content: flex-end;
    gap: 2px;
    padding-right: 10px;
  }

  .c-actions > :not(.pinned) {
    opacity: 0;
    transition: opacity 0.1s;
  }

  .row:hover .c-actions > *,
  .row.selected .c-actions > *,
  .c-actions > :focus-visible {
    opacity: 1;
  }

  .pinned {
    color: var(--accent-text);
  }

  @media (hover: none) {
    .c-actions > * {
      opacity: 1;
    }
  }

  .sort {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 6px;
    margin-left: -6px;
    border: 0;
    border-radius: 4px;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .sort:hover {
    color: var(--text);
    background: var(--surface-3);
  }

  .sort.active {
    color: var(--text);
  }

  @media (max-width: 760px) {
    .row {
      grid-template-columns: 40px minmax(0, 1fr) 84px 104px;
    }

    .c-date {
      display: none;
    }
  }
</style>
