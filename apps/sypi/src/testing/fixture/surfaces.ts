import type { ExtensionDetails } from "../../runtime/extensions.ts";
import type { FixtureScript } from "./runtime.ts";

/** An installed package with no program that adds the surfaces `clientSurfaces` declares. */
export const details = (
  id: string,
  title: string,
  clientSurfaces: NonNullable<ExtensionDetails["clientSurfaces"]>,
): ExtensionDetails => ({
  id,
  name: title,
  version: "0.1.0",
  description: title,
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
  clientSurfaces,
});

/** Stats and panes installed, so their page and terminals can be opened. */
export const surfaces: FixtureScript = {
  catalog: {
    packages: {},
    offers: [],
    bundles: [],
    installed: [
      details("stats", "Stats", {
        version: 1,
        module: "usage-stats",
        pages: [{ id: "stats", title: "Stats", slash: ["stats"], icon: "chart" }],
        terminals: [],
      }),
      details("panes", "Panes and split view", {
        version: 1,
        module: "terminal-panes",
        pages: [],
        terminals: [
          { id: "lazygit", title: "lazygit" },
          { id: "nvim", title: "Neovim" },
        ],
      }),
    ],
  },
  async run(turn) {
    turn.begin("Show me what the packages add");
    await turn.say(
      "assistant-1",
      "assistant",
      "Stats and panes are installed: try /stats or alt+g.",
    );
  },
};
