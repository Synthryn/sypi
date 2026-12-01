import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type ModelKind = "whisper" | "piper";

export interface ModelFile {
  readonly path: string;
  readonly name: string;
  readonly megabytes: number;
}

/** The usual places people keep speech models; `~` is the home folder. Nothing is ever fetched. */
const FOLDERS: Readonly<Record<ModelKind, readonly string[]>> = {
  whisper: [
    "~/.cache/whisper",
    "~/.cache/whisper.cpp",
    "~/.local/share/whisper",
    "~/.local/share/whisper.cpp",
    "~/whisper.cpp/models",
    "~/models",
    "/opt/homebrew/share/whisper-cpp",
    "/opt/homebrew/share/whisper.cpp/models",
    "/usr/local/share/whisper-cpp",
    "/usr/local/share/whisper.cpp/models",
    "/usr/share/whisper.cpp/models",
  ],
  piper: [
    "~/.local/share/piper",
    "~/.local/share/piper-voices",
    "~/.cache/piper",
    "~/piper",
    "~/models",
    "/opt/homebrew/share/piper",
    "/usr/local/share/piper",
    "/usr/share/piper-voices",
  ],
};
const FILE: Readonly<Record<ModelKind, RegExp>> = {
  whisper: /^ggml-[\w.-]+\.bin$/u,
  piper: /\.onnx$/u,
};
// Smaller first-pick order for dictation: good accuracy for the time it takes.
const PREFERRED = ["base", "small", "tiny", "medium", "large"];
const DEPTH = 3;
const LIMIT = 100;

export const expandHome = (path: string, home: string = homedir()): string =>
  path.startsWith("~/") ? join(home, path.slice(2)) : path;

function scan(folder: string, pattern: RegExp, depth: number, found: ModelFile[]): void {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (found.length >= LIMIT) return;
    const path = join(folder, entry.name);
    if (entry.isDirectory() && depth > 1) scan(path, pattern, depth - 1, found);
    else if ((entry.isFile() || entry.isSymbolicLink()) && pattern.test(entry.name)) {
      try {
        const size = statSync(path).size;
        if (size > 0) found.push({ path, name: entry.name, megabytes: Math.round(size / 1e6) });
      } catch {
        // A broken link is not a model.
      }
    }
  }
}

const rank = (file: ModelFile): number => {
  const at = PREFERRED.findIndex((word) => file.name.includes(word));
  return at < 0 ? PREFERRED.length : at;
};

/** Model files in the usual folders plus `extra`, best-first for whisper, by name for piper; each file once. */
export function discoverModels(
  kind: ModelKind,
  extra: string | undefined,
  home: string = homedir(),
  folders: readonly string[] = FOLDERS[kind],
): ModelFile[] {
  const found: ModelFile[] = [];
  for (const folder of [...(extra === undefined ? [] : [extra]), ...folders])
    scan(expandHome(folder, home), FILE[kind], DEPTH, found);
  const unique = [...new Map(found.map((file) => [file.path, file])).values()];
  return kind === "whisper"
    ? unique.toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    : unique.toSorted((a, b) => a.name.localeCompare(b.name));
}
