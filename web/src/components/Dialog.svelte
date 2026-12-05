<script lang="ts">
  import type { Snippet } from "svelte";
  import { X } from "@lucide/svelte";

  let {
    title,
    onclose,
    children,
    footer,
    width = 440,
  }: {
    title: string;
    onclose: () => void;
    children: Snippet;
    footer?: Snippet;
    width?: number;
  } = $props();

  let el: HTMLDialogElement;

  $effect(() => {
    el.showModal();
    // Prefer a button marked data-autofocus over the close button.
    el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => el.open && el.close();
  });
</script>

<dialog
  bind:this={el}
  style:--w="{width}px"
  oncancel={(e) => {
    e.preventDefault();
    onclose();
  }}
  onclick={(e) => e.target === el && onclose()}
>
  <div class="inner">
    <header>
      <h2>{title}</h2>
      <button class="icon-btn sm" onclick={onclose} aria-label="Close"><X size={18} /></button>
    </header>
    <div class="body">{@render children()}</div>
    {#if footer}<footer>{@render footer()}</footer>{/if}
  </div>
</dialog>

<style>
  dialog {
    width: min(var(--w), calc(100vw - 32px));
    max-height: calc(100vh - 48px);
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow-lg);
    animation: pop 0.14s ease-out;
  }

  dialog::backdrop {
    background: var(--backdrop);
    backdrop-filter: blur(2px);
  }

  .inner {
    display: flex;
    flex-direction: column;
    max-height: calc(100vh - 50px);
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 16px 0 20px;
  }

  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 650;
  }

  .body {
    padding: 14px 20px 20px;
    overflow: auto;
    color: var(--text-2);
  }

  footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 14px 20px;
    border-top: 1px solid var(--border);
    background: var(--surface-2);
    border-radius: 0 0 var(--radius-lg) var(--radius-lg);
  }

  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(6px) scale(0.98);
    }
  }
</style>
