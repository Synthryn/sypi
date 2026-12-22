import type { ActionMeta } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import {
  PANE_ESCAPE,
  PANES_CLOSE,
  PANES_FULLSCREEN,
  PANES_LAZYGIT,
  PANES_NEXT,
  PANES_NVIM,
  PANES_RESTART,
} from "../../features/panes/model.ts";

export function panesActions(keys: SypiConfig["keys"]): readonly ActionMeta[] {
  return [
    { id: PANE_ESCAPE, title: "Leave pane focus", keys: ["ctrl+\\"], keyScope: "pane" },
    { id: PANES_LAZYGIT, title: "Open lazygit", keys: [keys.lazygit] },
    { id: PANES_NVIM, title: "Open Neovim", keys: [keys.nvim] },
    { id: PANES_FULLSCREEN, title: "Pane: toggle full screen", keys: [keys.paneFullscreen] },
    { id: PANES_NEXT, title: "Pane: next tab", palette: false },
    { id: PANES_CLOSE, title: "Pane: close", palette: false },
    { id: PANES_RESTART, title: "Pane: restart", palette: false },
    { id: "split.toggle", title: "Split view", keys: [keys.split], slash: ["split"] },
    { id: "split.pick", title: "Split view: choose a session", slash: ["split-with"] },
    { id: "split.wider", title: "Split view: wider", keys: [keys.splitWider] },
    { id: "split.narrower", title: "Split view: narrower", keys: [keys.splitNarrower] },
    { id: "split.swap", title: "Split view: continue the other session", slash: ["split-swap"] },
  ];
}
