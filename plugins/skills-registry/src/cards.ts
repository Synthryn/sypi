import { diffLines } from "./diff.ts";
import type { PackageFile, SkillPackage } from "./skill.ts";
import type { Entry } from "./store.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number; live?: true }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** What a button does; the panel keeps one per button it drew. */
export type Act =
  | { kind: "review"; hit: number }
  | { kind: "update"; name: string }
  | { kind: "ask-remove"; name: string }
  | { kind: "accept"; review: string }
  | { kind: "cancel"; review: string }
  | { kind: "details"; index: number }
  | { kind: "close-details" }
  | { kind: "market-install" };

/** The interaction kinds a tree uses: the host requires a view to name exactly these. */
export const kindsOf = (node: Node, into = new Set<Node["kind"]>()): Node["kind"][] => {
  into.add(node.kind);
  if (node.kind === "group") for (const child of node.children) kindsOf(child, into);
  return [...into];
};

export interface Hit {
  readonly pkg: SkillPackage;
  /** `host/path` or folder it was found in. */
  readonly source: string;
  readonly origin: string;
  readonly commit?: string;
  readonly state: "new" | "installed" | "update" | "unmanaged";
}
export interface Review {
  readonly kind: "install" | "update" | "remove" | "create";
  readonly name: string;
  readonly pkg?: SkillPackage;
  readonly source: string;
  readonly origin?: string;
  readonly commit?: string;
  /** The files being replaced (update) or removed. */
  readonly before?: readonly PackageFile[];
  readonly beforeDigest?: string;
}

const text = (nodeId: string, value: string): Node => ({ kind: "text", nodeId, text: value });
export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const kib = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);
const short = (digest: string) => digest.slice(0, 19);
const FILE_LINES = 20;
const PREVIEW_LINES = 14;
const DIFF_CHARS = 6000;

const REVIEW_VERB = {
  install: "installing",
  update: "updating",
  remove: "removing",
  create: "saving",
} as const;

export const ACTION_LABEL: Record<Review["kind"], string> = {
  install: "Install",
  update: "Update",
  remove: "Remove",
  create: "Save skill",
};

function fileList(files: readonly PackageFile[]): string {
  const rows = files.slice(0, FILE_LINES).map((file) => `${file.path}  ${kib(file.bytes.length)}`);
  const more = files.length - rows.length;
  return [...rows, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
}

function preview(file: PackageFile | undefined): string {
  if (!file) return "(no SKILL.md)";
  const lines = file.bytes.toString("utf8").split("\n");
  const shown = lines
    .slice(0, PREVIEW_LINES)
    .map((line) => (line.length > 160 ? `${line.slice(0, 159)}…` : line));
  return [
    ...shown,
    ...(lines.length > shown.length ? [`… ${lines.length - shown.length} more lines`] : []),
  ].join("\n");
}

/** A readable diff of two versions of a package: changed, added and removed files. */
export function changes(before: readonly PackageFile[], after: readonly PackageFile[]): string {
  const old = new Map(before.map((file) => [file.path, file.bytes.toString("utf8")]));
  const next = new Map(after.map((file) => [file.path, file.bytes.toString("utf8")]));
  const paths = [...new Set([...old.keys(), ...next.keys()])].toSorted();
  const out: string[] = [];
  for (const path of paths) {
    const a = old.get(path);
    const b = next.get(path);
    if (a === b) continue;
    if (a === undefined) out.push(`added ${path}`);
    else if (b === undefined) out.push(`removed ${path}`);
    else out.push(`changed ${path}`, diffLines(a, b));
  }
  const joined = out.join("\n");
  return joined === ""
    ? "No file changed."
    : joined.length > DIFF_CHARS
      ? `${joined.slice(0, DIFF_CHARS)}\n… more changes not shown`
      : joined;
}

/** The sheet the user reads before anything is written or deleted. */
export function reviewCard(id: string, review: Review, acts: Map<string, Act>): Node {
  const pkg = review.pkg;
  const meta = [
    review.kind === "remove"
      ? "⚠ Deletes this skill folder and its files"
      : `● Review before ${REVIEW_VERB[review.kind]}`,
    `From ${review.source}${review.commit ? `  commit ${review.commit.slice(0, 10)}` : ""}`,
    ...(pkg ? [`${pkg.files.length} files, ${kib(pkg.bytes)}  ${short(pkg.digest)}`] : []),
    ...(review.beforeDigest ? [`Replaces ${short(review.beforeDigest)}`] : []),
    ...(pkg ? [clip(pkg.description, 300)] : []),
  ].join("\n");
  const files = review.kind === "remove" ? (review.before ?? []) : (pkg?.files ?? []);
  acts.set(`${id}-accept`, { kind: "accept", review: id });
  acts.set(`${id}-cancel`, { kind: "cancel", review: id });
  const buttons: Node[] = [
    {
      kind: "button",
      nodeId: `${id}-accept`,
      label: `${ACTION_LABEL[review.kind]} ${review.name}`,
    },
    { kind: "button", nodeId: `${id}-cancel`, label: "Cancel" },
  ];
  const children: Node[] = [
    text(`${id}-meta`, meta),
    ...buttons,
    {
      kind: "group",
      nodeId: `${id}-files`,
      label: review.kind === "remove" ? "Files removed" : "Files",
      children: [text(`${id}-files-list`, fileList(files))],
    },
  ];
  if (review.kind !== "remove")
    children.push({
      kind: "group",
      nodeId: `${id}-skill`,
      label: "SKILL.md",
      children: [
        text(`${id}-skill-text`, preview(pkg?.files.find((file) => file.path === "SKILL.md"))),
      ],
    });
  if (review.before && review.pkg && review.kind === "update")
    children.push({
      kind: "group",
      nodeId: `${id}-diff`,
      label: "Changes",
      children: [text(`${id}-diff-text`, changes(review.before, review.pkg.files))],
    });
  return {
    kind: "group",
    nodeId: id,
    label: `${ACTION_LABEL[review.kind]} ${review.name}`,
    children,
  };
}

const STATE_LINE = {
  new: "Not installed",
  installed: "✓ Installed and up to date",
  update: "● Newer version available",
  unmanaged: "⚠ Conflict: a folder with this name exists and was not installed here",
} as const;

/** A search result or a skill a source offers. */
export function hitCard(index: number, hit: Hit, acts: Map<string, Act>): Node {
  const id = `hit-${index}`;
  const children: Node[] = [
    text(
      `${id}-text`,
      [
        STATE_LINE[hit.state],
        clip(hit.pkg.description, 300),
        `${hit.source}  ${hit.pkg.files.length} files, ${kib(hit.pkg.bytes)}`,
      ].join("\n"),
    ),
  ];
  if (hit.state === "new" || hit.state === "update") {
    acts.set(`${id}-review`, { kind: "review", hit: index });
    children.push({
      kind: "button",
      nodeId: `${id}-review`,
      label: hit.state === "new" ? "Review and install" : "Review update",
    });
  }
  return { kind: "group", nodeId: id, label: hit.pkg.name, children };
}

/** One installed skill with its provenance and what can be done to it. */
export function installedCard(index: number, entry: Entry, acts: Map<string, Act>): Node {
  const id = `inst-${index}`;
  const record = entry.record;
  const children: Node[] = [
    text(
      `${id}-text`,
      [
        record ? `✓ Installed from ${record.source}` : "Added by hand, not managed here",
        clip(entry.description, 300),
        `${entry.files} files, ${kib(entry.bytes)}  ${short(entry.digest)}`,
      ].join("\n"),
    ),
  ];
  if (record) {
    acts.set(`${id}-update`, { kind: "update", name: entry.name });
    acts.set(`${id}-remove`, { kind: "ask-remove", name: entry.name });
    children.push(
      ...(record.origin
        ? [{ kind: "button" as const, nodeId: `${id}-update`, label: "Check for update" }]
        : []),
      { kind: "button", nodeId: `${id}-remove`, label: "Remove" },
    );
  }
  return { kind: "group", nodeId: id, label: entry.name, children };
}
