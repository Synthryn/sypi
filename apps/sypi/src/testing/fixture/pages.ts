import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { delivery } from "../../features/plugin-views/testing.ts";
import { details } from "./surfaces.ts";
import type { FixtureScript } from "./runtime.ts";

const text = (nodeId: string, value: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: value,
});

/** A board a third-party package publishes: the client draws it as a full-screen page. */
const board: PublicClientNode = {
  kind: "group",
  nodeId: "board",
  label: "Sprint board",
  children: [
    text("summary", "3 of 8 cards done. Next release on Friday."),
    {
      kind: "choice",
      nodeId: "cards",
      label: "Cards",
      selectedId: "wire",
      options: [
        { id: "wire", label: "Wire the page to the package view" },
        { id: "docs", label: "Document the page contract" },
        { id: "ship", label: "Ship the release notes" },
      ],
    },
    { kind: "button", nodeId: "done", label: "Mark done" },
    { kind: "button", nodeId: "refresh", label: "Refresh" },
  ],
};

/** A package with no client code whose page is drawn from the view it publishes. */
export const pages: FixtureScript = {
  catalog: {
    packages: {},
    offers: [],
    bundles: [],
    installed: [
      details("kanban", "Kanban board", {
        version: 1,
        pages: [{ id: "board", title: "Board", slash: ["sprint"], icon: "note", view: "board" }],
        terminals: [],
      }),
    ],
  },
  views: [delivery({ packageId: "kanban", viewId: "board", root: board })],
  async run(turn) {
    turn.begin("What is on the board?");
    await turn.say("assistant-1", "assistant", "Open the board with /sprint.");
  },
};
