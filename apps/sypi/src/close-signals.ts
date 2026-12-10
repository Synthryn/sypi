const CLOSING_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
let received: NodeJS.Signals | undefined;

/** Longest the exit waits for the runtime connection to close. */
export const CLOSE_GRACE_MS = 500;

/** Longest a closing signal waits for the app to restore the terminal before the process ends anyway. */
const SIGNAL_EXIT_MS = 1_000;

/** Ends the process by the signal's default action, so the exit status says which one it was. */
function die(signal: NodeJS.Signals): void {
  for (const each of CLOSING_SIGNALS) process.removeListener(each, listener);
  process.kill(process.pid, signal);
}

let close: () => void = () => undefined;

function listener(signal: NodeJS.Signals): void {
  // A second signal, or a teardown stuck on a terminal that is gone, must not keep the process.
  if (received !== undefined) return die(signal);
  received = signal;
  setTimeout(() => die(signal), SIGNAL_EXIT_MS).unref();
  close();
}

/** SyTUI's own interrupt handling is off (Ctrl+C is a key the composer answers), so these signals close the app here, for the life of the process. */
export function closeOnSignals(onClose: () => void): void {
  close = onClose;
  for (const signal of CLOSING_SIGNALS) process.on(signal, listener);
}

/** Ends the process once the terminal is restored; a closing signal is re-raised so the exit status says so. */
export const endProcess = (): void => (received === undefined ? process.exit() : die(received));
