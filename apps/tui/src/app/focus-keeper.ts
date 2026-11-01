import type { SytuiApp } from "sytui";

type FocusApp = Pick<SytuiApp<unknown>, "interaction" | "snapshot" | "whenIdle">;

/**
 * Returns keyboard focus to the preferred target when a frame, not the user, moved it.
 * SyTUI falls back to the first focus-order node (the top-row Quit control) at startup and
 * whenever the focused node disappears, so Enter would act on Quit instead of the composer.
 * Focus the user chose by key or pointer is left alone: a change after input counts as
 * theirs unless the node they had focused has disappeared (for example the onboarding
 * button that finished setup), which is again the framework fallback.
 */
export function keepPreferredFocus(
  app: FocusApp,
  preferred: () => string | undefined,
): { readonly check: () => void; readonly dispose: () => void } {
  let lastFocus: bigint | null | undefined;
  let lastInputs = 0;
  let scheduled = false;
  let disposed = false;
  const settle = (): void => {
    scheduled = false;
    if (disposed) return;
    const inputs = app.snapshot.inputEvents;
    const focus = app.interaction.snapshot.focusedNodeId;
    const target = preferred();
    const previousVanished =
      typeof lastFocus === "bigint" &&
      app.interaction.artifacts?.focusOrder.includes(lastFocus) !== true;
    if (
      target !== undefined &&
      focus !== lastFocus &&
      focus !== BigInt(target) &&
      (inputs === lastInputs || previousVanished)
    ) {
      // A refusal (target not rendered, modal scope active) leaves focus where it is.
      app.interaction.focus(BigInt(target));
    }
    lastFocus = app.interaction.snapshot.focusedNodeId;
    lastInputs = inputs;
  };
  return {
    check(): void {
      if (scheduled || disposed) return;
      scheduled = true;
      void app.whenIdle().then(settle, () => {
        scheduled = false;
      });
    },
    dispose(): void {
      disposed = true;
    },
  };
}
