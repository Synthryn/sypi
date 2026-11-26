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
export function fakeSsh(directory: string): { path: string; calls(): string[][] } {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "ssh");
  writeFileSync(
    path,
    `#!/bin/sh
dir=$(dirname "$0")
{ for a in "$@"; do printf '%s\\n' "$a"; done; echo '--end--'; } >> "$dir/argv.log"
dest=""; last=""
for a in "$@"; do dest="$last"; last="$a"; done
if [ "$dest" = down ]; then echo "ssh: connect to host down port 22: Connection refused" >&2; exit 255; fi
exec sh -c "$last"
`,
  );
  chmodSync(path, 0o755);
  return {
    path,
    calls: () => {
      try {
        return readFileSync(join(directory, "argv.log"), "utf8")
          .split("--end--\n")
          .filter((block) => block !== "")
          .map((block) => block.split("\n").slice(0, -1));
      } catch {
        return [];
      }
    },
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
