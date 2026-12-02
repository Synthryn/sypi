import { VIM_APPEND, VIM_INSERT, VIM_NORMAL, VIM_RUNS } from "../../actions/preset-meta.ts";
import type { Feature } from "../feature.ts";
import { enterVimStart } from "../composer/preset-keys.ts";
import type { SegmentRender } from "../statusline/segments.ts";

/** The status line's mode chip: the vim preset's mode, nothing under any other preset. */
export const modeSegment: SegmentRender = ({ app, config }) => {
  const { preset, modeNormal, modeInsert } = config.keyPresets;
  if (preset !== "vim") return null;
  const normal = app.vimNormal === true;
  const text = normal ? modeNormal : modeInsert;
  if (text === "") return null;
  return { text, tone: normal ? "info" : "neutral" };
};

/**
 * Behind the key presets: the vim mode switches (kept in the app state the composer reads), the
 * normal-mode actions that run another action, and the status line's mode chip. The scroll
 * actions belong to the transcript, the key lookup to the composer.
 */
export const keyPresetsFeature: Feature = {
  id: "key-presets",
  install({ slots, app, actions, config }) {
    enterVimStart(app, config.get());
    const mode = (normal: boolean) => () =>
      app.set((state) => (state.vimNormal === normal ? state : { ...state, vimNormal: normal }));
    const own = [
      [VIM_NORMAL, "Vim: normal mode", mode(true)],
      [VIM_INSERT, "Vim: insert mode", mode(false)],
      [VIM_APPEND, "Vim: append (insert mode)", mode(false)],
    ] as const;
    const undo = [
      ...own.map(([id, title, run]) => actions.provide({ id, title, palette: false, run })),
      ...Object.entries(VIM_RUNS).map(([id, target]) =>
        actions.provide({ id, title: id, palette: false, run: () => actions.run(target) }),
      ),
    ];
    slots.declare("statusline.segment.mode", modeSegment);
    return () => {
      for (const step of undo.toReversed()) step();
    };
  },
};
