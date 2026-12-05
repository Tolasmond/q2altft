<script lang="ts">
  import { Search, Settings, X, Keyboard } from "@lucide/svelte";
  import { app, ui } from "../lib/state.svelte";

  let { searchInput = $bindable() }: { searchInput?: HTMLInputElement } = $props();

  const status = $derived(app.status);
  const host = $derived(status?.deviceUrl ? status.deviceUrl.replace(/^http:\/\//, "") : "");

  // The toolbar pins itself just below the header, so it needs the header's height.
  let height = $state(0);
  $effect(() => {
    document.documentElement.style.setProperty("--header-h", `${height}px`);
  });
</script>

<header class="header" bind:offsetHeight={height}>
  <div class="inner">
    <a class="brand" href="#/" aria-label="Q2 Transfer home">
      <span class="mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" width="28" height="28">
          <rect width="32" height="32" rx="8" fill="currentColor" />
          <g fill="var(--on-accent)">
            <rect x="7" y="13" width="3" height="6" rx="1.5" /><rect x="12" y="9" width="3" height="14" rx="1.5" />
            <rect x="17" y="6" width="3" height="20" rx="1.5" /><rect x="22" y="11" width="3" height="10" rx="1.5" />
          </g>
        </svg>
      </span>
      <span class="name">Q2 Transfer</span>
    </a>

    <label class="search">
      <Search size={16} />
      <span class="sr-only">Search the whole card</span>
      <input
        bind:this={searchInput}
        bind:value={app.query}
        type="search"
        placeholder="Search artists, albums and files"
        autocomplete="off"
        spellcheck="false"
        disabled={!status?.configured}
        onkeydown={(e) => {
          if (e.key === "Escape") {
            app.query = "";
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {#if app.query}
        <button class="clear" onclick={() => (app.query = "")} aria-label="Clear search"><X size={14} /></button>
      {:else}
        <span class="kbd hint">/</span>
      {/if}
    </label>

    <div class="right">
      {#if status?.configured}
        <button
          class="status"
          class:ok={status.connected}
          title={status.connected ? `Connected to ${host} (${status.latency} ms)` : status.error}
          onclick={() => ui.open({ kind: "settings" })}
        >
          <span class="dot"></span>
          <span class="label">{status.connected ? "Q2 connected" : "Q2 offline"}</span>
        </button>
      {/if}
      <button class="icon-btn" onclick={() => ui.open({ kind: "shortcuts" })} aria-label="Keyboard shortcuts" title="Keyboard shortcuts">
        <Keyboard size={18} />
      </button>
      <button class="icon-btn" onclick={() => ui.open({ kind: "settings" })} aria-label="Settings" title="Settings">
        <Settings size={18} />
      </button>
    </div>
  </div>
</header>

<style>
  .header {
    position: sticky;
    top: 0;
    z-index: 20;
    background: color-mix(in srgb, var(--surface) 88%, transparent);
    backdrop-filter: saturate(1.4) blur(10px);
    border-bottom: 1px solid var(--border);
  }

  .inner {
    max-width: 1240px;
    margin: 0 auto;
    padding: 10px 24px;
    display: flex;
    align-items: center;
    gap: 20px;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--text);
    flex: none;
  }

  .mark {
    color: var(--accent);
    display: grid;
  }

  .name {
    font-weight: 700;
    font-size: 15px;
    letter-spacing: -0.01em;
  }

  .search {
    flex: 1;
    max-width: 560px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 36px;
    padding: 0 10px 0 12px;
    border-radius: 999px;
    background: var(--surface-2);
    border: 1px solid transparent;
    color: var(--text-3);
    transition: border-color 0.12s, background 0.12s, box-shadow 0.12s;
  }

  .search:focus-within {
    background: var(--surface);
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }

  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--text);
  }

  .search input::-webkit-search-cancel-button {
    display: none;
  }

  .clear {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border: 0;
    border-radius: 50%;
    background: var(--surface-3);
    color: var(--text-2);
    cursor: pointer;
  }

  .right {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: none;
  }

  .status {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    padding: 0 12px;
    margin-right: 4px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--danger-soft);
    color: var(--danger);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }

  .status.ok {
    background: var(--success-soft);
    color: var(--success);
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
  }

  .status.ok .dot {
    box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 25%, transparent);
  }

  @media (max-width: 720px) {
    .name,
    .status .label,
    .hint {
      display: none;
    }

    .inner {
      gap: 10px;
      padding: 10px 16px;
    }
  }
</style>
