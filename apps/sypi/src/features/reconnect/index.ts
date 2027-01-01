import type { RuntimeSession } from "../../runtime/connect-shared.ts";
import type { Feature } from "../feature.ts";

/** The key, `/reconnect` and palette entry that try now while the window has lost its runtime. */
export const reconnectFeature = (session: Pick<RuntimeSession, "reconnecting">): Feature => ({
  id: "reconnect",
  install: ({ actions, client }) =>
    actions.provide({
      id: "app.reconnect",
      run() {
        if (client.get().reconnect === undefined)
          return { ok: false, reason: "SyPi is connected to its runtime" };
        session.reconnecting?.tryNow();
        return { ok: true };
      },
    }),
});
