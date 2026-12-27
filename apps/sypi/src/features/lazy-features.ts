import { detectEnvironment } from "@synthryn/sytui";
import type { RuntimeControl } from "../runtime/control.ts";
import type { Feature } from "./feature.ts";
import { ADDRESS_VIEW } from "./addresses/model.ts";
import { SESSION_HANDOFF } from "./handoff/model.ts";
import { lazyFeature } from "./lazy.ts";

// Rarely used features are imported and installed the first time one of their actions runs (see `lazy.ts`). The action
// entries below are what the palette, the slash menu and the key bindings see until then; each
// must match what the real feature registers (`lazy-features.test.ts` checks they do).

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
    build: async () => (await import("./multiplexers/index.ts")).multiplexersFeature(),
    early(_context, install) {
      if (detectEnvironment({ environment: process.env }).multiplexer.value !== undefined)
        install();
      return () => undefined;
    },
  });

export const lazyReplay = (): Feature =>
  lazyFeature({
    id: "session-replay",
    actions: [
      { id: "session.timeline", title: "Session timeline", slash: ["timeline"], owner: "core" },
    ],
    build: async () => (await import("./session-replay/index.tsx")).sessionReplay,
  });

export const lazyOriginals = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "originals",
    actions: [{ id: "originals.open", title: "Original output", palette: false }],
    build: async () => (await import("./originals/index.tsx")).originalsFeature(deps),
  });

export const lazyHandoff = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "handoff",
    actions: [{ id: SESSION_HANDOFF, title: "Hand off to a fresh session", slash: ["handoff"] }],
    build: async () => (await import("./handoff/index.tsx")).handoffFeature(deps),
  });

export const lazyAddresses = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "addresses",
    actions: [{ id: ADDRESS_VIEW, title: "View address", palette: false }],
    build: async () => (await import("./addresses/index.tsx")).addressesFeature(deps),
  });
