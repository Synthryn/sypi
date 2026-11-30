import type { Feature } from "../feature.ts";
import { focusCommand } from "./focus.ts";
import { BUILTIN_SEGMENTS } from "./segments.ts";
import { StatusLine } from "./view.tsx";

/** The status line: a row of segments, each its own `statusline.segment.<id>` slot. */
export const statusline: Feature = {
  id: "statusline",
  install({ slots, app, client, actions, config }) {
    for (const [id, render] of Object.entries(BUILTIN_SEGMENTS)) {
      slots.declare(`statusline.segment.${id}`, render as never);
    }
    slots.declare("statusline", () => <StatusLine app={app} client={client} />);
    return actions.provide({
      id: "statusline.focus",
      title: "Focus timer",
      slash: ["focus-timer", "pomodoro"],
      run: (argument) => focusCommand(argument, config.get().statusline.focusMinutes, Date.now()),
    });
  },
};
