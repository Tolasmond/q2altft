<script lang="ts">
  import { onMount } from "svelte";
  import { FolderOpen, WifiOff, Upload, CircleExclamationPoint, RefreshCw, Settings } from "@lucide/svelte";
  import Header from "./components/Header.svelte";
  import Toolbar from "./components/Toolbar.svelte";
  import FileTable from "./components/FileTable.svelte";
  import FileGrid from "./components/FileGrid.svelte";
  import SearchResults from "./components/SearchResults.svelte";
  import SetupScreen from "./components/SetupScreen.svelte";
  import ActivityPanel from "./components/ActivityPanel.svelte";
  import PlayerBar from "./components/PlayerBar.svelte";
  import Toasts from "./components/Toasts.svelte";
  import Dialogs from "./components/Dialogs.svelte";
  import CoversScreen from "./components/CoversScreen.svelte";
  import { api, displayPath, parentOf, ROOT, type Entry } from "./lib/api";
  import { app, navigate, pathFromHash, screenFromHash, toasts, ui } from "./lib/state.svelte";
  import { activity, filesFromDrop, filesFromInput } from "./lib/activity.svelte";
  import { player } from "./lib/player.svelte";
  import { canPlay, formatSize, kindOf, plural } from "./lib/format";

  let fileInput: HTMLInputElement;
  let folderInput: HTMLInputElement;
  let searchInput = $state<HTMLInputElement>();
  let dragDepth = $state(0);
  let booted = $state(false);

  const status = $derived(app.status);
  const ready = $derived(!!status?.configured);
  const searching = $derived(app.query.trim().length > 0);
  const folderName = $derived(displayPath(app.path).split("/").pop() || "SD card");

  const summary = $derived.by(() => {
    const v = app.visible;
    const folders = v.filter((e) => e.type === "folder").length;
    const files = v.length - folders;
    const bytes = v.reduce((n, e) => n + (e.size ?? 0), 0);
    const parts = [];
    if (folders) parts.push(plural(folders, "folder"));
    if (files) parts.push(`${plural(files, "file")} (${formatSize(bytes)})`);
    const hidden = app.entries.length - v.length;
    if (hidden > 0) parts.push(`${hidden} hidden`);
    return parts.join(" · ");
  });

  // ---------------------------------------------------------- status & navigation

  async function refreshStatus() {
    try {
      const prev = app.status;
      app.status = await api.status();
      // Reconnected: reload the view.
      if (prev && !prev.connected && app.status.connected) void app.refresh();
    } catch (err) {
      app.status = { connected: false, configured: app.status?.configured ?? true, deviceUrl: app.status?.deviceUrl ?? "", error: (err as Error).message };
    }
  }

  /** Shows the screen the address asks for: a folder, or the missing covers screen. */
  function route() {
    app.screen = screenFromHash();
    if (app.screen === "files" && app.status?.configured) void app.load(pathFromHash());
  }

  onMount(() => {
    window.addEventListener("hashchange", route);
    api.info().then((i) => (app.onlineArtwork = i.onlineArtwork), () => {});
    void refreshStatus().then(() => {
      booted = true;
      route();
    });
    const timer = setInterval(refreshStatus, 15_000);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (activity.busy) e.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("hashchange", route);
      window.removeEventListener("beforeunload", beforeUnload);
      clearInterval(timer);
    };
  });

  // When a listing fails because the player went away, update the status pill now.
  $effect(() => {
    if (app.error && (app.error.code === "offline" || app.error.code === "timeout")) void refreshStatus();
  });

  // Reserve room for the player bar so panels and toasts sit above it.
  $effect(() => {
    document.body.style.setProperty("--player-h", player.current ? "73px" : "0px");
    document.body.style.paddingBottom = player.current ? "73px" : "";
  });

  function open(entry: Entry) {
    if (entry.type === "folder") return navigate(entry.path);
    if (canPlay(entry.name)) return player.play(entry, app.playable);
    if (kindOf(entry.name) === "image") return window.open(api.fileUrl(entry.path), "_blank");
    app.select(entry, { shiftKey: false, ctrlKey: false, metaKey: false });
  }

  // ---------------------------------------------------------- uploads

  function pickFiles() {
    fileInput.value = "";
    fileInput.click();
  }

  function pickFolder() {
    folderInput.value = "";
    folderInput.click();
  }

  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");

  // Uploads by drag and drop only on the files screen. The cover dialog
  // handles its own drops (an image to use as the cover).
  const dropsHere = () => ready && app.screen === "files" && !app.query.trim();

  function onDragEnter(e: DragEvent) {
    if (!hasFiles(e) || !dropsHere() || ui.dialog) return;
    e.preventDefault();
    dragDepth++;
  }

  function onDragOver(e: DragEvent) {
    if (!hasFiles(e) || !ready) return;
    if (ui.dialog?.kind === "cover") {
      // Inside the dialog it has already accepted the drag; elsewhere, refuse it.
      if (!e.defaultPrevented) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      }
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = ui.dialog || !dropsHere() ? "none" : "copy";
  }

  function onDragLeave(e: DragEvent) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
  }

  function onDrop(e: DragEvent) {
    if (!hasFiles(e)) return;
    e.preventDefault(); // never let the browser open a dropped file
    dragDepth = 0;
    if (ui.dialog?.kind === "cover") return;
    if (!dropsHere() || ui.dialog || !e.dataTransfer) return;
    if (!app.status?.connected) return toasts.show("error", "The Q2 isn't connected", "Check that Wi-Fi transfer is on.");
    const dest = app.path;
    filesFromDrop(e.dataTransfer).then(
      (files) => activity.addFiles(files, dest),
      (err) => toasts.show("error", "Couldn't read the dropped files", (err as Error).message),
    );
  }

  // ---------------------------------------------------------- keyboard

  function onKey(e: KeyboardEvent) {
    if (ui.dialog || !ready) return;
    if (app.screen === "covers" && e.key !== "/") return;
    const t = e.target as HTMLElement;
    const typing = t.closest("input, textarea, select, [contenteditable]") && !(t as HTMLInputElement).type?.match(/checkbox|range/);
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    const sel = app.selected;

    if (e.key === "/") {
      e.preventDefault();
      searchInput?.focus();
    } else if (e.key === "Escape") {
      if (app.selection.size) app.selection.clear();
      else if (app.query) app.query = "";
    } else if (searching) {
      return;
    } else if (e.key === "Backspace" && app.path !== ROOT) {
      e.preventDefault();
      navigate(parentOf(app.path));
    } else if (e.key === "Enter" && sel.length === 1) {
      open(sel[0]);
    } else if ((e.key === "Delete" || (e.key === "Backspace" && mod)) && sel.length) {
      ui.open({ kind: "delete", entries: sel });
    } else if (e.key === "F2" && sel.length === 1) {
      e.preventDefault();
      ui.open({ kind: "rename", entry: sel[0] });
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      app.selectAll();
    } else if (e.key === " " && player.current) {
      e.preventDefault();
      player.toggle();
    }
  }
</script>

<svelte:window ondragenter={onDragEnter} ondragover={onDragOver} ondragleave={onDragLeave} ondrop={onDrop} onkeydown={onKey} />

<Header bind:searchInput />

<main>
  {#if !booted}
    <div class="center muted"></div>
  {:else if !ready}
    <SetupScreen onconnected={route} />
  {:else if searching}
    <SearchResults />
  {:else if app.screen === "covers"}
    <CoversScreen />
  {:else}
    <Toolbar onUploadFiles={pickFiles} onUploadFolder={pickFolder} />

    <div class="content">
      {#if app.error && app.loadedPath !== app.path}
        {@const offline = ["offline", "timeout", "app-offline"].includes(app.error.code)}
        <div class="empty">
          <span class="empty-icon" class:bad={true}>
            {#if offline}<WifiOff size={30} />{:else}<CircleExclamationPoint size={30} />{/if}
          </span>
          <h2>{offline ? "Can't reach your Q2" : app.error.code === "not-found" ? "This folder isn't there" : "Something went wrong"}</h2>
          <p>{app.error.message}</p>
          <div class="row">
            <button class="btn primary" onclick={() => app.load(app.path)}><RefreshCw size={15} /> Try again</button>
            {#if offline}
              <button class="btn" onclick={() => ui.open({ kind: "settings" })}><Settings size={15} /> Change address</button>
            {:else if app.path !== ROOT}
              <button class="btn" onclick={() => navigate(ROOT)}>Go to SD card</button>
            {/if}
          </div>
        </div>
      {:else if app.loadedPath !== app.path}
        <div class="skeleton" aria-busy="true" aria-label="Loading">
          {#each Array(8) as _, i (i)}<div class="bone" style:animation-delay="{i * 60}ms"></div>{/each}
        </div>
      {:else if !app.visible.length}
        <div class="empty dropzone">
          <span class="empty-icon"><FolderOpen size={30} /></span>
          <h2>This folder is empty</h2>
          <p>Drag music here from your computer, or use the buttons above.</p>
          <div class="row">
            <button class="btn primary" onclick={pickFiles}><Upload size={15} /> Upload files</button>
          </div>
        </div>
      {:else if app.view === "grid"}
        <FileGrid onopen={open} />
      {:else}
        <FileTable onopen={open} />
      {/if}
    </div>

    {#if summary && app.loadedPath === app.path}
      <footer class="summary muted num">{summary}</footer>
    {/if}
  {/if}
</main>

<input bind:this={fileInput} type="file" multiple hidden onchange={() => fileInput.files && activity.addFiles(filesFromInput(fileInput.files), app.path)} />
<input bind:this={folderInput} type="file" webkitdirectory hidden onchange={() => folderInput.files && activity.addFiles(filesFromInput(folderInput.files), app.path)} />

{#if dragDepth > 0}
  <div class="drop-overlay" aria-hidden="true">
    <div class="drop-card">
      <Upload size={32} />
      <div class="drop-title">Drop to upload</div>
      <div class="muted">into <strong>{folderName}</strong>. Folders keep their structure.</div>
    </div>
  </div>
{/if}

<ActivityPanel />
<PlayerBar />
<Toasts />
<Dialogs />

<style>
  main {
    max-width: 1240px;
    margin: 0 auto;
    padding: 22px 24px 120px;
  }

  .content {
    margin-top: 16px;
  }

  .summary {
    margin-top: 12px;
    font-size: 12.5px;
    text-align: right;
  }

  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    padding: 64px 24px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }

  .empty.dropzone {
    border: 2px dashed var(--border-strong);
    background: transparent;
  }

  .empty-icon {
    display: grid;
    place-items: center;
    width: 60px;
    height: 60px;
    border-radius: 16px;
    background: var(--accent-soft);
    color: var(--accent-text);
    margin-bottom: 14px;
  }

  .empty-icon.bad {
    background: var(--danger-soft);
    color: var(--danger);
  }

  .empty h2 {
    margin: 0 0 4px;
    font-size: 17px;
  }

  .empty p {
    margin: 0 0 18px;
    color: var(--text-2);
    max-width: 460px;
  }

  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: center;
  }

  .skeleton {
    display: flex;
    flex-direction: column;
    gap: 1px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    background: var(--border);
  }

  .bone {
    height: 46px;
    background: var(--surface);
    position: relative;
    overflow: hidden;
  }

  .bone::after {
    content: "";
    position: absolute;
    left: 56px;
    top: 15px;
    height: 14px;
    width: 38%;
    border-radius: 4px;
    background: var(--surface-3);
    animation: pulse 1.2s ease-in-out infinite;
    animation-delay: inherit;
  }

  @keyframes pulse {
    50% {
      opacity: 0.45;
    }
  }

  .drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--accent) 12%, var(--backdrop));
    backdrop-filter: blur(3px);
    pointer-events: none;
  }

  .drop-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 36px 48px;
    border-radius: var(--radius-lg);
    border: 2px dashed var(--accent);
    background: var(--surface);
    color: var(--accent-text);
    box-shadow: var(--shadow-lg);
  }

  .drop-title {
    font-size: 18px;
    font-weight: 700;
    color: var(--text);
  }

  @media (max-width: 720px) {
    main {
      padding: 16px 16px 120px;
    }
  }
</style>
