<script lang="ts">
  import {
    ChevronDown, ChevronUp, X, RotateCcw, CircleCheck, CircleExclamationPoint, LoaderCircle, Ban, FolderInput,
  } from "@lucide/svelte";
  import { activity } from "../lib/activity.svelte";
  import { baseName, displayPath, parentOf } from "../lib/api";
  import { formatEta, formatSize, plural } from "../lib/format";
  import { navigate } from "../lib/state.svelte";

  const ups = $derived(activity.uploads);
  const jobs = $derived(activity.jobs);
  const active = $derived(activity.activeUploads.length + activity.activeJobs.length);
  const failed = $derived(ups.filter((u) => u.status === "failed").length + jobs.filter((j) => j.status === "failed").length);
  const doneCount = $derived(ups.filter((u) => u.status === "done").length + jobs.filter((j) => j.status === "done").length);

  const title = $derived.by(() => {
    if (activity.activeUploads.length) {
      const total = ups.length;
      const finished = ups.filter((u) => u.status !== "queued" && u.status !== "uploading").length;
      return `Uploading ${Math.min(finished + 1, total)} of ${total}`;
    }
    if (activity.activeJobs.length) {
      const j = activity.activeJobs[0];
      return parentOf(j.from) === parentOf(j.to) ? "Renaming…" : "Moving…";
    }
    if (failed) return `${plural(failed, "problem")}`;
    return "All done";
  });

  const subtitle = $derived.by(() => {
    if (activity.activeUploads.length && activity.speed > 0) {
      return `${formatSize(activity.speed)}/s · ${formatEta(activity.remainingBytes / activity.speed)}`;
    }
    if (!active && doneCount) return `${plural(doneCount, "item")} finished`;
    return "";
  });

  // Show most recent first, but keep the active one at the top.
  const items = $derived.by(() => {
    const u = ups.map((x) => ({ type: "upload" as const, x, order: x.status === "uploading" ? 0 : x.status === "queued" ? 1 : 2 }));
    const j = jobs.map((x) => ({ type: "job" as const, x, order: x.status === "running" ? 0 : 2 }));
    return [...j, ...u].sort((a, b) => a.order - b.order).slice(0, 200);
  });
</script>

{#if activity.hasItems}
  <section class="panel" aria-label="Activity">
    <header>
      <span class="state">
        {#if active}<LoaderCircle size={18} class="spin accent" />
        {:else if failed}<CircleExclamationPoint size={18} class="bad" />
        {:else}<CircleCheck size={18} class="good" />{/if}
      </span>
      <button class="titles" onclick={() => (activity.expanded = !activity.expanded)}>
        <span class="title">{title}</span>
        {#if subtitle}<span class="sub muted num">{subtitle}</span>{/if}
      </button>
      {#if active}
        <button class="btn ghost sm" onclick={() => activity.cancelAll()}>Cancel all</button>
      {:else}
        <button class="btn ghost sm" onclick={() => activity.clearFinished()}>Clear</button>
      {/if}
      <button class="icon-btn sm" onclick={() => (activity.expanded = !activity.expanded)} aria-label={activity.expanded ? "Collapse" : "Expand"}>
        {#if activity.expanded}<ChevronDown size={16} />{:else}<ChevronUp size={16} />{/if}
      </button>
    </header>

    {#if activity.expanded}
      <ul>
        {#each items as it (it.type + (it.type === "job" ? it.x.id : it.x.id))}
          {#if it.type === "upload"}
            {@const u = it.x}
            <li class={u.status}>
              <div class="line">
                <span class="name" title={u.name}>{u.name}</span>
                <span class="right">
                  {#if u.status === "uploading"}
                    <span class="num muted">{Math.floor((u.loaded / Math.max(u.size, 1)) * 100)}%</span>
                  {:else if u.status === "queued"}
                    <span class="muted">Waiting</span>
                  {:else if u.status === "done"}
                    <CircleCheck size={15} class="good" />
                  {:else if u.status === "cancelled"}
                    <Ban size={15} class="muted" />
                  {:else}
                    <CircleExclamationPoint size={15} class="bad" />
                  {/if}
                  {#if u.status === "queued" || u.status === "uploading"}
                    <button class="icon-btn sm" onclick={() => activity.cancel(u.id)} aria-label="Cancel"><X size={14} /></button>
                  {:else if (u.status === "failed" || u.status === "cancelled") && activity.canRetry(u.id)}
                    <button class="icon-btn sm" onclick={() => activity.retry(u.id)} aria-label="Retry" title="Retry"><RotateCcw size={14} /></button>
                  {/if}
                </span>
              </div>
              {#if u.status === "uploading"}
                <div class="progress"><div style:width="{(u.loaded / Math.max(u.size, 1)) * 100}%"></div></div>
              {/if}
              {#if u.error}
                <div class="err">{u.error}</div>
              {:else}
                <button class="where muted" onclick={() => navigate(u.folder)}>
                  to {displayPath(u.folder) || "SD card"} · {formatSize(u.size)}
                </button>
              {/if}
            </li>
          {:else}
            {@const j = it.x}
            {@const rename = parentOf(j.from) === parentOf(j.to)}
            <li class={j.status === "running" ? "uploading" : j.status}>
              <div class="line">
                <span class="name">
                  <FolderInput size={14} class="muted" />
                  {rename ? "Rename" : "Move"} “{baseName(j.from)}”
                </span>
                <span class="right">
                  {#if j.status === "running"}
                    <span class="num muted">{j.totalBytes ? Math.floor((j.doneBytes / j.totalBytes) * 100) : 0}%</span>
                    <button class="icon-btn sm" onclick={() => activity.cancelJob(j.id)} aria-label="Cancel"><X size={14} /></button>
                  {:else if j.status === "done"}
                    <CircleCheck size={15} class="good" />
                  {:else if j.status === "cancelled"}
                    <Ban size={15} class="muted" />
                  {:else}
                    <CircleExclamationPoint size={15} class="bad" />
                  {/if}
                </span>
              </div>
              {#if j.status === "running"}
                <div class="progress"><div style:width="{j.totalBytes ? (j.doneBytes / j.totalBytes) * 100 : 0}%"></div></div>
                <div class="where muted">
                  {j.currentFile ? `Copying ${j.currentFile}` : j.doneBytes === 0 ? "Getting ready…" : "Removing the original…"}{j.totalFiles > 1 ? ` · ${j.doneFiles} of ${j.totalFiles} files` : ""}
                </div>
              {:else if j.error}
                <div class="err">{j.error}</div>
              {:else if j.status === "cancelled"}
                <div class="where muted">Cancelled. Nothing was changed.</div>
              {:else}
                <button class="where muted" onclick={() => navigate(parentOf(j.to))}>
                  {rename ? "Now" : "Now in"} {rename ? `“${baseName(j.to)}”` : displayPath(parentOf(j.to)) || "SD card"}
                </button>
              {/if}
            </li>
          {/if}
        {/each}
      </ul>
    {/if}
  </section>
{/if}

<style>
  .panel {
    position: fixed;
    right: 20px;
    bottom: calc(20px + var(--player-h, 0px));
    z-index: 30;
    width: min(380px, calc(100vw - 32px));
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    overflow: hidden;
    animation: rise 0.18s ease-out;
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(10px);
    }
  }

  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 8px 10px 14px;
  }

  .state {
    display: grid;
  }

  .titles {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    border: 0;
    background: none;
    padding: 0;
    cursor: pointer;
    text-align: left;
  }

  .title {
    font-weight: 650;
  }

  .sub {
    font-size: 12px;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: min(46vh, 380px);
    overflow: auto;
    border-top: 1px solid var(--border);
  }

  li {
    padding: 9px 12px 9px 14px;
    border-bottom: 1px solid var(--border);
  }

  li:last-child {
    border-bottom: 0;
  }

  .line {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 28px;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 550;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .right {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 12.5px;
  }

  .progress {
    margin: 4px 0 5px;
  }

  .where {
    display: block;
    border: 0;
    background: none;
    padding: 0;
    font-size: 12px;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }

  button.where {
    cursor: pointer;
  }

  button.where:hover {
    color: var(--accent-text);
  }

  .err {
    font-size: 12px;
    color: var(--danger);
  }

  .cancelled .name {
    color: var(--text-3);
  }

  .panel :global(.good) {
    color: var(--success);
  }

  .panel :global(.bad) {
    color: var(--danger);
  }

  .panel :global(.accent) {
    color: var(--accent);
  }
</style>
