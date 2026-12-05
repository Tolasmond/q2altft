<script lang="ts">
  import { LoaderCircle, TriangleAlert } from "@lucide/svelte";
  import Dialog from "./Dialog.svelte";
  import MoveDialog from "./MoveDialog.svelte";
  import SettingsDialog from "./SettingsDialog.svelte";
  import CoverDialog from "./CoverDialog.svelte";
  import EntryIcon from "./EntryIcon.svelte";
  import { api, displayPath, type Entry } from "../lib/api";
  import { app, toasts, ui } from "../lib/state.svelte";
  import { activity } from "../lib/activity.svelte";
  import { player } from "../lib/player.svelte";
  import { extOf, formatSize, isSupported, nameProblem, plural } from "../lib/format";

  const d = $derived(ui.dialog);

  // ---------------------------------------------------------- shared helpers

  let value = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);

  function taken(name: string, except?: Entry): boolean {
    const n = name.trim().toLowerCase();
    return app.entries.some((e) => e.name.toLowerCase() === n && e.path !== except?.path);
  }

  /** Focus an input and select the part before the extension. */
  function selectStem(node: HTMLInputElement, isFile: boolean) {
    requestAnimationFrame(() => {
      node.focus();
      const dot = node.value.lastIndexOf(".");
      node.setSelectionRange(0, isFile && dot > 0 ? dot : node.value.length);
    });
  }

  $effect.pre(() => {
    // Reset the form whenever a dialog opens.
    if (d?.kind === "newFolder") value = "New folder";
    else if (d?.kind === "rename") value = d.entry.name;
    error = null;
    busy = false;
  });

  // ---------------------------------------------------------- actions

  async function createFolder(e: SubmitEvent) {
    e.preventDefault();
    const name = value.trim();
    error = nameProblem(name) ?? (taken(name) ? `“${name}” already exists here.` : null);
    if (error) return;
    busy = true;
    try {
      const { path } = await api.createFolder(app.path, name);
      ui.close();
      await app.refresh();
      app.highlight = path;
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  function rename(e: SubmitEvent, entry: Entry) {
    e.preventDefault();
    const name = value.trim();
    if (name === entry.name) return ui.close();
    error = nameProblem(name);
    if (!error && entry.type === "file" && !isSupported(name)) {
      error = `Keep a file type the Q2 accepts (it's .${extOf(entry.name).toLowerCase()} now).`;
    }
    if (!error && name.toLowerCase() !== entry.name.toLowerCase() && taken(name, entry)) {
      error = `“${name}” already exists here.`;
    }
    if (error) return;
    ui.close();
    void activity.rename(entry, name);
  }

  async function remove(entries: Entry[]) {
    busy = true;
    try {
      const { results } = await api.remove(entries.map((e) => e.path));
      const failed = results.filter((r) => !r.ok);
      const ok = results.length - failed.length;
      if (player.current && results.some((r) => r.ok && player.current!.path.toLowerCase().startsWith(r.path.toLowerCase()))) {
        player.stop();
      }
      ui.close();
      app.selection.clear();
      if (ok) toasts.show("success", `Deleted ${entries.length === 1 && ok === 1 ? `“${entries[0].name}”` : plural(ok, "item")}`);
      if (failed.length) toasts.show("error", `Couldn't delete ${plural(failed.length, "item")}`, failed[0].error);
      await app.refresh();
    } catch (err) {
      toasts.show("error", "Delete failed", (err as Error).message);
      busy = false;
    }
  }

  const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  const shortcuts = [
    ["/", "Search the whole card"],
    ["Enter", "Open the selected folder or play the selected track"],
    ["Backspace", "Go up one folder"],
    [isMac ? "⌘ A" : "Ctrl A", "Select everything in this folder"],
    ["Shift-click", "Select a range"],
    [isMac ? "⌘-click" : "Ctrl-click", "Add to the selection"],
    ["F2", "Rename the selected item"],
    ["Delete", "Delete the selected items"],
    ["Esc", "Clear the selection or search"],
    ["Space", "Play or pause the preview"],
  ];
</script>

{#if d?.kind === "newFolder"}
  <Dialog title="New folder" onclose={() => ui.close()}>
    <form id="nf" onsubmit={createFolder}>
      <label class="lbl" for="nf-name">Name</label>
      <input id="nf-name" class="input" class:invalid={!!error} bind:value use:selectStem={false} autocomplete="off" />
      {#if error}<div class="field-error">{error}</div>{/if}
      <p class="hint muted">Creates the folder in {displayPath(app.path) || "the top level of the card"}.</p>
    </form>
    {#snippet footer()}
      <button class="btn" onclick={() => ui.close()}>Cancel</button>
      <button class="btn primary" type="submit" form="nf" disabled={busy}>
        {#if busy}<LoaderCircle size={15} class="spin" />{/if} Create
      </button>
    {/snippet}
  </Dialog>
{:else if d?.kind === "rename"}
  {@const entry = d.entry}
  <Dialog title="Rename" onclose={() => ui.close()}>
    <form id="rn" onsubmit={(e) => rename(e, entry)}>
      <div class="subject"><EntryIcon {entry} size={16} /><span>{entry.name}</span></div>
      <label class="lbl" for="rn-name">New name</label>
      <input id="rn-name" class="input" class:invalid={!!error} bind:value use:selectStem={entry.type === "file"} autocomplete="off" />
      {#if error}<div class="field-error">{error}</div>{/if}
      <p class="hint muted">
        The Q2 can't rename in place, so the {entry.type === "folder" ? "folder and everything in it is" : "file is"} copied
        under the new name{entry.type === "file" ? ` (${formatSize(entry.size)})` : ""} and the original is deleted once the copy checks out.
        {entry.type === "folder" ? "Big folders can take a while." : ""}
      </p>
    </form>
    {#snippet footer()}
      <button class="btn" onclick={() => ui.close()}>Cancel</button>
      <button class="btn primary" type="submit" form="rn">Rename</button>
    {/snippet}
  </Dialog>
{:else if d?.kind === "delete"}
  {@const entries = d.entries}
  {@const folders = entries.filter((e) => e.type === "folder").length}
  <Dialog title={entries.length === 1 ? `Delete “${entries[0].name}”?` : `Delete ${plural(entries.length, "item")}?`} onclose={() => ui.close()}>
    {#if entries.length > 1}
      <ul class="names">
        {#each entries.slice(0, 6) as e (e.path)}<li><EntryIcon entry={e} size={14} /> {e.name}</li>{/each}
        {#if entries.length > 6}<li class="muted">and {entries.length - 6} more</li>{/if}
      </ul>
    {/if}
    <p>
      This permanently removes {entries.length === 1 ? "it" : "them"} from the player's SD card.
      {#if folders}<strong>Folders are deleted with everything inside them.</strong>{/if}
      This can't be undone.
    </p>
    {#snippet footer()}
      <button class="btn" onclick={() => ui.close()} disabled={busy} data-autofocus>Cancel</button>
      <button class="btn danger" onclick={() => remove(entries)} disabled={busy}>
        {#if busy}<LoaderCircle size={15} class="spin" />{/if} Delete
      </button>
    {/snippet}
  </Dialog>
{:else if d?.kind === "conflict"}
  {@const c = d}
  <Dialog title={c.names.length === 1 ? "A different file with this name is on the player" : `${c.names.length} different files with these names are on the player`} onclose={() => c.resolve("cancel")}>
    <ul class="names">
      {#each c.names.slice(0, 8) as n (n)}<li>{n}</li>{/each}
      {#if c.names.length > 8}<li class="muted">and {c.names.length - 8} more</li>{/if}
    </ul>
    <p>{c.names.length === 1 ? "The copy there isn't" : "The copies there aren't"} the same size as yours: {c.names.length === 1 ? "it's" : "they're"} a different version, or left over from an upload that was cut off.
      Replace {c.names.length === 1 ? "it" : "them"} with the new {c.names.length === 1 ? "file" : "files"}, or skip and upload only the rest?</p>
    {#snippet footer()}
      <button class="btn" onclick={() => c.resolve("cancel")}>Cancel upload</button>
      <button class="btn" onclick={() => c.resolve("skip")}>Skip</button>
      <button class="btn primary" onclick={() => c.resolve("replace")} data-autofocus>Replace</button>
    {/snippet}
  </Dialog>
{:else if d?.kind === "unsupported"}
  {@const u = d}
  <Dialog title="Some files can't be moved" onclose={() => u.resolve(false)}>
    <div class="warn"><TriangleAlert size={18} /><span>
      “{u.entry.name}” contains {plural(u.files.length, "file")} the Q2 won't accept as uploads, so they can't be copied to the new location.
    </span></div>
    <ul class="names mono">
      {#each u.files.slice(0, 8) as f (f)}<li>{f}</li>{/each}
      {#if u.files.length > 8}<li class="muted">and {u.files.length - 8} more</li>{/if}
    </ul>
    <p>You can move everything else. These files will stay where they are, in the old folder.</p>
    {#snippet footer()}
      <button class="btn" onclick={() => u.resolve(false)}>Cancel</button>
      <button class="btn primary" onclick={() => u.resolve(true)} data-autofocus>Move the rest</button>
    {/snippet}
  </Dialog>
{:else if d?.kind === "move"}
  <MoveDialog entries={d.entries} />
{:else if d?.kind === "settings"}
  <SettingsDialog />
{:else if d?.kind === "cover"}
  {#key d}<CoverDialog folder={d.folder} initial={d.initial} onsaved={d.onsaved} />{/key}
{:else if d?.kind === "shortcuts"}
  <Dialog title="Keyboard shortcuts" onclose={() => ui.close()}>
    <dl class="keys">
      {#each shortcuts as [k, label] (k)}
        <dt><span class="kbd">{k}</span></dt><dd>{label}</dd>
      {/each}
    </dl>
  </Dialog>
{/if}

<style>
  .lbl {
    display: block;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 6px;
  }

  .hint {
    font-size: 12.5px;
    margin: 10px 0 0;
  }

  .subject {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 14px;
    color: var(--text);
    font-weight: 550;
    overflow-wrap: anywhere;
  }

  .names {
    list-style: none;
    margin: 0 0 12px;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--text);
    font-size: 13px;
    max-height: 200px;
    overflow: auto;
  }

  .names li {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 0;
    overflow-wrap: anywhere;
  }

  .names.mono {
    font-family: var(--mono);
    font-size: 12px;
  }

  p {
    margin: 0;
  }

  .warn {
    display: flex;
    gap: 10px;
    padding: 10px 12px;
    margin-bottom: 12px;
    border-radius: var(--radius-sm);
    background: var(--warning-soft);
    color: var(--text);
  }

  .warn :global(svg) {
    color: var(--warning);
    flex: none;
    margin-top: 1px;
  }

  .keys {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 10px 16px;
    margin: 0;
    align-items: center;
  }

  dd {
    margin: 0;
  }
</style>
