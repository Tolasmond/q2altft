<script lang="ts">
  import { ChevronRight, Folder, House, LoaderCircle, CornerLeftUp } from "@lucide/svelte";
  import Dialog from "./Dialog.svelte";
  import { api, crumbs, parentOf, ROOT, type Entry } from "../lib/api";
  import { app, ui } from "../lib/state.svelte";
  import { activity } from "../lib/activity.svelte";
  import { collator, plural } from "../lib/format";

  let { entries }: { entries: Entry[] } = $props();

  let cur = $state(app.path);
  let folders = $state<Entry[]>([]);
  let loading = $state(true);
  let error = $state<string | null>(null);

  $effect(() => {
    const path = cur;
    loading = true;
    api.list(path).then(
      (r) => {
        if (path !== cur) return;
        folders = r.entries
          .filter((e) => e.type === "folder" && !e.name.startsWith("."))
          .sort((a, b) => collator.compare(a.name, b.name));
        error = null;
        loading = false;
      },
      (err) => {
        if (path !== cur) return;
        error = (err as Error).message;
        loading = false;
      },
    );
  });

  const lower = (s: string) => s.toLowerCase();
  const moving = $derived(new Set(entries.filter((e) => e.type === "folder").map((e) => lower(e.path))));
  const blocked = (path: string) => [...moving].some((m) => lower(path).startsWith(m));
  const sameParent = $derived(entries.every((e) => lower(parentOf(e.path)) === lower(cur)));
  const invalid = $derived(blocked(cur));
  const label = $derived(entries.length === 1 ? `“${entries[0].name}”` : plural(entries.length, "item"));

  function confirm() {
    const list = entries;
    const dest = cur;
    ui.close();
    app.selection.clear();
    void activity.moveTo(list, dest);
  }
</script>

<Dialog title="Move {label}" onclose={() => ui.close()} width={520}>
  <nav class="crumbs">
    {#each crumbs(cur) as c, i (c.path)}
      {#if i > 0}<ChevronRight size={13} class="muted" />{/if}
      <button class="crumb" class:current={c.path === cur} onclick={() => (cur = c.path)}>
        {#if i === 0}<House size={14} />{/if}{c.name}
      </button>
    {/each}
  </nav>

  <div class="list">
    {#if cur !== ROOT}
      <button class="item up" onclick={() => (cur = parentOf(cur))}><CornerLeftUp size={16} /> Up one level</button>
    {/if}
    {#if loading}
      <div class="state"><LoaderCircle size={18} class="spin" /></div>
    {:else if error}
      <div class="state bad">{error}</div>
    {:else if !folders.length}
      <div class="state muted">No folders in here.</div>
    {:else}
      {#each folders as f (f.path)}
        {@const isBlocked = blocked(f.path)}
        <button class="item" disabled={isBlocked} onclick={() => (cur = f.path)} title={isBlocked ? "You can't move a folder into itself" : ""}>
          <Folder size={16} />
          <span class="name">{f.name}</span>
          <ChevronRight size={15} class="muted" />
        </button>
      {/each}
    {/if}
  </div>

  <p class="hint muted">
    The Q2 can't move files directly, so each item is copied to the new folder and the original is deleted once the copy checks out.
  </p>

  {#snippet footer()}
    <button class="btn" onclick={() => ui.close()}>Cancel</button>
    <button class="btn primary" disabled={invalid || sameParent || loading} onclick={confirm}>
      Move here
    </button>
  {/snippet}
</Dialog>

<style>
  .crumbs {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px;
    margin-bottom: 10px;
  }

  .crumb {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 6px;
    border: 0;
    border-radius: 4px;
    background: none;
    color: var(--text-2);
    cursor: pointer;
  }

  .crumb:hover {
    background: var(--surface-3);
  }

  .crumb.current {
    color: var(--text);
    font-weight: 650;
  }

  .list {
    height: 300px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }

  .item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 12px;
    border: 0;
    border-bottom: 1px solid var(--border);
    background: none;
    color: var(--text);
    text-align: left;
    cursor: pointer;
  }

  .item:hover:not(:disabled) {
    background: var(--row-hover);
  }

  .item:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .item :global(svg:first-child) {
    color: var(--accent-text);
  }

  .up {
    color: var(--text-2);
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .state {
    display: grid;
    place-items: center;
    padding: 40px;
  }

  .bad {
    color: var(--danger);
  }

  .hint {
    font-size: 12.5px;
    margin: 12px 0 0;
  }
</style>
