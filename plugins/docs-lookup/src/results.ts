import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Loaded, Target } from "./library.ts";
import type { Hit, Section } from "./sections.ts";

type Json = PluginHostJson;
/** A frame holds 64 KiB; the result stays well under. */
const FRAME_BUDGET = 56_000;

export const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
const size = (chars: number) =>
  chars < 1000 ? `${chars} chars` : `${(chars / 1000).toFixed(1)}k chars`;

const ORIGIN: Record<Loaded["origin"], string> = {
  local: "local files",
  registry: "registry",
  cache: "registry (cached)",
};
/** The line that names a package: `zod 3.22.4 (npm)`. */
export const named = (target: Target, version: string) =>
  `${target.name}${version === "" ? "" : ` ${version}`} (${target.ecosystem})`;

interface Shape {
  type: string;
  summary: string;
  count: number;
  truncated: boolean;
  text: string;
  columns: string[];
  rows: string[][];
  meta: { key: string; value: string }[];
  notes: string[];
}
const shaped = (shape: Partial<Shape> & Pick<Shape, "type" | "summary">): Record<string, Json> => {
  const out: Shape = {
    count: 0,
    truncated: false,
    text: "",
    columns: [],
    rows: [],
    meta: [],
    notes: [],
    ...shape,
  };
  out.summary = clip(out.summary, 500);
  out.notes = out.notes.slice(0, 10).map((note) => clip(note, 300));
  out.meta = out.meta.slice(0, 12);
  // JSON escaping can multiply a text; shrink it until the result fits one frame.
  while (Buffer.byteLength(JSON.stringify(out)) > FRAME_BUDGET && out.text.length > 0) {
    out.text = out.text.slice(0, Math.floor(out.text.length / 2));
    out.truncated = true;
  }
  return out as unknown as Record<string, Json>;
};

const facts = (loaded: Loaded) => [
  { key: "Package", value: clip(named(loaded.target, loaded.version), 300) },
  { key: "Source", value: ORIGIN[loaded.origin] },
  ...loaded.docs
    .slice(0, 8)
    .map((doc) => ({ key: clip(doc.label, 60), value: clip(doc.origin, 300) })),
];

/** The workspace's dependencies, with what is installed. */
export function dependencyList(targets: readonly Target[], total: number, config: Configuration) {
  return shaped({
    type: "docs-dependencies",
    summary: `${total} dependenc${total === 1 ? "y" : "ies"} in the workspace manifests${total > targets.length ? `, ${targets.length} shown` : ""}`,
    count: total,
    truncated: total > targets.length,
    columns: ["Package", "Registry", "Declared", "Installed", "Docs"],
    rows: targets
      .slice(0, 50)
      .map((target) => [
        clip(target.name, 100),
        target.ecosystem,
        clip(target.declared || "-", 60),
        target.installed?.version ?? "-",
        target.installed?.dir === undefined ? "registry" : "local",
      ]),
    notes:
      total > targets.length
        ? [
            `${total - targets.length} more not shown (setting depsShown is ${config.depsShown}); name a package to resolve it.`,
          ]
        : [],
  });
}

/** One package: its exact version and where its documentation is. */
export function resolved(target: Target, loaded: Loaded | undefined) {
  const local = target.installed?.dir !== undefined;
  return shaped({
    type: "docs-package",
    summary: `${named(target, target.version)}: ${
      local
        ? "installed, documentation in local files"
        : target.installed
          ? "installed without documentation files"
          : "not installed, documentation from the registry"
    }`,
    count: loaded?.sections.length ?? 0,
    meta: [
      { key: "Package", value: clip(target.name, 300) },
      { key: "Registry", value: target.ecosystem },
      { key: "Version", value: target.version === "" ? "newest release" : target.version },
      ...(target.declared === ""
        ? []
        : [{ key: "Declared", value: clip(`${target.declared} in ${target.manifest}`, 300) }]),
      ...(target.installed?.dir === undefined
        ? []
        : [{ key: "Installed at", value: clip(target.installed.dir, 300) }]),
      ...(loaded ? facts(loaded).slice(1) : []),
    ],
    notes: loaded?.notes.slice() ?? [],
  });
}

/** The sections that answer a query, best first. */
export function searchResult(loaded: Loaded, query: string, hits: readonly Hit[], limit: number) {
  const shown = hits.slice(0, limit);
  return shaped({
    type: "docs-search",
    summary:
      hits.length === 0
        ? `No section of ${named(loaded.target, loaded.version)} matches “${clip(query, 80)}”.`
        : `${hits.length} section${hits.length === 1 ? "" : "s"} of ${named(loaded.target, loaded.version)} match “${clip(query, 80)}”${hits.length > shown.length ? `, best ${shown.length} shown` : ""}`,
    count: hits.length,
    truncated: hits.length > shown.length,
    columns: ["Section", "Title", "Snippet"],
    rows: shown.map((hit) => [
      clip(hit.section.id, 100),
      clip(hit.section.title, 100),
      clip(hit.snippet, 300),
    ]),
    meta: facts(loaded),
    notes: [
      ...(hits.length > 0
        ? ["Read one with docs.read {package, section}."]
        : [
            `Sections: ${loaded.sections
              .slice(0, 8)
              .map((s) => s.id)
              .join(", ")}.`,
          ]),
      ...loaded.notes,
    ],
  });
}

/** The package's sections, as an outline. */
export function outline(loaded: Loaded, config: Configuration) {
  const shown = loaded.sections.slice(0, config.sectionsShown);
  return shaped({
    type: "docs-outline",
    summary: `${named(loaded.target, loaded.version)}: ${loaded.sections.length} section${loaded.sections.length === 1 ? "" : "s"}`,
    count: loaded.sections.length,
    truncated: loaded.sections.length > shown.length,
    columns: ["Section", "Title", "Size"],
    rows: shown.map((s) => [clip(s.id, 100), clip(s.title, 100), size(s.text.length)]),
    meta: facts(loaded),
    notes: [
      "Read one with docs.read {package, section}.",
      ...(loaded.sections.length > shown.length
        ? [
            `${loaded.sections.length - shown.length} more not shown (setting sectionsShown); docs.search finds them.`,
          ]
        : []),
      ...loaded.notes,
    ],
  });
}

/** Where a slice of `text` that starts at `from` ends: `chars` on, pulled back to a line break when one is near. */
export function sliceEnd(text: string, from: number, chars: number): number {
  const end = Math.min(text.length, from + chars);
  if (end >= text.length) return end;
  const cut = text.lastIndexOf("\n", end);
  return cut > from + chars * 0.7 ? cut + 1 : end;
}

/** A slice of one section. */
export function sectionResult(
  loaded: Loaded,
  section: Section,
  from: number,
  config: Configuration,
) {
  const start = Math.min(Math.max(0, from), section.text.length);
  const end = sliceEnd(section.text, start, config.readChars);
  return shaped({
    type: "docs-section",
    summary: `${named(loaded.target, loaded.version)} · ${section.id}${end < section.text.length || start > 0 ? ` · chars ${start}–${end} of ${section.text.length}` : ""}`,
    count: section.text.length,
    truncated: end < section.text.length,
    text: section.text.slice(start, end),
    meta: [
      ...facts(loaded).slice(0, 2),
      { key: "Section", value: clip(section.title, 300) },
      { key: section.doc.label, value: clip(section.doc.origin, 300) },
    ],
    notes: [
      ...(end < section.text.length
        ? [`Continues: docs.read again with section ${section.id} and from ${end}.`]
        : []),
      ...(section.doc.truncated
        ? [
            "This page was cut at the destination's response cap; raise “Response cap” on its destination (up to 48 KB) for the rest.",
          ]
        : []),
      ...loaded.notes.filter((note) => !note.includes("response cap")),
    ],
  });
}

/** Several sections match a name: say which. */
export function ambiguous(name: string, candidates: readonly Section[]): string {
  return candidates.length === 0
    ? `No section matches “${name}”. Use docs.search to find one, or docs.read without a section for the outline.`
    : `“${name}” matches ${candidates.length} sections: ${candidates
        .slice(0, 8)
        .map((s) => s.id)
        .join(", ")}${candidates.length > 8 ? ", …" : ""}. Give one id.`;
}
