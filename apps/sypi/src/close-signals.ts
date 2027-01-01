import { closeSync, constants, openSync, writeSync } from "node:fs";
import { exitFatal } from "./describe-fatal.ts";

const CLOSING_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;
const FAILURES = ["uncaughtException", "unhandledRejection"] as const;
let received: NodeJS.Signals | undefined;
let failure: { readonly error: unknown } | undefined;
let ownsTerminal = false;

/** Longest the exit waits for the runtime connection to close. */
export const CLOSE_GRACE_MS = 500;

/** Longest a closing signal or failure waits for the app to restore the terminal before the process ends anyway. */
const FORCED_EXIT_MS = 1_000;

// SyTUI has no synchronous restore. Synchronized output, Kitty keyboard, paste, mouse, colours, alternate screen, cursor.
const RESTORE =
  "\x1b[?2026l\x1b[<u\x1b[?2004l\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[0m\x1b[?1049l\x1b[?25h";

/** Longest the restore waits for room in a terminal that reads slowly. */
const RESTORE_WAIT_MS = 250;

/**
 * Writes to the terminal through a handle of its own that never blocks: on a terminal that has stopped
 * reading, a write to stdout would hold the process for good, out of reach of any further signal.
 */
function writeWithoutBlocking(text: string): void {
  // Windows has no such device.
  if (process.platform === "win32") return void writeSync(1, text);
  const tty = openSync("/dev/tty", constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  try {
    const deadline = Date.now() + RESTORE_WAIT_MS;
    let rest = Buffer.from(text);
    while (rest.length > 0 && Date.now() < deadline) {
      try {
        rest = rest.subarray(writeSync(tty, rest));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  } finally {
    closeSync(tty);
  }
}

/** Restores a terminal the app did not get to restore itself. */
function restoreNow(): void {
  if (!ownsTerminal || !process.stdout.isTTY) return;
  ownsTerminal = false;
  try {
    writeWithoutBlocking(RESTORE);
  } catch {
    // The terminal is gone.
  }
}

/** Ends the process by the signal's default action, so the exit status says which one it was. */
function die(signal: NodeJS.Signals): void {
  restoreNow();
  for (const each of CLOSING_SIGNALS) process.removeListener(each, listener);
  process.kill(process.pid, signal);
}

let close: () => void = () => undefined;

function listener(signal: NodeJS.Signals): void {
  // A second signal, or a teardown stuck on a terminal that is gone, must not keep the process.
  if (received !== undefined) return die(signal);
  received = signal;
  setTimeout(() => die(signal), FORCED_EXIT_MS).unref();
  close();
}

/** Only the first failure is kept: the ones after it are usually its consequences. */
function onFailure(error: unknown): void {
  if (failure !== undefined) return;
  failure = { error };
  const end = (): never => {
    restoreNow();
    return exitFatal(error);
  };
  setTimeout(end, FORCED_EXIT_MS).unref();
  try {
    close();
  } catch {
    end();
  }
}

/** SyTUI's own interrupt handling is off (Ctrl+C is a key the composer answers), so these signals and uncaught errors close the app here, for the life of the process. */
export function closeOnSignals(onClose: () => void): void {
  close = onClose;
  ownsTerminal = true;
  for (const signal of CLOSING_SIGNALS) process.on(signal, listener);
  for (const event of FAILURES) process.on(event, onFailure);
}

/** The app gave the terminal back; throws the uncaught error that closed it, if one did. */
export function terminalReleased(): void {
  ownsTerminal = false;
  if (failure !== undefined) throw failure.error;
}

/** Ends the process once the terminal is restored; a closing signal is re-raised so the exit status says so. */
export function endProcess(): void {
  if (failure !== undefined) exitFatal(failure.error);
  if (received === undefined) process.exit();
  die(received);
}
