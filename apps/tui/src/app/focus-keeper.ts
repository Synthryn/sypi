import { AsyncResource } from "node:async_hooks";
import type { SytuiApp } from "sytui";

type FocusApp = Pick<SytuiApp<unknown>, "interaction" | "snapshot" | "whenIdle">;

const STARTUP_RETRY_MS = 25;
const STARTUP_RETRIES = 200;

/**
 * Returns keyboard focus to the preferred target when a frame, not the user, moved it to
 * the framework's first focus-order fallback.
 * SyTUI falls back to the first focus-order node (the top-row Quit control) at startup and
 * whenever the focused node disappears, so Enter would act on Quit instead of the composer.
 * Focus the user chose by key or pointer is left alone: a change after input counts as
 * theirs unless the node they had focused has disappeared (for example the onboarding
 * button that finished setup), which is again the framework fallback.
 */
export function keepPreferredFocus(
  app: FocusApp,
  preferred: () => string | undefined,
  takeRequest: () => string | undefined = () => undefined,
): { readonly check: () => void; readonly dispose: () => void } {
  let lastFocus: bigint | null | undefined;
  let lastInputs = 0;
  let scheduled = false;
  let disposed = false;
  let startupRetries = STARTUP_RETRIES;
  const owner = new AsyncResource("sypi.focus-keeper");
  const settle = (): void => {
    scheduled = false;
    if (disposed) return;
    // An explicit request, made by the user's own action, wins over the fallback rules.
    const request = takeRequest();
    if (request !== undefined) app.interaction.focus(BigInt(request));
    const inputs = app.snapshot.inputEvents;
    const focus = app.interaction.snapshot.focusedNodeId;
    const target = preferred();
    const order = app.interaction.artifacts?.focusOrder ?? [];
    const previousVanished = typeof lastFocus === "bigint" && !order.includes(lastFocus);
    // Only the framework's generic choice is replaced: a dismissed dialog that restores its
    // invoker lands elsewhere and keeps that focus.
    if (
      target !== undefined &&
      focus !== lastFocus &&
      focus === (order[0] ?? null) &&
      focus !== BigInt(target) &&
      (inputs === lastInputs || previousVanished)
    ) {
      // A refusal (target not rendered, modal scope active) leaves focus where it is.
      app.interaction.focus(BigInt(target));
    }
    lastFocus = app.interaction.snapshot.focusedNodeId;
    lastInputs = inputs;
  };
  function check(): void {
    if (scheduled || disposed) return;
    // SyTUI refuses focus until the app is active and no publication marks that moment,
    // so the startup check waits a bounded time for the terminal to finish opening.
    if (app.snapshot.state === "new" || app.snapshot.state === "opening") {
      if (startupRetries-- > 0) setTimeout(check, STARTUP_RETRY_MS).unref();
      return;
    }
    scheduled = true;
    // Checks start from source notifications and action callbacks that own the render
    // queue; SyTUI refuses whenIdle from that async context. Waiting from the keeper's own
    // context is safe because no callback awaits the check.
    owner.runInAsyncScope(() => {
      void app.whenIdle().then(settle, () => {
        scheduled = false;
      });
    });
  }
  return {
    check,
    dispose(): void {
      disposed = true;
    },
  };
}
