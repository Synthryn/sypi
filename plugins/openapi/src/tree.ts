import type { Configuration } from "./config.ts";
import type { Draft } from "./request.ts";
import { find } from "./tools.ts";
import type { Reply, Staged } from "./send.ts";
import type { Spec } from "./spec.ts";
import { clip } from "@synthryn/sypi/sdk/host";

/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  spec: string | undefined;
  /** Spec files opened by path (`/openapi path`), kept on offer. */
  extra: string[];
  filter: string;
  /** Tags the person opened or closed by hand. */
  opened: Record<string, boolean>;
  offset: number;
  /** The selected operation's `METHOD /path`. */
  selected: string | undefined;
  trying: boolean;
  /** Form values by `<spec>|<operation key>`. */
  drafts: Map<string, Draft>;
  lint: boolean;
  /** A request waiting for Approve. */
  staged: Staged | undefined;
  /** The last answer. */
  reply: Reply | undefined;
  notice: string;
}

export const blankSession = (): Session => ({
  spec: undefined,
  extra: [],
  filter: "",
  opened: {},
  offset: 0,
  selected: undefined,
  trying: false,
  drafts: new Map(),
  lint: false,
  staged: undefined,
  reply: undefined,
  notice: "",
});

export interface Row {
  readonly id: string;
  readonly label: string;
}

const isOpen = (session: Session, config: Configuration, tag: string, at: number): boolean =>
  session.opened[tag] ??
  (session.filter !== "" ||
    config.startOpen === "all" ||
    (config.startOpen === "first" && at === 0));

/** The tags and, under each open one, its operations: every row of the tree before it is cut into a window. */
export function rows(spec: Spec, session: Session, config: Configuration): Row[] {
  const hits = find([spec], { query: session.filter });
  const out: Row[] = [];
  spec.tags.forEach((tag, at) => {
    const mine = hits.filter(({ op }) => op.tags.includes(tag));
    if (mine.length === 0) return;
    const open = isOpen(session, config, tag, at);
    out.push({
      id: `t${at}`,
      label: `${open ? config.openGlyph : config.closedGlyph} ${clip(tag, 60)} (${mine.length})`,
    });
    if (open)
      for (const { op } of mine)
        out.push({
          id: `t${at}/o${spec.operations.indexOf(op)}`,
          label: clip(
            `${op.deprecated ? `${config.deprecatedGlyph} ` : ""}${op.method} ${op.path}${op.summary === "" ? "" : `  ${op.summary}`}`,
            120,
          ),
        });
  });
  return out;
}

/** The part of the tree the choice shows (a choice holds 32 options): with Previous and Next rows around it. */
export function windowed(all: readonly Row[], offset: number, size: number): Row[] {
  const from = Math.min(Math.max(0, offset), Math.max(0, all.length - 1));
  const shown = all.slice(from, from + size);
  return [
    ...(from > 0 ? [{ id: "prev", label: `↑ ${from} earlier` }] : []),
    ...shown,
    ...(from + size < all.length
      ? [{ id: "next", label: `↓ ${all.length - from - size} more` }]
      : []),
  ];
}

/** The tag an option id names, for opening and closing it. */
export const tagOf = (spec: Spec, id: string): string | undefined => spec.tags[Number(id.slice(1))];
