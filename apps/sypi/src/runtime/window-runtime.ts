import { confirmFoldersTrusted } from "../config/trust.ts";
import type { SypiConfig } from "../config/schema.ts";
import type { PrivateSessions } from "../features/private/session.ts";
import { systemEntryText } from "../features/session-commands/marker.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { Store } from "../state/create-store.ts";
import { waitForRuntimeExit } from "./attach.ts";
import type { RuntimeSession } from "./connect.ts";
import { extensionOptions } from "./extension-options.ts";
import type { Arguments } from "./launch-args.ts";
import { connectRuntimeFor, runtimeFolders } from "./open.ts";
import { withWorkspaceSwitch } from "./workspace-switch.ts";

/** How one window opens its runtime, and the session that follows it through moves and lost connections. */
export function windowRuntime(window: {
  readonly args: Arguments;
  readonly client: ClientStore;
  /** What the runtime is started with: the settings of the launch. */
  readonly launched: SypiConfig["runtime"];
  readonly config: Store<SypiConfig>;
  readonly home: string;
  /** The state folder, when its runtime is this person's own. */
  readonly own: string | undefined;
  readonly privates: Pick<PrivateSessions, "named">;
}) {
  const { args, client, launched, config, home, own, privates } = window;
  const open = (
    folder: string,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<RuntimeSession> =>
    connectRuntimeFor(
      args,
      folder,
      client,
      launched.toolHeartbeatMs,
      launched.access,
      extensionOptions(config),
      (entry) => systemEntryText(config.get().session, entry),
      privates.named(sessionId),
      undefined,
      signal,
    );
  return {
    open,
    follow: (initial: RuntimeSession, pending: Promise<RuntimeSession>): RuntimeSession =>
      withWorkspaceSwitch({
        initial,
        pending,
        open,
        // Refused, never asked.
        admit: async (to) => {
          await runtimeFolders(args, to);
          await confirmFoldersTrusted(config.get().projectConfig.requireTrust, home, [to]);
        },
        released: async () => (own === undefined ? undefined : waitForRuntimeExit(own)),
        notices: client,
      }),
  };
}
