import type { RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import { excerpt } from "../fork/model.ts";
import { seedMessage } from "../handoff/model.ts";

/** Whether the active session has a run going; a session is never left behind while it does. */
const running = (client: ClientStore): boolean => {
  const state = client.get();
  const session = state.activeSessionId;
  const runId = session === undefined ? undefined : state.entities.sessions[session]?.runIds.at(-1);
  return runId !== undefined && state.entities.runs[runId]?.status === "running";
};

/**
 * A package's "continue in a new session" (consent already given): once the run that asked has
 * ended, a fresh session starts in the same workspace and profile, recorded as a handoff from this
 * one and seeded with the package's note exactly as `/handoff` seeds it. The old session is kept.
 */
export function pluginHandoffFeature(deps: {
  readonly control: Pick<RuntimeControl, "onPluginHandoff" | "handoff" | "send" | "library">;
}): Feature {
  return {
    id: "plugin-handoff",
    install({ config, client }) {
      const { control } = deps;
      let pending = false;
      const start = async (note: string): Promise<void> => {
        const ui = config.get().handoff;
        const sessionId = client.get().activeSessionId ?? "";
        const title =
          client.get().entities.sessions[sessionId]?.title || config.get().library.untitled;
        const result = await control.handoff?.start({
          excerpt: excerpt(title, config.get().fork.excerptChars),
        });
        if (result === undefined || !result.ok) {
          postNotice(client, fill(ui.failed, { reason: result?.reason ?? ui.unavailable }));
          return;
        }
        client.switchSession(result.sessionId);
        postNotice(client, fill(ui.notice, { title }));
        const sent = await control.send(seedMessage(ui, note));
        if (!sent.ok) {
          postNotice(client, fill(ui.failed, { reason: sent.reason }));
          return;
        }
        // A session is listed once it has a message, so it is named now.
        const listed = (await control.library?.list())?.find(
          (item) => item.id === result.sessionId,
        );
        if (listed !== undefined)
          await control.library?.update(listed, { title: fill(ui.nameTemplate, { title }) });
      };
      const stop = control.onPluginHandoff?.((note) => {
        if (pending) return;
        pending = true;
        const go = (): void => {
          pending = false;
          void start(note);
        };
        if (!running(client)) return go();
        const off = client.subscribe(() => {
          if (running(client)) return;
          off();
          go();
        });
      });
      return () => stop?.();
    },
  };
}
