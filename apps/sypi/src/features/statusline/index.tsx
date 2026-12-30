import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { focusCommand } from "./focus.ts";
import { probes, type ProbeDeps } from "./probes.ts";
import { BUILTIN_SEGMENTS } from "./segments.ts";
import { CliStatusLine } from "./cli.tsx";
import { StatusLine } from "./view.tsx";

/**
 * The status line: a row of segments, each its own `statusline.segment.<id>` slot. With a runtime
 * the cost segment reads the open session's totals; `sources` replaces the machine reads in tests.
 */
export function createStatusline(
  deps: {
    readonly usage?: () => RuntimeControl["usage"];
    readonly sources?: ProbeDeps["sources"];
  } = {},
): Feature {
  return {
    id: "statusline",
    install({ slots, app, client, actions, config }) {
      for (const [id, render] of Object.entries(BUILTIN_SEGMENTS)) {
        slots.declare(`statusline.segment.${id}`, render);
      }
      slots.declare("statusline", (props?: { readonly column?: boolean }) => (
        <StatusLine
          app={app}
          client={client}
          {...(props?.column === undefined ? {} : { column: props.column })}
        />
      ));
      slots.declare("statusline", () => <CliStatusLine app={app} client={client} />, "minimal");
      const detach = probes.attach({
        client,
        app,
        usage: () => deps.usage?.()?.() ?? Promise.resolve(undefined),
        git: () => config.get().git.enabled,
        offline: () => config.get().privacy.offline,
        ...(deps.sources === undefined ? {} : { sources: deps.sources }),
      });
      let gitOn = config.get().git.enabled;
      const stopConfig = config.subscribe(() => {
        if (config.get().git.enabled === gitOn) return;
        gitOn = config.get().git.enabled;
        probes.rereadGit();
      });
      const undo = actions.provide({
        id: "statusline.focus",
        title: "Focus timer",
        slash: ["focus-timer", "pomodoro"],
        run: (argument) => focusCommand(argument, config.get().statusline.focusMinutes, Date.now()),
      });
      return () => {
        undo();
        stopConfig();
        detach();
      };
    },
  };
}

export const statusline: Feature = createStatusline();
