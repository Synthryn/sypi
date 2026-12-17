import { detectEnvironment } from "sytui";
import type { RuntimeControl } from "../runtime/control.ts";
import type { Feature } from "./feature.ts";
import { addressesFeature } from "./addresses/index.tsx";
import { ADDRESS_VIEW } from "./addresses/model.ts";
import { handoffFeature } from "./handoff/index.tsx";
import { SESSION_HANDOFF } from "./handoff/model.ts";
import { lazyFeature } from "./lazy.ts";
import { multiplexersFeature } from "./multiplexers/index.ts";
import { originalsFeature } from "./originals/index.tsx";
import { sessionReplay } from "./session-replay/index.tsx";

// Rarely used features install the first time one of their actions runs (see `lazy.ts`). The action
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

/** Stored originals of tool outputs. */
export const lazyOriginals = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "originals",
    actions: [{ id: "originals.open", title: "Original output", palette: false }],
    build: () => originalsFeature(deps),
  });

/** Handing a session over to a fresh one (`/handoff`), also offered beside the compaction states. */
export const lazyHandoff = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "handoff",
    actions: [{ id: SESSION_HANDOFF, title: "Hand off to a fresh session", slash: ["handoff"] }],
    build: () => handoffFeature(deps),
  });

/** Reading what a followed address link names. */
export const lazyAddresses = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "addresses",
    actions: [{ id: ADDRESS_VIEW, title: "View address", palette: false }],
    build: () => addressesFeature(deps),
  });
