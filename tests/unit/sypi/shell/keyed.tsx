import { EventEmitter } from "node:events";
import type { ReactElement } from "react";
import { run, type RunOptions } from "@synthryn/sytui";

/**
 * Runs `element` behind a scripted terminal with a real keymap, which the SyTUI test harness does
 * not take: `send` writes the bytes a terminal would.
 */
export async function runKeyed(
  element: ReactElement,
  options: Pick<RunOptions, "keymap" | "tailwind">,
  size: { readonly columns: number; readonly rows: number },
) {
  const stream = <T extends object>(extra: T) =>
    Object.assign(new EventEmitter(), { isTTY: true, ...size, ...extra });
  const input = stream({
    isRaw: false,
    setRawMode() {
      return this;
    },
    pause() {
      return this;
    },
    resume() {
      return this;
    },
  });
  const output = stream({
    write(..._written: unknown[]) {
      const done = _written.findLast((argument) => typeof argument === "function");
      if (typeof done === "function") done();
      return true;
    },
  });
  const app = run(element, {
    ...options,
    advanced: {
      input,
      output,
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        noColor: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
  });
  const settle = async (): Promise<void> => {
    // The input is decoded on a later turn of the event loop.
    await new Promise((resolve) => setImmediate(resolve));
    await app.whenIdle();
  };
  await settle();
  return {
    async send(bytes: string): Promise<void> {
      input.emit("data", bytes);
      await settle();
    },
    async stop(): Promise<void> {
      app.exit();
      await app.waitUntilExit();
    },
  };
}
