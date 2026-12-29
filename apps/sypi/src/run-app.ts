import { run } from "@synthryn/sytui";
import { queueThrough } from "./features/terminal-status/osc.ts";

const detach = (): void => queueThrough(undefined);

/** SyTUI's `run`, with what SyPi ties to the terminal for as long as that app holds it. */
export function runAttached(...args: Parameters<typeof run>): ReturnType<typeof run> {
  const app = run(...args);
  queueThrough(app);
  void app.waitUntilExit().then(detach, detach);
  return app;
}
