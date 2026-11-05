import type { ComponentTestRenderer, testRender } from "@sytui/testing";

/** Wait for an observable workspace state after its native render has settled. */
export async function waitForNativeWorkspace(
  workspace: { subscribe(listener: () => void): () => void },
  renderer: ReturnType<typeof testRender>,
  ready: () => boolean,
  description: string,
): Promise<void> {
  if (ready()) return;
  await new Promise<void>((resolve, reject) => {
    let checking = false;
    let checkAgain = false;
    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(poll);
      unsubscribe?.();
      if (error) reject(error);
      else resolve();
    };
    const check = (): void => {
      if (settled) return;
      if (checking) {
        checkAgain = true;
        return;
      }
      checking = true;
      checkAgain = false;
      void renderer.user.idle().then(
        (idle) => {
          checking = false;
          if (!idle.ok) {
            finish(new Error(`native renderer idle failed: ${idle.error.received.join(", ")}`));
          } else if (ready()) {
            finish();
          }
          if (checkAgain) check();
          return null;
        },
        (cause: unknown) => {
          checking = false;
          finish(cause instanceof Error ? cause : new Error(String(cause)));
          return null;
        },
      );
    };
    const timeout = setTimeout(
      () => finish(new Error(`${description} did not occur\n${renderer.screen.captureText()}`)),
      30_000,
    );
    // The mounted React root renders onboarding and overlays the workspace source never signals.
    const poll = setInterval(check, 50);
    unsubscribe = workspace.subscribe(check);
    check();
  });
}

/** Returning-user fixtures explicitly skip optional setup without changing their contracts. */
export async function enterNativeWorkspace(
  workspace: { subscribe(listener: () => void): () => void },
  renderer: ComponentTestRenderer<number>,
): Promise<void> {
  try {
    const idle = await renderer.user.idle();
    if (!idle.ok) throw new Error("Native first-run render failed");
    if (!renderer.screen.captureText().includes("Welcome to SyPi")) return;
    // The button's handler registers after the render that mounts it; retry until it has.
    let skipped = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Jump right in" }),
    );
    for (let attempt = 0; !skipped.ok && attempt < 20; attempt++) {
      if (skipped.error.code !== "component-test-interaction-failed") break;
      await renderer.user.idle();
      skipped = await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name: "Jump right in" }),
      );
    }
    if (!skipped.ok)
      throw new Error(`Native first-run skip failed: ${JSON.stringify(skipped.error)}`);
    await waitForNativeWorkspace(
      workspace,
      renderer,
      () => !renderer.screen.captureText().includes("Welcome to SyPi"),
      "first-run skip",
    );
  } catch (error) {
    renderer.dispose();
    throw error;
  }
}
