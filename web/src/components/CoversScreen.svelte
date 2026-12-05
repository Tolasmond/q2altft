<script lang="ts">
  import { onMount } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import {
    ArrowLeft, Check, CircleCheck, ImageOff, LoaderCircle, RefreshCw, Search, TriangleAlert, X, ImagePlus,
  } from "@lucide/svelte";
  import { api, CONFIDENT, type ScanAlbum, type ScanState } from "../lib/api";
  import { app, navigate, toasts, ui } from "../lib/state.svelte";
  import { saveCandidate, sourceName } from "../lib/covers";
  import { plural } from "../lib/format";

  let scan = $state<ScanState | null>(null);
  let error = $state<string | null>(null);
  /** Per album: ticked for saving, and which candidate is chosen. */
  const picks = new SvelteMap<string, { ticked: boolean; index: number }>();
  /** Albums being saved by the batch, and failures. */
  const saving = new SvelteMap<string, "saving" | "failed">();
  const saveErrors = new SvelteMap<string, string>();
  let batch = $state<{ done: number; total: number; cancel: boolean } | null>(null);
  let showEmbedded = $state(false);

  const running = $derived(!!scan && ["indexing", "reading", "searching"].includes(scan.state));
  const needs = $derived(scan?.albums.filter((a) => a.status !== "skipped") ?? []);
  const embedded = $derived(scan?.albums.filter((a) => a.status === "skipped") ?? []);
  const found = $derived(needs.filter((a) => a.status === "found").length);
  const saved = $derived(needs.filter((a) => a.status === "saved").length);
  const ticked = $derived(needs.filter((a) => a.status === "found" && picks.get(a.folder)?.ticked));

  let timer: ReturnType<typeof setTimeout> | null = null;

  async function poll() {
    timer = null;
    try {
      scan = (await api.scan()).scan;
      error = null;
      syncPicks();
    } catch (err) {
      error = (err as Error).message;
    }
    if (running && app.screen === "covers") timer = setTimeout(poll, 1000);
  }

  /** Tick confident matches the first time they show up. */
  function syncPicks() {
    for (const a of scan?.albums ?? []) {
      if (a.status === "found" && !picks.has(a.folder)) {
        picks.set(a.folder, { ticked: a.candidates[0].confidence >= CONFIDENT, index: 0 });
      }
    }
  }

  async function start(rescanCard = false) {
    picks.clear();
    saveErrors.clear();
    try {
      scan = (await api.startScan(rescanCard)).scan;
      error = null;
    } catch (err) {
      error = (err as Error).message;
      return;
    }
    if (timer) clearTimeout(timer);
    void poll();
  }

  onMount(() => {
    void (async () => {
      await poll();
      // Start automatically the first time; keep earlier results otherwise.
      if (scan && (scan.state === "idle" || scan.state === "failed")) void start();
    })();
    return () => {
      if (timer) clearTimeout(timer);
    };
  });

  function chooseOther(a: ScanAlbum) {
    ui.open({
      kind: "cover",
      folder: a.folder,
      initial: { album: a, candidates: a.candidates },
      onsaved: () => void poll(),
    });
  }

  async function saveTicked() {
    const list = ticked.map((a) => ({ a, c: a.candidates[picks.get(a.folder)?.index ?? 0] }));
    batch = { done: 0, total: list.length, cancel: false };
    let ok = 0;
    let failed = 0;
    for (const { a, c } of list) {
      if (batch.cancel) break;
      saving.set(a.folder, "saving");
      saveErrors.delete(a.folder);
      try {
        await saveCandidate(a.folder, c, false);
        saving.delete(a.folder);
        a.status = "saved";
        ok++;
      } catch (err) {
        saving.set(a.folder, "failed");
        saveErrors.set(a.folder, (err as Error).message);
        failed++;
      }
      batch.done++;
    }
    batch = null;
    app.coverVersion++;
    await poll();
    if (ok) toasts.show("success", `Saved ${plural(ok, "cover")}`, "They're on the player as Folder.jpg.");
    if (failed > 0) toasts.show("error", `${plural(failed, "cover")} couldn't be saved`, "See the albums marked in red.");
  }

  function toggle(a: ScanAlbum) {
    const p = picks.get(a.folder) ?? { ticked: false, index: 0 };
    picks.set(a.folder, { ...p, ticked: !p.ticked });
  }

  function setAll(on: boolean) {
    for (const a of needs) if (a.status === "found") picks.set(a.folder, { index: picks.get(a.folder)?.index ?? 0, ticked: on });
  }

  const pct = $derived(scan && scan.total ? Math.round((scan.done / scan.total) * 100) : 0);
</script>

<div class="head">
  <button class="btn sm" onclick={() => navigate(app.path)}><ArrowLeft size={15} /> Files</button>
  <h1>Missing covers</h1>
  <div class="spacer"></div>
  {#if running}
    <button class="btn sm" onclick={() => api.cancelScan().then(poll)}><X size={15} /> Stop</button>
  {:else if scan && scan.state !== "idle"}
    <button class="btn sm" onclick={() => start(true)} title="Read the whole card again and look everything up">
      <RefreshCw size={15} /> Scan again
    </button>
  {/if}
</div>

{#if error}
  <div class="notice bad"><TriangleAlert size={16} /> {error}</div>
{/if}

{#if !scan || scan.state === "idle" || scan.state === "indexing"}
  <div class="progress">
    <LoaderCircle size={16} class="spin" /> Reading the card's folders…
  </div>
{:else if scan.state === "reading" || scan.state === "searching"}
  <div class="progress">
    <LoaderCircle size={16} class="spin" />
    {scan.state === "reading" ? "Checking albums for covers" : "Looking up covers on MusicBrainz and iTunes"}
    <span class="num muted">{scan.done} of {scan.total}</span>
    <div class="bar"><div style:width="{pct}%"></div></div>
  </div>
{/if}

{#if scan?.state === "failed"}
  <div class="notice bad"><TriangleAlert size={16} /> The scan failed: {scan.error}</div>
{/if}
{#if scan && !scan.online}
  <div class="notice">Online lookup is off in Settings, so no covers were looked up. Use “Choose…” to pick an image from your computer.</div>
{/if}
{#each scan?.warnings ?? [] as w (w)}
  <div class="notice warn"><TriangleAlert size={16} /> {w}</div>
{/each}

{#if scan && (scan.state === "done" || scan.state === "cancelled" || scan.albums.length)}
  <p class="summary">
    {#if !needs.length && !embedded.length && !running}
      <CircleCheck size={16} class="ok" /> Every album on the card has a cover.
    {:else}
      <strong>{plural(needs.length, "album")}</strong> of {scan.albumCount} {needs.length === 1 ? "has" : "have"} no cover.
      {#if found}{plural(found, "match", "matches")} ready to save{saved ? `, ${saved} saved` : ""}.{:else if saved}{saved} saved.{/if}
      {#if found}Matches that look certain are ticked; check the rest before saving.{/if}
    {/if}
  </p>

  {#if needs.length}
    <div class="grid">
      {#each needs as a (a.folder)}
        {@const pick = picks.get(a.folder)}
        {@const c = a.candidates[pick?.index ?? 0]}
        {@const state = saving.get(a.folder)}
        <div class="card" class:ticked={a.status === "found" && pick?.ticked} class:failed={state === "failed"}>
          <div class="art">
            {#if a.status === "saved"}
              <img src={api.coverUrl(a.folder, app.coverVersion)} alt="" />
              <span class="badge good"><Check size={12} strokeWidth={3} /> Saved</span>
            {:else if a.status === "found" && c}
              <img src={api.coverImageUrl(c.thumbUrl)} alt="" loading="lazy" />
              {#if c.confidence < CONFIDENT}<span class="badge warn">Check this match</span>{/if}
              <button class="tick" onclick={() => toggle(a)} aria-pressed={pick?.ticked} aria-label="Save this cover">
                {#if pick?.ticked}<Check size={14} strokeWidth={3} />{/if}
              </button>
              {#if state === "saving"}<span class="overlay"><LoaderCircle size={22} class="spin" /></span>{/if}
            {:else if a.status === "searching"}
              <span class="empty"><LoaderCircle size={22} class="spin" /></span>
            {:else if a.status === "waiting"}
              <span class="empty muted small">{running ? "Waiting…" : "Not looked up"}</span>
            {:else}
              <span class="empty"><ImageOff size={24} /><span class="small">{a.status === "error" ? "Lookup failed" : "No match found"}</span></span>
            {/if}
          </div>
          <div class="meta">
            <div class="title" title={a.folder}>{a.name}</div>
            <div class="sub muted">{a.artist || "Unknown artist"}</div>
            {#if a.status === "found" && c}
              <div class="match muted" title="{c.artist} – {c.album}">{sourceName(c.source)}: {c.album}{c.detail.match(/\d{4}/) ? ` (${c.detail.match(/\d{4}/)![0]})` : ""}</div>
            {:else if a.status === "error" && a.error}
              <div class="match bad" title={a.error}>{a.error}</div>
            {/if}
            {#if saveErrors.get(a.folder)}<div class="match bad" title={saveErrors.get(a.folder)}>{saveErrors.get(a.folder)}</div>{/if}
          </div>
          {#if a.status !== "saved"}
            <button class="btn sm choose" onclick={() => chooseOther(a)} disabled={!!batch}>
              {#if a.status === "found"}Other choices…{:else}<Search size={14} /> Choose…{/if}
            </button>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if embedded.length}
    <section class="embedded">
      <button class="disclose" onclick={() => (showEmbedded = !showEmbedded)} aria-expanded={showEmbedded}>
        {showEmbedded ? "▾" : "▸"} {plural(embedded.length, "album")} with a cover only inside the music files
      </button>
      {#if showEmbedded}
        <p class="muted small">The Q2 may already show these. Add a Folder.jpg if one doesn't show up on the player.</p>
        <ul>
          {#each embedded as a (a.folder)}
            <li>
              <span class="title">{a.name}</span>
              <span class="muted">{a.artist}</span>
              <button class="btn sm" onclick={() => chooseOther(a)}><ImagePlus size={14} /> Find cover…</button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
{/if}

{#if found > 0 || batch}
  <div class="savebar">
    {#if batch}
      <LoaderCircle size={16} class="spin" /> Saving {batch.done + 1 > batch.total ? batch.total : batch.done + 1} of {batch.total}…
      <div class="spacer"></div>
      <button class="btn" onclick={() => batch && (batch.cancel = true)}>Stop</button>
    {:else}
      <span><strong>{ticked.length}</strong> of {plural(found, "match", "matches")} ticked</span>
      <button class="link" onclick={() => setAll(true)}>Tick all</button>
      <button class="link" onclick={() => setAll(false)}>Untick all</button>
      <div class="spacer"></div>
      <button class="btn primary" disabled={!ticked.length || running} onclick={saveTicked}>
        Save {ticked.length ? plural(ticked.length, "cover") : "covers"}
      </button>
    {/if}
  </div>
{/if}

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  h1 {
    margin: 0;
    font-size: 20px;
  }

  .spacer {
    flex: 1;
  }

  .progress {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 18px;
    padding: 12px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }

  .bar {
    flex-basis: 100%;
    height: 4px;
    border-radius: 2px;
    background: var(--surface-3);
    overflow: hidden;
  }

  .bar div {
    height: 100%;
    background: var(--accent);
    transition: width 0.3s;
  }

  .notice {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
  }

  .notice.bad {
    background: var(--danger-soft);
    color: var(--danger);
  }

  .notice.warn {
    background: var(--warning-soft);
  }

  .summary {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    margin: 18px 0 16px;
    color: var(--text-2);
  }

  .summary :global(.ok) {
    color: var(--success);
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
    gap: 18px 16px;
  }

  .card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: var(--shadow-sm);
  }

  .card.ticked {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }

  .card.failed {
    border-color: var(--danger);
  }

  .art {
    position: relative;
    aspect-ratio: 1;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    overflow: hidden;
  }

  .art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 100%;
    color: var(--text-3);
    text-align: center;
  }

  .small {
    font-size: 12.5px;
  }

  .tick {
    position: absolute;
    top: 8px;
    left: 8px;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border-radius: 50%;
    border: 2px solid #fff;
    background: rgb(0 0 0 / 35%);
    color: #fff;
    cursor: pointer;
    box-shadow: 0 1px 3px rgb(0 0 0 / 30%);
  }

  .ticked .tick {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }

  .badge {
    position: absolute;
    left: 8px;
    bottom: 8px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 99px;
    font-size: 11.5px;
    font-weight: 650;
    color: #fff;
  }

  .badge.good {
    background: var(--success);
  }

  .badge.warn {
    background: var(--warning);
  }

  .overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: rgb(0 0 0 / 40%);
    color: #fff;
  }

  .meta {
    padding: 8px 2px 0;
    min-width: 0;
  }

  .title {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sub,
  .match {
    font-size: 12.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bad {
    color: var(--danger);
  }

  .choose {
    margin-top: 8px;
    align-self: flex-start;
  }

  .embedded {
    margin-top: 28px;
  }

  .disclose {
    border: 0;
    background: none;
    padding: 4px 0;
    color: var(--text-2);
    font-weight: 600;
    cursor: pointer;
  }

  .embedded ul {
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }

  .embedded li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
  }

  .embedded li:last-child {
    border-bottom: 0;
  }

  .embedded li .title {
    flex: 0 1 auto;
  }

  .embedded li .muted {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .savebar {
    position: sticky;
    bottom: calc(16px + var(--player-h, 0px));
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 24px;
    padding: 12px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: var(--shadow-lg);
  }

  .link {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent-text);
    cursor: pointer;
    font-size: 13px;
  }
</style>
