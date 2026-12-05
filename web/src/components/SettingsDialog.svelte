<script lang="ts">
  import { LoaderCircle, Sun, Moon, Monitor } from "@lucide/svelte";
  import Dialog from "./Dialog.svelte";
  import { api } from "../lib/api";
  import { app, toasts, ui, navigate } from "../lib/state.svelte";
  import { SUPPORTED } from "../lib/format";

  let address = $state(app.status?.deviceUrl.replace(/^http:\/\//, "") ?? "");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let theme = $state<"system" | "light" | "dark">(currentTheme());
  let onlineBusy = $state(false);

  async function setOnline(on: boolean) {
    onlineBusy = true;
    try {
      const r = await api.setOnlineArtwork(on);
      app.onlineArtwork = r.onlineArtwork;
    } catch (err) {
      toasts.show("error", "Couldn't save the setting", (err as Error).message);
    } finally {
      onlineBusy = false;
    }
  }

  function currentTheme(): "system" | "light" | "dark" {
    const t = document.documentElement.dataset.theme;
    return t === "light" || t === "dark" ? t : "system";
  }

  function setTheme(t: typeof theme) {
    theme = t;
    if (t === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
    try {
      if (t === "system") localStorage.removeItem("q2.theme");
      else localStorage.setItem("q2.theme", t);
    } catch {
      /* ignore */
    }
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = null;
    try {
      const before = app.status?.deviceUrl;
      const { deviceUrl } = await api.setDevice(address);
      address = deviceUrl.replace(/^http:\/\//, "");
      const status = await api.status();
      app.status = status;
      if (!status.connected) {
        error = status.error ?? "The player didn't answer.";
        return;
      }
      toasts.show("success", "Connected", `Q2 at ${address} (${status.latency} ms)`);
      ui.close();
      if (before !== deviceUrl) navigate("/mnt/mmc/");
      else void app.refresh();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  const themes = [
    { id: "system", label: "System", icon: Monitor },
    { id: "light", label: "Light", icon: Sun },
    { id: "dark", label: "Dark", icon: Moon },
  ] as const;
</script>

<Dialog title="Settings" onclose={() => ui.close()} width={500}>
  <form onsubmit={save} id="settings-form">
    <label for="device">Player address</label>
    <div class="row">
      <input id="device" class="input" class:invalid={!!error} bind:value={address} placeholder="192.168.1.20:8888" spellcheck="false" />
      <button class="btn" type="submit" disabled={busy || !address.trim()}>
        {#if busy}<LoaderCircle size={15} class="spin" />{/if} Save & test
      </button>
    </div>
    {#if error}
      <div class="field-error">{error}</div>
    {:else if app.status?.connected}
      <div class="ok">Connected · {app.status.latency} ms</div>
    {:else if app.status?.configured}
      <div class="field-error">{app.status.error}</div>
    {/if}
    <p class="help muted">The Q2 shows this address when Wi-Fi file transfer is on. It usually changes only if your router gives the player a new IP address.</p>
  </form>

  <div class="section">
    <div class="label">Appearance</div>
    <div class="segmented" role="radiogroup" aria-label="Theme">
      {#each themes as t (t.id)}
        <button role="radio" aria-checked={theme === t.id} class:on={theme === t.id} onclick={() => setTheme(t.id)}>
          <t.icon size={15} /> {t.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="section">
    <div class="label">Album covers</div>
    <label class="check">
      <input type="checkbox" checked={app.onlineArtwork} disabled={onlineBusy} onchange={(e) => setOnline(e.currentTarget.checked)} />
      Look up missing covers online
    </label>
    <p class="help muted">
      Searches <a href="https://musicbrainz.org" target="_blank" rel="noreferrer">MusicBrainz</a> and its Cover Art Archive,
      then iTunes, using only the artist and album names. With this off, you can still use images from your computer.
    </p>
  </div>

  <div class="section">
    <div class="label">File types the Q2 accepts</div>
    <dl>
      <dt>Audio</dt><dd>{SUPPORTED.audio.join(", ")}</dd>
      <dt>Playlists</dt><dd>{SUPPORTED.playlist.join(", ")}</dd>
      <dt>Images</dt><dd>{SUPPORTED.image.join(", ")}</dd>
      <dt>Lyrics</dt><dd>{SUPPORTED.lyrics.join(", ")}</dd>
      <dt>Firmware</dt><dd>{SUPPORTED.firmware.join(", ")}</dd>
    </dl>
    <p class="help muted">Other file types are skipped when you upload, because the player would silently throw them away.</p>
  </div>

  <p class="about muted">
    Q2 Transfer is an independent, open-source project. It is not affiliated with or endorsed by Shanling.
    “Shanling” and “Q2” are trademarks of their respective owners.
  </p>
</Dialog>

<style>
  label,
  .label {
    display: block;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 6px;
  }

  .row {
    display: flex;
    gap: 8px;
  }

  label.check {
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 500;
    cursor: pointer;
  }

  label.check input {
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--accent);
  }

  .ok {
    color: var(--success);
    font-size: 13px;
    margin-top: 6px;
  }

  .help {
    font-size: 12.5px;
    margin: 8px 0 0;
  }

  .section {
    margin-top: 22px;
    padding-top: 18px;
    border-top: 1px solid var(--border);
  }

  .segmented {
    display: inline-flex;
    padding: 3px;
    border-radius: var(--radius-sm);
    background: var(--surface-3);
  }

  .segmented button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 14px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-2);
    cursor: pointer;
  }

  .segmented button.on {
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow-sm);
  }

  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 4px 14px;
    margin: 0;
    font-size: 13px;
  }

  dt {
    color: var(--text-3);
  }

  .about {
    margin: 22px 0 0;
    padding-top: 14px;
    border-top: 1px solid var(--border);
    font-size: 12px;
  }

  dd {
    margin: 0;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-2);
  }
</style>
