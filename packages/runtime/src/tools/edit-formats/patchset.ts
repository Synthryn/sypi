import { type EditOptions, type EditOutcome, payloadLines, quoteLine, refuse } from "./lines.ts";
import { type Hunk, applyHunks } from "./patch.ts";

/** One file of a patch set: created with its whole text, changed by hunks, or removed. */
export type PatchSection =
  | { readonly op: "add"; readonly path: string; readonly content: string }
  | { readonly op: "update"; readonly path: string; readonly body: string }
  | { readonly op: "delete"; readonly path: string };

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const HEADER = /^\*\*\* (Add|Update|Delete) File: (.+)$/u;

const trimBlankEnds = (lines: string[]): string[] => {
  let end = lines.length;
  while (end > 0 && lines[end - 1]?.trim() === "") end--;
  return lines.slice(0, end);
};

/**
 * Splits a patch set into its files: `*** Begin Patch`, then per file a `*** Add File: path` (every
 * line `+text`), `*** Update File: path` (hunks) or `*** Delete File: path`, then `*** End Patch`.
 */
export function parsePatchSet(
  payload: string,
):
  | { readonly ok: true; readonly sections: PatchSection[] }
  | { readonly ok: false; readonly reason: string } {
  const lines = trimBlankEnds(payloadLines(payload));
  while (lines[0]?.trim() === "") lines.shift();
  if (lines[0]?.trim() !== BEGIN)
    return { ok: false, reason: `the patch must start with "${BEGIN}"` };
  if (lines.at(-1)?.trim() !== END)
    return { ok: false, reason: `the patch must end with "${END}"` };
  const sections: PatchSection[] = [];
  const seen = new Set<string>();
  let open: { op: "Add" | "Update" | "Delete"; path: string; body: string[] } | undefined;
  const close = (): string | undefined => {
    if (!open) return undefined;
    const { op, path, body } = open;
    open = undefined;
    const trimmed = trimBlankEnds(body);
    if (op === "Delete") {
      if (trimmed.length > 0) return `${path}: a deleted file takes no lines`;
      sections.push({ op: "delete", path });
    } else if (op === "Add") {
      const bad = trimmed.find((line) => line !== "" && !line.startsWith("+"));
      if (bad !== undefined)
        return `${path}: every line of an added file starts with "+": ${quoteLine(bad)}`;
      const text = trimmed.map((line) => line.slice(1)).join("\n");
      sections.push({ op: "add", path, content: trimmed.length === 0 ? "" : `${text}\n` });
    } else {
      if (trimmed.length === 0) return `${path}: an updated file needs at least one hunk`;
      sections.push({ op: "update", path, body: trimmed.join("\n") });
    }
    return undefined;
  };
  for (const line of lines.slice(1, -1)) {
    if (!line.startsWith("*** ")) {
      if (!open) return { ok: false, reason: `text outside a file section: ${quoteLine(line)}` };
      open.body.push(line);
      continue;
    }
    if (line === "*** End of File" && open) continue;
    const failed = close();
    if (failed) return { ok: false, reason: failed };
    const header = HEADER.exec(line);
    if (!header) return { ok: false, reason: `unrecognised patch line: ${quoteLine(line)}` };
    const path = (header[2] as string).trim();
    if (path === "" || path.startsWith("@"))
      return { ok: false, reason: `not a file path in a patch: ${quoteLine(path)}` };
    if (seen.has(path))
      return { ok: false, reason: `${path} appears twice; put its changes in one section` };
    seen.add(path);
    open = { op: header[1] as "Add" | "Update" | "Delete", path, body: [] };
  }
  const failed = close();
  if (failed) return { ok: false, reason: failed };
  return sections.length === 0
    ? { ok: false, reason: "the patch names no files" }
    : { ok: true, sections };
}

/** Hunks of an updated file: `@@` lines separate them; lines start with ' ' (context), '-' or '+'. */
function parseBody(body: string): Hunk[] | string {
  const hunks: Hunk[] = [];
  let open: Hunk | undefined;
  for (const raw of payloadLines(body)) {
    if (raw.startsWith("@@")) {
      open = { before: [], after: [], ops: [] };
      hunks.push(open);
      continue;
    }
    if (!open) {
      open = { before: [], after: [], ops: [] };
      hunks.push(open);
    }
    const line = raw.slice(1);
    if (raw.startsWith("+")) {
      open.after.push(line);
      open.ops.push("+");
    } else if (raw.startsWith("-")) {
      open.before.push(line);
      open.ops.push("-");
    } else if (raw.startsWith(" ")) {
      open.before.push(line);
      open.after.push(line);
      open.ops.push(" ");
    } else if (raw === "") {
      // A blank context line whose leading space was trimmed in transit.
      open.before.push("");
      open.after.push("");
      open.ops.push(" ");
    } else return `hunk line must start with ' ', '+' or '-': ${quoteLine(raw)}`;
  }
  return hunks.filter((hunk) => hunk.before.length + hunk.after.length > 0);
}

/** Applies the hunks of one updated file; each is found by its content, which must match exactly one place. */
export function applyPatchSetBody(text: string, body: string, options: EditOptions): EditOutcome {
  const hunks = parseBody(body);
  if (typeof hunks === "string") return refuse(hunks);
  return hunks.length === 0 ? refuse("no hunks found") : applyHunks(text, hunks, options);
}
