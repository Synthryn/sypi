import { join } from "node:path";
import { detectEnvironment } from "sytui";
import type { RuntimeControl } from "../runtime/control.ts";
import type { Feature } from "./feature.ts";
import { handoffFeature } from "./handoff/index.tsx";
import { SESSION_HANDOFF } from "./handoff/model.ts";
import { lazyFeature } from "./lazy.ts";
import { multiplexersFeature } from "./multiplexers/index.ts";
import { originalsFeature } from "./originals/index.tsx";
import { panesFeature } from "./panes/index.tsx";
import { sessionReplay } from "./session-replay/index.tsx";
import { splitFeature } from "./split/index.tsx";
import { fileStorage } from "./stats/file-storage.ts";
import { statsFeature } from "./stats/index.tsx";

// Rarely used features install the first time one of their actions runs (see `lazy.ts`). The action
// entries below are what the palette, the slash menu and the key bindings see until then; each
// must match what the real feature registers (`lazy-features.test.ts` checks they do).

/** Lazygit and Neovim panes. */
export const lazyPanes = (): Feature =>
  lazyFeature({
    id: "panes",
    actions: [
      { id: "panes.lazygit.open", title: "Open lazygit" },
      { id: "panes.nvim.open", title: "Open Neovim" },
      { id: "panes.fullscreen", title: "Pane: toggle full screen" },
      { id: "panes.next", title: "Pane: next tab" },
      { id: "panes.close", title: "Pane: close" },
      { id: "panes.restart", title: "Pane: restart" },
      { id: "pane.escape", title: "Leave pane focus" },
    ],
    build: () => panesFeature,
  });

/** tmux, zellij and the rest: it installs at once inside one, because the title follows the session. */
export const lazyMultiplexers = (): Feature =>
  lazyFeature({
    id: "multiplexers",
    actions: [
      {
        id: "multiplexers.layout",
        title: "Workspace layout (agent, editor, git)",
        slash: ["workspace-layout"],
      },
      { id: "multiplexers.shell", title: "Open a shell pane", slash: ["shell-pane"] },
    ],
    build: () => multiplexersFeature(),
    early(_context, install) {
      if (detectEnvironment({ environment: process.env }).multiplexer.value !== undefined)
        install();
      return () => undefined;
    },
  });

/** The session timeline page. */
export const lazyReplay = (): Feature =>
  lazyFeature({
    id: "session-replay",
    actions: [
      { id: "session.timeline", title: "Session timeline", slash: ["timeline"], owner: "core" },
    ],
    build: () => sessionReplay,
  });

/** Split view. */
export const lazySplit = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "split",
    actions: [
      { id: "split.toggle", title: "Split view" },
      { id: "split.pick", title: "Split view: choose a session" },
      { id: "split.wider", title: "Split view: wider" },
      { id: "split.narrower", title: "Split view: narrower" },
      { id: "split.swap", title: "Split view: continue the other session" },
    ],
    build: () => splitFeature(deps),
  });

/** Stored originals of tool outputs. */
export const lazyOriginals = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "originals",
    actions: [{ id: "originals.open", title: "Original output", palette: false }],
    build: () => originalsFeature(deps),
  });

/**
 * Usage statistics. Its ledger is read, pruned and fed by finished runs only once the page has been
 * opened; opening it reads the saved requests the ledger missed (up to the read budget).
 */
export const lazyStats = (deps: {
  readonly control: RuntimeControl;
  readonly home: string;
}): Feature =>
  lazyFeature({
    id: "stats",
    actions: [{ id: "stats.open", title: "Stats", slash: ["stats"] }],
    build: () =>
      statsFeature({
        control: deps.control,
        storage: fileStorage(join(deps.home, "stats-ledger.json")),
      }),
  });

/** Handing a session over to a fresh one (`/handoff`), also offered beside the compaction states. */
export const lazyHandoff = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "handoff",
    actions: [{ id: SESSION_HANDOFF, title: "Hand off to a new session", slash: ["handoff"] }],
    build: () => handoffFeature(deps),
  });
