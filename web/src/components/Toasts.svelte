<script lang="ts">
  import { CircleCheck, CircleExclamationPoint, Info, TriangleAlert, X } from "@lucide/svelte";
  import { toasts } from "../lib/state.svelte";
</script>

<div class="toasts" aria-live="polite">
  {#each toasts.items as t (t.id)}
    <div class="toast {t.kind}" role={t.kind === "error" ? "alert" : "status"}>
      <span class="ico">
        {#if t.kind === "success"}<CircleCheck size={18} />
        {:else if t.kind === "error"}<CircleExclamationPoint size={18} />
        {:else if t.kind === "warning"}<TriangleAlert size={18} />
        {:else}<Info size={18} />{/if}
      </span>
      <div class="text">
        <div class="msg">{t.message}</div>
        {#if t.detail}<div class="detail">{t.detail}</div>{/if}
      </div>
      <button class="icon-btn sm" onclick={() => toasts.dismiss(t.id)} aria-label="Dismiss"><X size={14} /></button>
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    left: 20px;
    bottom: calc(20px + var(--player-h, 0px));
    z-index: 40;
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: min(380px, calc(100vw - 32px));
    pointer-events: none;
  }

  .toast {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 8px 10px 12px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-lg);
    pointer-events: auto;
    animation: slide 0.18s ease-out;
  }

  @keyframes slide {
    from {
      opacity: 0;
      transform: translateX(-12px);
    }
  }

  .ico {
    display: grid;
    padding-top: 1px;
  }

  .success .ico {
    color: var(--success);
  }

  .error .ico {
    color: var(--danger);
  }

  .warning .ico {
    color: var(--warning);
  }

  .info .ico {
    color: var(--accent);
  }

  .text {
    flex: 1;
    min-width: 0;
  }

  .msg {
    font-weight: 600;
  }

  .detail {
    color: var(--text-2);
    font-size: 13px;
    overflow-wrap: anywhere;
  }

  @media (max-width: 760px) {
    .toasts {
      left: 16px;
      bottom: calc(16px + var(--player-h, 0px));
    }
  }
</style>
