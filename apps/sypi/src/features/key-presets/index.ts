import { VIM_APPEND, VIM_INSERT, VIM_NORMAL, VIM_RUNS } from "../../actions/preset-meta.ts";
import type { Feature } from "../feature.ts";
import { enterVimStart } from "../composer/preset-keys.ts";
import type { SegmentRender } from "../statusline/segments.ts";

/** The status line's mode chip: the vim preset's mode, a plain label under the presets with no modes. */
export const modeSegment: SegmentRender = ({ app, config }) => {
  const { preset, modeNormal, modeInsert, modeOther } = config.keyPresets;
  if (preset !== "vim") return modeOther === "" ? null : { text: modeOther, tone: "neutral" };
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
      [VIM_NORMAL, mode(true)],
      [VIM_INSERT, mode(false)],
      [VIM_APPEND, mode(false)],
    ] as const;
    const undo = [
      ...own.map(([id, run]) => actions.provide({ id, palette: false, run })),
      ...Object.entries(VIM_RUNS).map(([id, target]) =>
        actions.provide({ id, palette: false, run: () => actions.run(target) }),
      ),
    ];
    slots.declare("statusline.segment.mode", modeSegment);
    return () => {
      for (const step of undo.toReversed()) step();
    };
  },
};
