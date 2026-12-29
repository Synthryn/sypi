import { run } from "@synthryn/sytui";
import { rawForLinear } from "./features/linear/support.ts";
import { queueThrough } from "./features/terminal-status/osc.ts";

/** SyTUI's `run`, with what SyPi ties to the terminal for as long as that app holds it. */
export function runAttached(...args: Parameters<typeof run>): ReturnType<typeof run> {
  const app = run(...args);
  queueThrough(app);
  // The published SyTUI's options have no `linear`.
  const restore = rawForLinear((args[1] as { readonly linear?: boolean })?.linear === true);
  const detach = (): void => {
    queueThrough(undefined);
    restore();
  };
  void app.waitUntilExit().then(detach, detach);
  return app;
}
