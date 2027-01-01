import { reconnectFeature } from "../../../../apps/sypi/src/features/reconnect/index.ts";
import { StatusLine } from "../../../../apps/sypi/src/features/statusline/view.tsx";
import type { RuntimeSession } from "../../../../apps/sypi/src/runtime/connect.ts";
import type { ClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { mountFeature } from "../features/testing.tsx";
import { cleanup } from "./reconnect-fixture.ts";

/** The status line of a window, as drawn, and its actions. */
export async function barOf(
  window: { readonly client: ClientStore; readonly session: RuntimeSession },
  columns = 120,
) {
  const t = await mountFeature(
    {
      id: "window-bar",
      install(context) {
        context.slots.declare("shell.bar", () => (
          <StatusLine app={context.app} client={window.client} column={false} />
        ));
        return reconnectFeature(window.session).install({ ...context, client: window.client });
      },
    },
    ["shell.bar"],
    { columns, settings: { statusline: { localHost: "here" } } },
  );
  cleanup.push(() => t.view.unmount());
  return {
    async text(): Promise<string> {
      await t.settle();
      return t.view.frame();
    },
    /** What the key and the palette entry do. */
    tryNow: () => t.actions.run("app.reconnect"),
  };
}
