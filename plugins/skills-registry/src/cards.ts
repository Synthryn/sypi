import type { PackageFile, SkillPackage } from "./skill.ts";
import type { Entry } from "./store.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; approves?: true }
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

export const text = (nodeId: string, value: string): Node => ({
  kind: "text",
  nodeId,
  text: value,
});
export const kib = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
export const short = (digest: string) => digest.slice(0, 19);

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
        clipLine(hit.pkg.description, 300),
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
        clipLine(entry.description, 300),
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
