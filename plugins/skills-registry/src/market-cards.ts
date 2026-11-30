import type { Act, Node } from "./cards.ts";
import type { Context, Mode } from "./context.ts";
import { installs, REPOSITORY, type Listing } from "./market.ts";

export type Standing = "new" | "installed" | "unmanaged";

export const MODES: readonly { id: Mode; label: string }[] = [
  { id: "mine", label: "Mine" },
  { id: "market", label: "Market" },
  { id: "trending", label: "Trending" },
];
const PREVIEW_LINES = 14;

const text = (nodeId: string, value: string): Node => ({ kind: "text", nodeId, text: value });

/** The tabs and the one box; in the marketplace the box searches as you type. */
export function browseNodes(context: Context): Node[] {
  const market = context.mode === "market";
  return [
    {
      kind: "choice",
      nodeId: "mode",
      label: "Browse",
      options: MODES.map(({ id, label }) => ({ id, label })),
      selectedId: context.mode,
    },
    {
      kind: "input",
      nodeId: "search",
      label: market ? "Search skills.sh" : "Search",
      value: market ? context.market.query : context.query,
      maxBytes: 512,
      ...(market ? { live: true as const } : {}),
    },
  ];
}

const STANDING = {
  new: "",
  installed: "  ✓ installed",
  unmanaged: "  ⚠ a folder with this name exists",
} as const;

/** One index result: who published it, how popular it is, whether it is here already. */
function listingCard(
  index: number,
  listing: Listing,
  standing: Standing,
  acts: Map<string, Act>,
): Node {
  const id = `market-${index}`;
  acts.set(`${id}-details`, { kind: "details", index });
  const facts = [
    listing.source,
    installs(listing.installs),
    ...(listing.official ? ["official"] : []),
  ].join(" · ");
  return {
    kind: "group",
    nodeId: id,
    label: listing.name,
    children: [
      text(`${id}-text`, `${facts}${STANDING[standing]}`),
      { kind: "button", nodeId: `${id}-details`, label: "Details" },
    ],
  };
}

/** Everything the marketplace tabs show: the detail first, then the list. */
export function marketNodes(
  context: Context,
  standing: (listing: Listing) => Standing,
  acts: Map<string, Act>,
  repositories: string,
): Node[] {
  const { detail, listings } = context.market;
  const nodes: Node[] = [];
  if (detail) {
    const { listing } = detail;
    const state = standing(listing);
    const [owner = listing.source] = listing.source.split("/");
    const cloneable = REPOSITORY.test(listing.source);
    const children: Node[] = [
      text(
        "detail-meta",
        [
          `${listing.source}  ·  by ${owner}`,
          `${installs(listing.installs)}${listing.official ? "  ·  official" : ""}${STANDING[state]}`,
          `skills.sh/${listing.source}/${listing.skillId}`,
          cloneable
            ? `Install clones ${repositories}${listing.source}.git, then shows every file and the digest to review.`
            : "This source is not a GitHub repository, so it cannot be installed from here.",
          ...(detail.note === "" ? [] : [detail.note]),
        ].join("\n"),
      ),
    ];
    if (cloneable && state !== "unmanaged") {
      acts.set("detail-install", { kind: "market-install" });
      children.push({
        kind: "button",
        nodeId: "detail-install",
        label: state === "installed" ? "Review update" : "Review and install",
      });
    }
    acts.set("detail-close", { kind: "close-details" });
    children.push({ kind: "button", nodeId: "detail-close", label: "Close details" });
    if (detail.preview !== "")
      children.push({
        kind: "group",
        nodeId: "detail-skill",
        label: "SKILL.md",
        children: [
          { kind: "code", nodeId: "detail-skill-text", language: "markdown", text: detail.preview },
        ],
      });
    nodes.push({ kind: "group", nodeId: "detail", label: listing.name, children });
  }
  for (const [index, listing] of listings.entries())
    nodes.push(listingCard(index, listing, standing(listing), acts));
  return nodes;
}

/** The first lines of a SKILL.md, one per row, as the install review shows them. */
export function previewOf(skill: string): string {
  const lines = skill.split("\n");
  const shown = lines
    .slice(0, PREVIEW_LINES)
    .map((line) => (line.length > 160 ? `${line.slice(0, 159)}…` : line));
  return [
    ...shown,
    ...(lines.length > shown.length ? [`… ${lines.length - shown.length} more lines`] : []),
  ].join("\n");
}
