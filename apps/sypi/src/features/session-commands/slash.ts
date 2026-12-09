import { tierOpenai } from "../../config/domains/model-tuning.ts";
import type { Settings } from "../../config/settings.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { userMessages } from "../prompt-history/model.ts";

export const SESSION_RETRY = "session.retry";
export const SESSION_PIN = "session.pin";
export const SESSION_UNPIN = "session.unpin";
export const MODEL_FAST = "model.fast";

/**
 * `/retry` sends the last message of yours again, `/pin` and `/unpin` mark the open session in the
 * library, `/fast` flips the OpenAI priority tier. Each reuses what the pointer already does (the
 * Retry item, the library pin, the tier setting), so a keyboard or an SSH link reaches it. All four
 * are off in the slash list until `commands.<id>.hidden=false`.
 */
export function sessionSlashFeature(deps: {
  readonly control: RuntimeControl;
  readonly settings: Settings;
}): Feature {
  return {
    id: "session-slash",
    install({ actions, client, config }) {
      const words = () => config.get().slashCommands;
      const setPinned = async (pinned: boolean) => {
        const id = client.get().activeSessionId;
        const session = (await deps.control.library?.list())?.find((item) => item.id === id);
        if (session === undefined) return { ok: false, reason: words().pinNone } as const;
        const result = await deps.control.library?.update(session, { pinned });
        if (result === undefined || !result.ok)
          return { ok: false, reason: result?.reason ?? words().pinNone } as const;
        return { ok: true, message: pinned ? words().pinned : words().unpinned } as const;
      };
      const undo = [
        actions.provide({
          id: SESSION_RETRY,
          title: "Retry last message",
          slash: ["retry"],
          hidden: true,
          async run() {
            const id = client.get().activeSessionId;
            const last = userMessages(client.get(), id ?? "").at(-1);
            if (last === undefined) return { ok: false, reason: words().retryNone };
            return actions.run("session.send", last.text);
          },
        }),
        actions.provide({
          id: SESSION_PIN,
          title: "Pin session",
          slash: ["pin"],
          hidden: true,
          run: () => setPinned(true),
        }),
        actions.provide({
          id: SESSION_UNPIN,
          title: "Unpin session",
          slash: ["unpin"],
          hidden: true,
          run: () => setPinned(false),
        }),
        actions.provide({
          id: MODEL_FAST,
          title: "Fast mode",
          slash: ["fast"],
          hidden: true,
          run(argument) {
            const asked = argument?.trim().toLowerCase();
            const on =
              asked === "on"
                ? true
                : asked === "off"
                  ? false
                  : deps.settings.get(tierOpenai) !== "priority";
            const value = on ? "priority" : "unset";
            if (!deps.settings.set(tierOpenai, value, "global").ok)
              deps.settings.set(tierOpenai, value, "live");
            return { ok: true, message: on ? words().fastOn : words().fastOff };
          },
        }),
      ];
      return () => {
        for (const step of undo) step();
      };
    },
  };
}
