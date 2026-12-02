import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createReplay } from "./state.ts";
import { ReplayView } from "./view.tsx";

export const REPLAY_OPEN = "session.timeline";

/**
 * The session timeline page: `/timeline` lays the turns, tool calls (with their durations),
 * approvals, file changes and failures of the open session out as a scrubbable list with the
 * selected step's detail beside it, kind filters, statistics and a jump to the step in the
 * conversation. `/timeline <session>` shows another session the client already holds, e.g. one
 * the library opened. Read-only, built from the transcript's entities.
 */
export const sessionReplay: Feature = {
  id: "session-replay",
  install({ slots, client, actions, config }) {
    const replay = createReplay({ client, actions, config });
    const unbind = bindPage(
      slots,
      "session-replay",
      replay.state,
      () => <ReplayView replay={replay} client={client} />,
      () => replay.close(),
    );
    const undo = actions.register({
      id: REPLAY_OPEN,
      title: "Session timeline",
      slash: ["timeline"],
      owner: "core",
      run(argument) {
        if (!config.get().replay.enabled) {
          return { ok: false, reason: "The timeline is turned off in settings." };
        }
        return replay.open(argument);
      },
    });
    const stop = config.subscribe(() => {
      if (!config.get().replay.enabled) replay.close();
    });
    return () => {
      stop();
      undo();
      unbind();
    };
  },
};
