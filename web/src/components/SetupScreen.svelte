<script lang="ts">
  import { Wifi, LoaderCircle } from "@lucide/svelte";
  import { api } from "../lib/api";
  import { app } from "../lib/state.svelte";

  let { onconnected }: { onconnected: () => void } = $props();

  let address = $state(app.status?.deviceUrl.replace(/^http:\/\//, "") ?? "");
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function connect(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = null;
    try {
      await api.setDevice(address);
      const status = await api.status();
      // Stay on this screen until the player actually answers.
      if (!status.connected) error = status.error ?? "The player didn't answer.";
      else {
        app.status = status;
        onconnected();
      }
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="wrap">
  <form class="card" onsubmit={connect}>
    <div class="badge"><Wifi size={26} /></div>
    <h1>Connect to your Q2</h1>
    <ol>
      <li>Join the player and this computer to the same Wi-Fi network.</li>
      <li>On the Q2, turn on <strong>Wi-Fi file transfer</strong>.</li>
      <li>Type the address the player shows, for example <code>192.168.1.20:8888</code>.</li>
    </ol>
    <label for="addr">Player address</label>
    <input
      id="addr"
      class="input"
      class:invalid={!!error}
      bind:value={address}
      placeholder="192.168.1.20:8888"
      autocomplete="off"
      spellcheck="false"
      required
    />
    {#if error}<div class="field-error">{error}</div>{/if}
    <button class="btn primary" type="submit" disabled={busy || !address.trim()}>
      {#if busy}<LoaderCircle size={16} class="spin" /> Connecting…{:else}Connect{/if}
    </button>
    <p class="muted small">The address is saved on this computer, in <code>config.json</code>.</p>
  </form>
</div>

<style>
  .wrap {
    display: grid;
    place-items: center;
    min-height: calc(100vh - 140px);
    padding: 24px 16px;
  }

  .card {
    width: min(460px, 100%);
    padding: 32px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-md);
    display: flex;
    flex-direction: column;
  }

  .badge {
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    border-radius: 14px;
    background: var(--accent-soft);
    color: var(--accent-text);
    margin-bottom: 16px;
  }

  h1 {
    margin: 0 0 12px;
    font-size: 22px;
    letter-spacing: -0.01em;
  }

  ol {
    margin: 0 0 20px;
    padding-left: 20px;
    color: var(--text-2);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  label {
    font-weight: 600;
    margin-bottom: 6px;
  }

  .btn {
    margin-top: 16px;
    height: 40px;
  }

  code {
    font-family: var(--mono);
    font-size: 12.5px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--surface-2);
  }

  .small {
    font-size: 12.5px;
    margin: 14px 0 0;
    text-align: center;
  }
</style>
