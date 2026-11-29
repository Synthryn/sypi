import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A stand-in speech engine: a script that logs its arguments, pid and stdin to a file and then
 * "speaks" for `seconds` seconds. `exit` makes it fail instead.
 */
export function fakeEngine(name = "say", options: { seconds?: number; exit?: number } = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "sypi-voice-")));
  const log = join(directory, "log");
  const path = join(directory, name);
  writeFileSync(log, "");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      // Listing voices is not speaking: answer and leave the log alone.
      `if [ "$1" = "-v" ] && [ "$2" = "?" ]; then echo "Zoe                 en_US    # Hello."; exit 0; fi`,
      `echo "PID $$" >> '${log}'`,
      `echo "ARGS $*" >> '${log}'`,
      // One write after stdin is read: a half-written "STDIN " line would swallow the next process's PID line.
      `printf 'STDIN %s\n' "$(cat)" >> '${log}'`,
      options.exit === undefined
        ? `exec sleep ${options.seconds ?? 30}`
        : `echo 'boom' >&2; exit ${options.exit}`,
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return {
    directory,
    path,
    /** Every logged line, in order. */
    lines: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    pids: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .flatMap((line) => (line.startsWith("PID ") ? [Number(line.slice(4))] : [])),
    remove: () => rmSync(directory, { recursive: true, force: true }),
  };
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Polls until `check` holds; the speech processes are real, so timing is too. */
export async function until(check: () => boolean, what: string, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
