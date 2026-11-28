import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/**
 * A stand-in formatter: tidies each file it is given (commas followed by a space, no trailing spaces,
 * one final newline) and appends its own arguments to `argv.log` beside it, so a test can see how it
 * was called. `fail` as the file's first line makes it exit 1 without touching the file; `hang` makes
 * it sleep until killed.
 */
const FORMATTER = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
fs.appendFileSync(path.join(__dirname, "argv.log"), JSON.stringify(process.argv.slice(2)) + "\\n");
const file = process.argv.filter((a) => !a.startsWith("-")).at(-1);
const text = fs.readFileSync(file, "utf8");
if (text.startsWith("fail")) { console.error("syntax error at line 1"); process.exit(1); }
if (text.startsWith("hang")) setTimeout(() => {}, 60000);
else fs.writeFileSync(file, text.replace(/,(?=\\S)/g, ", ").replace(/[ \\t]+$/gm, "").replace(/\\n*$/, "\\n"));
`;

export interface Workspace {
  readonly root: string;
  /** Writes a file (and its folders) under the workspace. */
  write(path: string, text: string): string;
  read(path: string): string;
  /** Installs the stand-in formatter as `<dir>/node_modules/.bin/<name>` (or `bin/<name>`). */
  install(name: string, dir?: string): string;
  /** The argument lists the stand-in was called with, oldest first. */
  calls(path: string): string[][];
  remove(): void;
}

export function makeWorkspace(): Workspace {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-auto-format-")));
  const write = (path: string, text: string) => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    return full;
  };
  return {
    root,
    write,
    read: (path) => readFileSync(join(root, path), "utf8"),
    install(name, dir = ".") {
      const bin = write(join(dir, "node_modules/.bin", name), FORMATTER);
      chmodSync(bin, 0o755);
      return bin;
    },
    calls(path) {
      try {
        return readFileSync(join(root, path, "argv.log"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as string[]);
      } catch {
        return [];
      }
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

export const UNTIDY = "const a = [1,2,3];  \nconst b = f(x,y);";
export const TIDY = "const a = [1, 2, 3];\nconst b = f(x, y);\n";
