import { closeSync, constants, openSync, writeSync } from "node:fs";
import { safeWriter } from "./terminal-text.ts";

/**
 * Writes that never hold the process: on a terminal that has stopped reading, a write to stdout
 * blocks for good, out of reach of any key or signal. A handle opened this way fails instead.
 */
export const NON_BLOCKING = constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOCTTY;

/** Longest a write waits for a terminal that takes nothing. */
const WAIT_MS = 250;
const RETRY_MS = 10;

/** Writes `text` to a {@link NON_BLOCKING} handle; what a terminal that takes nothing leaves over is dropped. */
export function writeAvailable(fd: number, text: string): void {
  let rest = Buffer.from(text);
  let deadline = Date.now() + WAIT_MS;
  while (rest.length > 0 && Date.now() < deadline) {
    try {
      rest = rest.subarray(writeSync(fd, rest));
      deadline = Date.now() + WAIT_MS;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}

/** Writes to the controlling terminal. Throws where there is none. */
export function writeTerminal(text: string): void {
  // Windows has no such device.
  if (process.platform === "win32") return void writeSync(1, text);
  const tty = openSync("/dev/tty", NON_BLOCKING);
  try {
    writeAvailable(tty, text);
  } finally {
    closeSync(tty);
  }
}

/** A writer for what is said after the interface has closed, when nothing may hold the exit any more. */
const partingWriter = (stream: () => NodeJS.WriteStream): ((text: string) => void) =>
  safeWriter(() => {
    const target = stream();
    if (!target.isTTY || process.platform === "win32") return target;
    return {
      isTTY: true,
      write: (text: string): boolean => {
        try {
          writeTerminal(text);
        } catch {
          return target.write(text); // a terminal, but not the controlling one
        }
        return true;
      },
    };
  });

export const partingStdout = partingWriter(() => process.stdout);
export const partingStderr = partingWriter(() => process.stderr);
