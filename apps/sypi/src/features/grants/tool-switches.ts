import { TOOL_NAMES, toolsAllowed } from "../../config/domains/prompt-knobs.ts";
import type { Settings } from "../../config/settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export interface ToolSwitchesState {
  /** The tools offered; every tool when the setting is empty. */
  readonly on: readonly string[];
  /** A saved choice that the running runtime has not read yet. */
  readonly restart: boolean;
  /** The last switch was refused or not saved. */
  readonly refused: "last" | "unsaved" | undefined;
}

export interface ToolSwitches {
  readonly state: Store<ToolSwitchesState>;
  /** Offer or withdraw one tool; the last offered tool cannot be withdrawn. */
  readonly toggle: (tool: string) => void;
}

/** The permissions page's tool list: every switch writes `tools.allowed`, which empty leaves open to all. */
export function createToolSwitches(settings: Settings): ToolSwitches {
  const read = (refused?: ToolSwitchesState["refused"]): ToolSwitchesState => {
    const { value, restartRequired } = settings.effective(toolsAllowed);
    const listed = value.split(",");
    return {
      on: value === "" ? TOOL_NAMES : TOOL_NAMES.filter((tool) => listed.includes(tool)),
      restart: restartRequired,
      refused,
    };
  };
  const state = createStore<ToolSwitchesState>(read());
  return {
    state,
    toggle(tool) {
      const { on } = state.get();
      if (on.includes(tool) && on.length === 1) return state.set(read("last"));
      const next = TOOL_NAMES.filter((name) =>
        name === tool ? !on.includes(name) : on.includes(name),
      );
      const text = next.length === TOOL_NAMES.length ? "" : next.join(",");
      // A --tools run keeps its own choice for this run only; otherwise the choice is saved.
      const scope =
        settings.effective(toolsAllowed).source.layer === "live"
          ? "live"
          : settings.profile === undefined
            ? "global"
            : "profile";
      const saved = settings.set(toolsAllowed, text, scope);
      state.set(read(saved.ok ? undefined : "unsaved"));
    },
  };
}
