<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import { Search, LoaderCircle, ImageUp, ImageOff, Check, Upload } from "@lucide/svelte";
  import Dialog from "./Dialog.svelte";
  import { api, CONFIDENT, type AlbumInfo, type CoverCandidate } from "../lib/api";
  import { app, toasts, ui } from "../lib/state.svelte";
  import { makeCoverJpeg, saveCandidate, sourceName } from "../lib/covers";

  let {
    folder,
    initial,
    onsaved,
  }: { folder: string; initial?: { album: AlbumInfo; candidates: CoverCandidate[] }; onsaved?: () => void } = $props();

  // The dialog is re-created for each album, so copying the starting values is intended.
  const start = untrack(() => initial);
  let album = $state<AlbumInfo | null>(start?.album ?? null);
  let artist = $state(start?.album.artist ?? "");
  let title = $state(start?.album.album ?? "");
  let candidates = $state<CoverCandidate[]>(start?.candidates ?? []);
  let warnings = $state<string[]>([]);
  let searched = $state(!!start && start.candidates.length > 0);
  let searching = $state(false);
  let loadError = $state<string | null>(null);
  let searchError = $state<string | null>(null);
  let saveError = $state<string | null>(null);
  let saving = $state(false);

  /** The chosen cover: a found one, or the user's own image. */
  let choice = $state<{ kind: "candidate"; c: CoverCandidate } | { kind: "file"; file: File; url: string } | null>(null);
  let own = $state<{ file: File; url: string } | null>(null);
  let dragging = $state(false);
  let fileInput: HTMLInputElement;
  let currentFailed = $state(false);

  const online = $derived(app.onlineArtwork);
  const folderName = $derived(album?.name ?? folder.replace(/\/$/, "").split("/").pop() ?? "");

  // Load what we know about the album, then search straight away.
  onMount(() => {
    if (start) {
      if (online && !start.candidates.length) void search();
      else if (candidates.length && candidates[0].confidence >= CONFIDENT) choice = { kind: "candidate", c: candidates[0] };
      return;
    }
    api.album(folder).then(
      (r) => {
        album = r.album;
        artist = r.album.artist;
        title = r.album.album;
        if (online && title) void search();
      },
      (err) => (loadError = (err as Error).message),
    );
  });

  onDestroy(() => {
    if (own) URL.revokeObjectURL(own.url);
  });

  async function search(e?: SubmitEvent) {
    e?.preventDefault();
    if (!title.trim()) {
      searchError = "Enter the album's name.";
      return;
    }
    searching = true;
    searchError = null;
    try {
      const r = await api.findCovers({
        artist: artist.trim(),
        album: title.trim(),
        // Exact IDs from the tags only make sense for the names they came with.
        ...(album && artist.trim() === album.artist && title.trim() === album.album
          ? { mbReleaseGroupId: album.mbReleaseGroupId, mbReleaseId: album.mbReleaseId }
          : {}),
      });
      candidates = r.candidates;
      warnings = r.warnings;
      searched = true;
      if (choice?.kind !== "file") {
        choice = candidates[0] && candidates[0].confidence >= CONFIDENT ? { kind: "candidate", c: candidates[0] } : null;
      }
    } catch (err) {
      searchError = (err as Error).message;
    } finally {
      searching = false;
    }
  }

  function useFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      saveError = "That isn't an image file.";
      return;
    }
    if (own) URL.revokeObjectURL(own.url);
    own = { file, url: URL.createObjectURL(file) };
    choice = { kind: "file", ...own };
    saveError = null;
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    useFile(e.dataTransfer?.files[0]);
  }

  async function save() {
    if (!choice) return;
    saving = true;
    saveError = null;
    const replace = !!album?.cover;
    try {
      if (choice.kind === "candidate") await saveCandidate(folder, choice.c, replace);
      else await api.saveCover(folder, await makeCoverJpeg(choice.file), replace);
      app.coverVersion++;
      app.scheduleRefresh(100);
      toasts.show("success", "Cover saved", `Added Folder.jpg to “${folderName}”.`);
      onsaved?.();
      ui.close();
    } catch (err) {
      saveError = (err as Error).message;
    } finally {
      saving = false;
    }
  }

  const isChosen = (c: CoverCandidate) => choice?.kind === "candidate" && choice.c.id === c.id && choice.c.imageUrl === c.imageUrl;
</script>

<Dialog title="Cover for “{folderName}”" onclose={() => ui.close()} width={760}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="wrap"
    class:dragging
    ondragover={(e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      dragging = true;
    }}
    ondragleave={(e) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) dragging = false;
    }}
    ondrop={onDrop}
  >
    <div class="top">
      <div class="current">
        {#if !currentFailed}
          <img src={api.coverUrl(folder, app.coverVersion)} alt="Current cover" onerror={() => (currentFailed = true)} />
        {:else}
          <span class="none"><ImageOff size={26} /></span>
        {/if}
      </div>
      <div class="about">
        {#if loadError}
          <p class="bad">{loadError}</p>
        {:else if !album}
          <p class="muted"><LoaderCircle size={14} class="spin" /> Reading the album…</p>
        {:else}
          <p>
            {#if album.cover}
              This folder's cover is <strong>{album.cover}</strong>. Saving a new one replaces Folder.jpg.
            {:else}
              This folder has no cover image yet.
            {/if}
            {#if album.embeddedArt}
              The music files have a cover inside them, which the Q2 may show already.
            {/if}
          </p>
        {/if}
        {#if online}
          <form class="search" onsubmit={search}>
            <input class="input" bind:value={artist} placeholder="Artist" aria-label="Artist" spellcheck="false" />
            <input class="input" bind:value={title} placeholder="Album" aria-label="Album" spellcheck="false" />
            <button class="btn" type="submit" disabled={searching}>
              {#if searching}<LoaderCircle size={15} class="spin" />{:else}<Search size={15} />{/if} Search
            </button>
          </form>
        {:else}
          <p class="muted small">Online lookup is turned off in Settings. You can still use an image from your computer.</p>
        {/if}
      </div>
    </div>

    <div class="results" aria-busy={searching}>
      {#if own}
        <button class="cand" class:on={choice?.kind === "file"} onclick={() => (choice = { kind: "file", ...own! })}>
          <span class="thumb"><img src={own.url} alt="" /></span>
          <span class="t">Your image</span>
          <span class="s muted">{own.file.name}</span>
          {#if choice?.kind === "file"}<span class="tick"><Check size={14} strokeWidth={3} /></span>{/if}
        </button>
      {/if}
      {#each candidates as c, i (c.id + c.imageUrl)}
        <button class="cand" class:on={isChosen(c)} onclick={() => (choice = { kind: "candidate", c })} title="{c.artist} – {c.album}">
          <span class="thumb">
            <img src={api.coverImageUrl(c.thumbUrl)} alt="" loading="lazy" />
            {#if i === 0 && c.confidence >= CONFIDENT}<span class="badge">Best match</span>{/if}
          </span>
          <span class="t">{c.album}</span>
          <span class="s muted">{c.artist}</span>
          <span class="s muted">{sourceName(c.source)}{c.detail ? ` · ${c.detail}` : ""}</span>
          {#if isChosen(c)}<span class="tick"><Check size={14} strokeWidth={3} /></span>{/if}
        </button>
      {/each}
      <button class="cand add" onclick={() => fileInput.click()}>
        <span class="thumb"><ImageUp size={26} /></span>
        <span class="t">Use your own image</span>
        <span class="s muted">or drop one here</span>
      </button>
    </div>

    {#if searching && !candidates.length}
      <p class="state muted"><LoaderCircle size={15} class="spin" /> Looking on MusicBrainz and iTunes…</p>
    {:else if searchError}
      <p class="state bad">{searchError}</p>
    {:else if searched && !candidates.length}
      <p class="state muted">No covers found. Try a shorter album name or fix the artist, or use your own image.</p>
    {/if}
    {#each warnings as w (w)}<p class="state warn">{w}</p>{/each}

    {#if dragging}
      <div class="drop"><Upload size={26} /> Drop an image to use it</div>
    {/if}
  </div>

  <input bind:this={fileInput} type="file" accept="image/*" hidden onchange={() => useFile(fileInput.files?.[0])} />

  {#snippet footer()}
    {#if saveError}<span class="foot-error">{saveError}</span>{/if}
    <span class="foot-hint muted">Saved as a 500 × 500 JPEG named Folder.jpg</span>
    <button class="btn" onclick={() => ui.close()}>Cancel</button>
    <button class="btn primary" disabled={!choice || saving} onclick={save} data-autofocus>
      {#if saving}<LoaderCircle size={15} class="spin" /> Saving…{:else}{album?.cover ? "Replace cover" : "Save cover"}{/if}
    </button>
  {/snippet}
</Dialog>

<style>
  .wrap {
    position: relative;
  }

  .top {
    display: flex;
    gap: 16px;
    align-items: flex-start;
    margin-bottom: 16px;
  }

  .current {
    flex: none;
    width: 96px;
    height: 96px;
    border-radius: var(--radius);
    border: 1px solid var(--border);
    background: var(--surface-2);
    overflow: hidden;
  }

  .current img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .none {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    color: var(--text-3);
  }

  .about {
    flex: 1;
    min-width: 0;
  }

  .about p {
    margin: 0 0 10px;
    color: var(--text-2);
  }

  .small {
    font-size: 12.5px;
  }

  .search {
    display: grid;
    grid-template-columns: 1fr 1.3fr auto;
    gap: 8px;
  }

  .results {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
    gap: 14px 12px;
  }

  .cand {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
    padding: 6px;
    border: 2px solid transparent;
    border-radius: var(--radius);
    background: none;
    text-align: left;
    cursor: pointer;
    color: var(--text);
  }

  .cand:hover {
    background: var(--row-hover);
  }

  .cand.on {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .thumb {
    position: relative;
    display: grid;
    place-items: center;
    aspect-ratio: 1;
    margin-bottom: 6px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    overflow: hidden;
    color: var(--text-3);
  }

  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .add .thumb {
    border: 2px dashed var(--border-strong);
    background: transparent;
  }

  .badge {
    position: absolute;
    left: 6px;
    bottom: 6px;
    padding: 2px 7px;
    border-radius: 99px;
    background: var(--success);
    color: #fff;
    font-size: 11px;
    font-weight: 650;
  }

  .tick {
    position: absolute;
    top: 12px;
    right: 12px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: var(--shadow-sm);
  }

  .t {
    font-weight: 600;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .s {
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .state {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 14px 0 0;
  }

  .bad,
  .foot-error {
    color: var(--danger);
  }

  .warn {
    color: var(--warning);
  }

  .drop {
    position: absolute;
    inset: -6px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    border: 2px dashed var(--accent);
    border-radius: var(--radius);
    background: color-mix(in srgb, var(--surface) 88%, var(--accent));
    color: var(--accent-text);
    font-weight: 650;
    pointer-events: none;
  }

  .foot-error,
  .foot-hint {
    margin-right: auto;
    align-self: center;
    font-size: 12.5px;
  }

  .foot-error + .foot-hint {
    display: none;
  }

  @media (max-width: 640px) {
    .search {
      grid-template-columns: 1fr;
    }
  }
</style>
