<script lang="ts">
  import { Folder, FileMusic, Image, ListMusic, FileText, Cpu, File } from "@lucide/svelte";
  import { kindOf } from "../lib/format";
  import type { Entry } from "../lib/api";

  let { entry, size = 18 }: { entry: Pick<Entry, "name" | "type">; size?: number } = $props();

  const kind = $derived(kindOf(entry.name, entry.type));
</script>

<span class="icon {kind}" style:--s="{size + 14}px">
  {#if kind === "folder"}<Folder {size} />
  {:else if kind === "audio"}<FileMusic {size} />
  {:else if kind === "image"}<Image {size} />
  {:else if kind === "playlist"}<ListMusic {size} />
  {:else if kind === "lyrics"}<FileText {size} />
  {:else if kind === "firmware"}<Cpu {size} />
  {:else}<File {size} />{/if}
</span>

<style>
  .icon {
    display: inline-grid;
    place-items: center;
    width: var(--s);
    height: var(--s);
    border-radius: 8px;
    flex: none;
    background: var(--surface-2);
    color: var(--text-3);
  }

  .folder {
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  .audio {
    color: var(--accent-text);
  }

  .image {
    color: var(--success);
  }

  .firmware {
    color: var(--warning);
  }
</style>
