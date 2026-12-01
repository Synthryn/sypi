import type { PluginManifestClientSurfaces } from "../../../../../packages/protocol/src/schemas/plugin-manifest.ts";

/** What the panes package's manifest declares, for tests that run its client half. */
export const PANES_SURFACES: PluginManifestClientSurfaces = {
  version: 1,
  module: "terminal-panes",
  pages: [],
  terminals: [
    { id: "lazygit", title: "lazygit" },
    { id: "nvim", title: "Neovim" },
  ],
};
