import type { Configuration } from "./config.ts";
import type { Report } from "./links.ts";
import type { Heading } from "./markdown.ts";
import { intent, payload, tableNode, type Drawn, type Node, type Tone } from "./nodes.ts";
import type { Page, PageLink } from "./reader.ts";
import { clip } from "@synthryn/sypi/sdk/host";

export const FILTER_BYTES = 128;
const INDENT = "\u2003\u2003";

export interface Body {
  /** What the panel shows: the list of docs, one document, or the link check. */
  readonly kind: "index" | "doc" | "check";
}
interface IndexBody extends Body {
  readonly kind: "index";
  readonly docs: readonly { path: string; title: string }[];
  readonly total: number;
  readonly capped: boolean;
  readonly filter: string;
  readonly offset: number;
}
export interface DocBody extends Body {
  readonly kind: "doc";
  readonly path: string;
  readonly title: string;
  readonly headings: readonly Heading[];
  readonly toc: boolean;
  readonly start: number;
  readonly blocks: number;
  readonly page: Page;
}
interface CheckBody extends Body {
  readonly kind: "check";
  readonly report: Report;
  readonly offset: number;
}
export interface PanelInput {
  readonly config: Configuration;
  readonly drawn: Drawn;
  readonly notice: string;
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly body: IndexBody | DocBody | CheckBody;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });

/** The text that tells the agent what to fix, held in a node the client reads for the button. */
function fixPrompt(report: Report, config: Configuration): string {
  const lines = report.broken
    .slice(0, config.fixItems)
    .map((item) => `- ${item.file}:${item.line} ${clip(item.target, 120)} (${item.why})`);
  return [
    `Fix the broken links in the docs. ${report.broken.length} found; run docs.check for the full list, correct each link (or restore the file or heading it points at) and run it again.`,
    ...lines,
    ...(report.broken.length > lines.length
      ? [`… and ${report.broken.length - lines.length} more`]
      : []),
  ].join("\n");
}

function navigation(input: PanelInput): Node[] {
  const { config, body } = input;
  return [
    ...(input.canBack ? [button("back", config.backLabel)] : []),
    ...(input.canForward ? [button("forward", config.forwardLabel)] : []),
    ...(body.kind === "doc" && body.headings.length > 0
      ? [button("contents", config.contentsLabel)]
      : []),
    ...(body.kind === "index" ? [] : [button("docs", config.allDocsLabel)]),
    ...(body.kind === "check" ? [] : [button("check", config.checkLabel)]),
  ];
}

function indexNodes(input: PanelInput, body: IndexBody): Node[] {
  const { config } = input;
  const out: Node[] = [
    text(
      "summary",
      body.filter === ""
        ? `${body.total}${body.capped ? "+" : ""} documents`
        : `${body.total} documents match "${body.filter}"`,
    ),
    {
      kind: "input",
      nodeId: "filter",
      label: "Filter documents",
      value: body.filter,
      maxBytes: FILTER_BYTES,
    },
  ];
  if (body.docs.length === 0)
    out.push(
      text(
        "empty",
        body.filter === ""
          ? "No Markdown documents were found (see docRoots in the settings)."
          : `No document matches "${body.filter}".`,
      ),
    );
  else
    out.push({
      kind: "choice",
      nodeId: "docs-list",
      label: "Documents",
      options: body.docs.map((doc) => ({
        id: doc.path,
        label: clip(doc.title === "" ? doc.path : `${doc.title} — ${doc.path}`, 200),
      })),
      selectedId: null,
    });
  if (body.offset > 0) out.push(button("prev-docs", "Previous"));
  if (body.offset + config.docsShown < body.total) out.push(button("next-docs", "Next"));
  out.push(button("refresh", config.refreshLabel));
  return out;
}

const linkLabel = (link: PageLink) =>
  clip(
    `[${link.n}] ${link.label}${link.to.kind === "file" ? ` → ${link.to.path}${link.to.anchor === "" ? "" : `#${link.to.anchor}`}` : ""}${link.problem === "" ? "" : ` (${link.problem})`}`,
    200,
  );

function linkNodes(config: Configuration, links: readonly PageLink[]): Node[] {
  const local = links.filter((link) => link.to.kind === "file");
  const far = links.filter((link) => link.to.kind !== "file" && link.to.kind !== "empty");
  const out: Node[] = [];
  if (local.length > 0)
    out.push({
      kind: "choice",
      nodeId: "links",
      label: "Links on this page",
      options: local
        .slice(0, config.linksShown)
        .map((link) => ({ id: `link:${link.n}`, label: linkLabel(link) })),
      selectedId: null,
    });
  if (local.length > config.linksShown)
    out.push(
      text("links-more", `… and ${local.length - config.linksShown} more links on this page`),
    );
  const shown = far.slice(0, config.externalShown);
  if (shown.length > 0) {
    out.push(
      text(
        "external",
        [
          "External links",
          ...shown.map(
            (link) =>
              `[${link.n}] ${clip(link.label === link.target ? link.target : `${link.label} — ${link.target}`, 160)}`,
          ),
        ].join("\n"),
      ),
    );
    for (const link of shown)
      out.push(...intent("copy", link.target, config.copyLabel.replace("{n}", String(link.n))));
  }
  if (far.length > shown.length)
    out.push(text("external-more", `… and ${far.length - shown.length} more external links`));
  return out;
}

function docNodes(input: PanelInput, body: DocBody): Node[] {
  const { config, drawn } = input;
  const out: Node[] = [];
  const last = body.page.next >= body.blocks;
  const percent = body.blocks === 0 ? 100 : Math.floor((body.page.next * 100) / body.blocks);
  if (body.blocks > body.page.next - body.start || body.start > 0)
    out.push(
      drawn.progress
        ? {
            kind: "progress",
            nodeId: "reading",
            label: "Reading",
            value: body.page.next,
            max: Math.max(1, body.blocks),
          }
        : text("reading", `Reading ${percent}%`),
    );
  const entries = body.headings.filter((heading) => heading.level <= config.tocDepth);
  if (body.toc && entries.length > 0) {
    const current = body.headings.findLast((heading) => heading.block <= body.start)?.block;
    out.push({
      kind: "choice",
      nodeId: "toc",
      label: "Contents",
      options: entries.slice(0, config.tocEntries).map((heading) => ({
        id: `toc:${heading.block}`,
        label: clip(`${INDENT.repeat(heading.level - 1)}${heading.text}`, 200),
      })),
      selectedId:
        current !== undefined &&
        entries.slice(0, config.tocEntries).some((heading) => heading.block === current)
          ? `toc:${current}`
          : null,
    });
    if (entries.length > config.tocEntries)
      out.push(text("toc-more", `… and ${entries.length - config.tocEntries} more headings`));
  }
  out.push({ kind: "group", nodeId: "page", label: body.path, children: body.page.nodes });
  out.push(...linkNodes(config, body.page.links));
  if (body.start > 0) out.push(button("prev", "Previous"));
  if (!last) out.push(button("next", "Next"));
  return out;
}

const TONES: Readonly<Record<"ok" | "bad" | "note", Tone>> = {
  ok: "success",
  bad: "danger",
  note: "warning",
};

function checkNodes(input: PanelInput, body: CheckBody): Node[] {
  const { config, drawn } = input;
  const { report } = body;
  const items: { label: string; tone: Tone }[] = [
    { label: `${report.files} documents`, tone: "info" },
    { label: `${report.links} links`, tone: "info" },
    report.broken.length === 0
      ? { label: "no broken links", tone: TONES.ok }
      : { label: `${report.broken.length} broken`, tone: TONES.bad },
    ...(report.unchecked > 0
      ? [
          {
            label: `${report.unchecked} external not fetched`,
            tone: config.checkExternal ? TONES.note : "neutral",
          },
        ]
      : []),
  ];
  const out: Node[] = [
    drawn.badges
      ? { kind: "badges", nodeId: "totals", items }
      : text("totals", items.map((item) => item.label).join("  ·  ")),
  ];
  if (report.broken.length === 0) {
    out.push(
      text(
        "clean",
        `No broken links in ${report.files} documents (${report.links} links checked).`,
      ),
    );
  } else {
    const page = report.broken.slice(body.offset, body.offset + config.brokenShown);
    const { node: table, shown } = tableNode(
      "broken",
      [
        { label: "Where", align: "left" },
        { label: "Link", align: "left" },
        { label: "Problem", align: "left" },
      ],
      page.map((item) => [`${item.file}:${item.line}`, item.target, item.why]),
      drawn,
      100,
    );
    out.push(
      table,
      {
        kind: "choice",
        nodeId: "open",
        label: "Open in the reader",
        options: page.slice(0, shown).map((item, at) => ({
          id: `open:${body.offset + at}`,
          label: clip(`${item.file}:${item.line}`, 200),
        })),
        selectedId: null,
      },
      payload("fix", fixPrompt(report, config)),
      ...intent("insert", "payload:fix", config.fixLabel),
    );
    if (body.offset > 0) out.push(button("prev-rows", "Previous"));
    if (body.offset + config.brokenShown < report.broken.length)
      out.push(button("next-rows", "Next"));
  }
  if (!config.checkExternal && report.external > 0)
    out.push(
      text(
        "external-off",
        `${report.external} external links were listed, not fetched (checkExternal is off).`,
      ),
    );
  for (const [at, note] of report.notes.entries()) out.push(text(`note-${at}`, clip(note, 300)));
  out.push(button("recheck", config.recheckLabel));
  return out;
}

export function panelChildren(input: PanelInput): Node[] {
  const body = input.body;
  return [
    ...(input.notice === "" ? [] : [text("notice", input.notice)]),
    ...navigation(input),
    ...(body.kind === "index"
      ? indexNodes(input, body)
      : body.kind === "doc"
        ? docNodes(input, body)
        : checkNodes(input, body)),
  ];
}
