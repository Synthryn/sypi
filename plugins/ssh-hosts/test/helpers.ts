import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Host } from "../src/hosts.ts";
import { DEFAULT_SETTINGS, type Settings } from "../src/state.ts";

export const scratch = (name: string) =>
  realpathSync(mkdtempSync(join(realpathSync(tmpdir()), `sypi-ssh-${name}-`)));

/**
 * A stand-in for `ssh`: records its argv (one block per call) and then runs the remote command
 * locally with `sh -c`, so ssh.read/ssh.ls are exercised against a real shell. A destination named
 * `down` fails the way an unreachable host does.
 */
export function fakeSsh(directory: string): {
  path: string;
  calls(): string[][];
  /** The SSH_AUTH_SOCK each call ran with ("" when it had none). */
  sockets(): string[];
} {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "ssh");
  writeFileSync(
    path,
    `#!/bin/sh
dir=$(dirname "$0")
g=""; for a in "$@"; do [ "$a" = -G ] && g=1; last="$a"; done
if [ -n "$g" ]; then printf 'hostname %s\\nuser tester\\nport 22\\n' "$last"; exit 0; fi
{ for a in "$@"; do printf '%s\\n' "$a"; done; echo '--end--'; } >> "$dir/argv.log"
printf '%s\\n' "$SSH_AUTH_SOCK" >> "$dir/sock.log"
dest=""; last=""
for a in "$@"; do dest="$last"; last="$a"; done
if [ "$dest" = down ]; then echo "ssh: connect to host down port 22: Connection refused" >&2; exit 255; fi
exec sh -c "$last"
`,
  );
  chmodSync(path, 0o755);
  const lines = (file: string, separator: string) => {
    try {
      return readFileSync(join(directory, file), "utf8").split(separator);
    } catch {
      return [];
    }
  };
  return {
    path,
    calls: () =>
      lines("argv.log", "--end--\n")
        .filter((block) => block !== "")
        .map((block) => block.split("\n").slice(0, -1)),
    sockets: () => lines("sock.log", "\n").slice(0, -1),
  };
}

export const settings = (overrides: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  ...overrides,
});
export const host = (alias: string, overrides: Partial<Host> = {}): Host => ({
  alias,
  source: "config",
  destination: alias,
  port: null,
  target: alias,
  ...overrides,
});
