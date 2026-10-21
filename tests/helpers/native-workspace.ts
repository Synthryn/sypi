import type { testRender } from "@sytui/testing";

/** Wait for an observable workspace state after its native render has settled. */
export async function waitForNativeWorkspace(
  workspace: { readonly source: { subscribe(listener: () => void): () => void } },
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
      5_000,
    );
    unsubscribe = workspace.source.subscribe(check);
    check();
  });
}
