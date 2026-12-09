const CLOSING_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
let received: NodeJS.Signals | undefined;

/** Longest the exit waits for the runtime connection to close. */
export const CLOSE_GRACE_MS = 500;

/** SyTUI's own interrupt handling is off (Ctrl+C is a key the composer answers), so these signals close the app here, for the life of the process. */
export function closeOnSignals(close: () => void): void {
  const listener = (signal: NodeJS.Signals): void => {
    received ??= signal;
    close();
  };
  for (const signal of CLOSING_SIGNALS) process.on(signal, listener);
}

/** Ends the process once the terminal is restored; a closing signal is re-raised so the exit status says so. */
export const endProcess = (): void =>
  received === undefined ? process.exit() : void process.kill(process.pid, received);
