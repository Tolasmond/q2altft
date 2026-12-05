<script lang="ts">
  import { Play, Pause, SkipBack, SkipForward, X, LoaderCircle, FileMusic, Volume2 } from "@lucide/svelte";
  import { api, displayPath, parentOf } from "../lib/api";
  import { formatDuration } from "../lib/format";
  import { player } from "../lib/player.svelte";
  import { app, navigate, toasts } from "../lib/state.svelte";

  let audio = $state<HTMLAudioElement>();
  let currentTime = $state(0);
  let duration = $state(0);
  let waiting = $state(false);
  let volume = $state(1);
  let artFailed = $state(false);

  const track = $derived(player.current);

  $effect(() => {
    player.el = audio ?? null;
    return () => (player.el = null);
  });

  // Try the cover again when one is added.
  $effect(() => {
    void app.coverVersion;
    artFailed = false;
  });

  $effect(() => {
    if (!track || !audio) return;
    artFailed = false;
    audio.src = api.fileUrl(track.path);
    audio.play().catch(() => {});
  });

  function seek(e: Event) {
    if (!audio) return;
    audio.currentTime = Number((e.target as HTMLInputElement).value);
  }

  function onError() {
    if (!track) return;
    toasts.show("error", `Can't preview "${track.name}"`, "Your browser can't play this file. It will still play on the Q2.");
    if (player.hasNext) player.next();
    else player.stop();
  }
</script>

{#if track}
  <div class="player" role="region" aria-label="Audio preview">
    <div class="inner">
      <button class="track" onclick={() => navigate(parentOf(track.path))} title="Show in folder">
        <span class="art">
          {#if !artFailed}
            <img src={api.coverUrl(parentOf(track.path), app.coverVersion)} alt="" onerror={() => (artFailed = true)} />
          {:else}
            <FileMusic size={20} />
          {/if}
        </span>
        <span class="text">
          <span class="name">{track.name.replace(/\.[^.]+$/, "")}</span>
          <span class="folder muted">{displayPath(parentOf(track.path)) || "SD card"}</span>
        </span>
      </button>

      <div class="controls">
        <div class="buttons">
          <button class="icon-btn" onclick={() => player.prev()} disabled={!player.hasPrev} aria-label="Previous"><SkipBack size={18} /></button>
          <button class="playpause" onclick={() => player.toggle()} aria-label={player.paused ? "Play" : "Pause"}>
            {#if waiting && !player.paused}<LoaderCircle size={20} class="spin" />
            {:else if player.paused}<Play size={20} />
            {:else}<Pause size={20} />{/if}
          </button>
          <button class="icon-btn" onclick={() => player.next()} disabled={!player.hasNext} aria-label="Next"><SkipForward size={18} /></button>
        </div>
        <div class="timeline">
          <span class="num muted">{formatDuration(currentTime)}</span>
          <input
            type="range"
            min="0"
            max={duration || 0}
            step="0.1"
            value={currentTime}
            oninput={seek}
            aria-label="Seek"
            style:--pct="{duration ? (currentTime / duration) * 100 : 0}%"
          />
          <span class="num muted">{formatDuration(duration)}</span>
        </div>
      </div>

      <div class="extra">
        <Volume2 size={16} class="muted" />
        <input type="range" min="0" max="1" step="0.01" bind:value={volume} aria-label="Volume" style:--pct="{volume * 100}%" />
        <button class="icon-btn" onclick={() => player.stop()} aria-label="Close player"><X size={18} /></button>
      </div>
    </div>
    <audio
      bind:this={audio}
      bind:paused={player.paused}
      bind:currentTime
      bind:duration
      bind:volume
      onwaiting={() => (waiting = true)}
      onplaying={() => (waiting = false)}
      oncanplay={() => (waiting = false)}
      onended={() => (player.hasNext ? player.next() : player.stop())}
      onerror={onError}
      preload="auto"
    ></audio>
  </div>
{/if}

<style>
  .player {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 25;
    background: color-mix(in srgb, var(--surface) 92%, transparent);
    backdrop-filter: saturate(1.4) blur(12px);
    border-top: 1px solid var(--border);
    box-shadow: 0 -6px 24px rgb(0 0 0 / 6%);
  }

  .inner {
    max-width: 1240px;
    margin: 0 auto;
    height: 72px;
    padding: 0 24px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 1fr);
    align-items: center;
    gap: 20px;
  }

  .track {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    border: 0;
    background: none;
    padding: 0;
    text-align: left;
    cursor: pointer;
  }

  .art {
    display: grid;
    place-items: center;
    width: 46px;
    height: 46px;
    flex: none;
    border-radius: 8px;
    overflow: hidden;
    background: var(--surface-3);
    color: var(--text-3);
  }

  .art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .name,
  .folder {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name {
    font-weight: 600;
  }

  .folder {
    font-size: 12.5px;
  }

  .controls {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }

  .buttons {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .playpause {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: 0;
    background: var(--text);
    color: var(--surface);
    cursor: pointer;
  }

  .timeline {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    font-size: 12px;
  }

  .timeline input {
    flex: 1;
  }

  .extra {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .extra input {
    width: 96px;
  }

  input[type="range"] {
    appearance: none;
    height: 4px;
    border-radius: 999px;
    background: linear-gradient(to right, var(--accent) var(--pct), var(--surface-3) var(--pct));
    cursor: pointer;
  }

  input[type="range"]::-webkit-slider-thumb {
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--text);
    border: 0;
  }

  input[type="range"]::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--text);
    border: 0;
  }

  @media (max-width: 760px) {
    .inner {
      grid-template-columns: minmax(0, 1fr) auto;
      padding: 0 16px;
    }

    .extra input,
    .extra :global(svg:first-child),
    .timeline {
      display: none;
    }
  }
</style>
