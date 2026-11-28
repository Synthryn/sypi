import type { Configuration } from "./config.ts";
import type { Library } from "./library.ts";
import type { Report } from "./links.ts";
import type { Node as PanelNode, Drawn } from "./nodes.ts";
import { panelChildren, type DocBody } from "./panel.ts";
import { renderPage, type PageLink } from "./reader.ts";

export interface Entry {
  path: string;
  block: number;
}

/** What one session's panel shows. */
export interface Session {
  mode: "index" | "doc" | "check";
  /** Documents opened in this panel, and which one is shown: Back and Forward move along it. */
  stack: Entry[];
  at: number;
  /** First block of the page shown. */
  block: number;
  /** Starts of the pages before this one, for Previous. */
  trail: number[];
  toc: boolean;
  filter: string;
  docOffset: number;
  checkOffset: number;
  report: Report | undefined;
  /** The links the page drew, for a pick to find its target. */
  links: readonly PageLink[];
}

export const newSession = (config: Configuration): Session => ({
  mode: "index",
  stack: [],
  at: -1,
  block: 0,
  trail: [],
  toc: config.showToc,
  filter: "",
  docOffset: 0,
  checkOffset: 0,
  report: undefined,
  links: [],
});

/** Shows `path` from block `block`, as a new step in the history. */
export function openDoc(session: Session, config: Configuration, path: string, block: number) {
  const here = session.stack[session.at];
  if (here) here.block = session.block;
  session.stack = [...session.stack.slice(0, session.at + 1), { path, block }].slice(
    -config.historyMax,
  );
  session.at = session.stack.length - 1;
  session.block = block;
  session.trail = [];
  session.mode = "doc";
}

/** Moves along the history to the step `to`, back to the block it was left at. */
export function goTo(session: Session, to: number) {
  const here = session.stack[session.at];
  if (here) here.block = session.block;
  session.at = to;
  session.block = session.stack[to]?.block ?? 0;
  session.trail = [];
  session.mode = "doc";
}

/** What the panel draws for the session: the document, the list of docs, or the link check. */
export function screen(
  library: Library,
  drawn: Drawn,
  config: Configuration,
  session: Session,
  notice: string,
): { nodes: PanelNode[]; summary: string } {
  const common = {
    config,
    drawn,
    canBack: session.at > 0,
    canForward: session.at < session.stack.length - 1,
  };
  if (session.mode === "check" && session.report)
    return {
      nodes: panelChildren({
        ...common,
        notice,
        body: { kind: "check", report: session.report, offset: session.checkOffset },
      }),
      summary: `Docs: ${session.report.broken.length} broken links in ${session.report.files} documents`,
    };
  const entry = session.mode === "doc" ? session.stack[session.at] : undefined;
  const doc = entry ? library.doc(entry.path, config) : undefined;
  if (entry && doc) {
    session.block = Math.min(Math.max(0, session.block), Math.max(0, doc.blocks.length - 1));
    const page = renderPage({ config, drawn, library, path: entry.path, doc }, session.block);
    session.links = page.links;
    const body: DocBody = {
      kind: "doc",
      path: entry.path,
      title:
        doc.headings.find((heading) => heading.level === 1)?.text ??
        doc.headings[0]?.text ??
        entry.path,
      headings: doc.headings,
      toc: session.toc,
      start: session.block,
      blocks: doc.blocks.length,
      page,
    };
    return {
      nodes: panelChildren({ ...common, notice, body }),
      summary: `Docs: ${body.path} — ${body.title}`,
    };
  }
  session.mode = "index";
  const listing = library.scan(config);
  const words = session.filter
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const matching = listing.docs.filter((path) =>
    words.every((word) => path.toLowerCase().includes(word)),
  );
  session.docOffset = Math.min(session.docOffset, Math.max(0, matching.length - 1));
  const shown = matching.slice(session.docOffset, session.docOffset + config.docsShown);
  return {
    nodes: panelChildren({
      ...common,
      notice: entry ? `${entry.path} is missing or too large to read.` : notice,
      body: {
        kind: "index",
        docs: shown.map((path) => ({
          path,
          title:
            library.doc(path, config)?.headings.find((heading) => heading.level === 1)?.text ?? "",
        })),
        total: matching.length,
        capped: listing.capped,
        filter: session.filter,
        offset: session.docOffset,
      },
    }),
    summary: `Docs: ${matching.length} documents`,
  };
}
