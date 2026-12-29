import { packConfig } from "../../config/domains/storage.ts";
import { fastCommand, TIER_CONTROLS } from "../../config/domains/model-tuning.ts";
import { modelTiers } from "../../../../../packages/protocol/src/model-controls.ts";
import type { Settings } from "../../config/settings.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import { userMessages } from "../prompt-history/model.ts";

export const SESSION_RETRY = "session.retry";
export const SESSION_PIN = "session.pin";
const SESSION_UNPIN = "session.unpin";
const SESSION_EXPORT = "session.export";
export const MODEL_FAST = "model.fast";
/** The tier `/fast` turns on, per picker provider id, with the tier family the protocol knows it by. */
const FAST: Readonly<
  Record<string, { tier: string; family: "openai" | "anthropic" | "google" | "fireworks" }>
> = {
  openai: { tier: "priority", family: "openai" },
  anthropic: { tier: "fast", family: "anthropic" },
  "generate-content": { tier: "priority", family: "google" },
  fireworks: { tier: "priority", family: "fireworks" },
};

/**
 * `/retry` sends the last message of yours again, `/pin` and `/unpin` mark the open session in the
 * library. Each reuses what the pointer already does (the Retry item, the library pin), so a
 * keyboard or an SSH link reaches it, and all are off in the slash list until
 * `commands.<id>.hidden=false`. `/fast` exists only while `models.fastCommand` is on: it flips the
 * fast tier setting of the provider of the model in use, and says so instead of saving a tier that
 * provider or that model does not take.
 */
export function sessionSlashFeature(deps: {
  readonly control: RuntimeControl;
  readonly settings: Settings;
  readonly models: Pick<ModelsSource, "models">;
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
      let stopFast: (() => void) | undefined;
      const syncFast = () => {
        if (!deps.settings.get(fastCommand)) {
          stopFast?.();
          stopFast = undefined;
          return;
        }
        stopFast ??= actions.provide({
          id: MODEL_FAST,
          title: "Toggle fast mode",
          slash: ["fast"],
          async run(argument) {
            const listing = await deps.models.models().catch(() => undefined);
            const current = listing?.ok
              ? listing.models.find((entry) => entry.key === listing.current)
              : undefined;
            if (current === undefined) return { ok: false, reason: words().fastNoModel };
            const fast = FAST[current.provider];
            const control = TIER_CONTROLS.find((own) => own.provider === current.provider);
            if (fast === undefined || control === undefined)
              return { ok: false, reason: fill(words().fastNone, { provider: current.provider }) };
            const { tier } = fast;
            if (!modelTiers(fast.family, current.model).some(({ id }) => id === tier))
              return {
                ok: false,
                reason: fill(words().fastRefused, { model: current.model, tier }),
              };
            const asked = argument?.trim().toLowerCase();
            const on =
              asked === "on"
                ? true
                : asked === "off"
                  ? false
                  : deps.settings.get(control.setting) !== tier;
            const value = on ? tier : "unset";
            if (!deps.settings.set(control.setting, value, "global").ok)
              deps.settings.set(control.setting, value, "live");
            const vars = { provider: current.provider, tier };
            return { ok: true, message: fill(on ? words().fastOn : words().fastOff, vars) };
          },
        });
      };
      syncFast();
      const stopWatching = config.subscribe(syncFast);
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
          id: SESSION_EXPORT,
          title: "Export session to HTML",
          slash: ["export"],
          async run(argument) {
            const id = client.get().activeSessionId;
            const ui = config.get().library;
            const pack = deps.control.library?.pack;
            if (id === undefined || pack === undefined)
              return { ok: false, reason: ui.packUnavailable };
            const name = argument?.trim() || `sypi-session-${id.slice(0, 8)}`;
            const result = await pack.pack(
              id,
              name.endsWith(".html") ? name : `${name}.html`,
              packConfig((definition) => deps.settings.get(definition)),
            );
            if (!result.ok)
              return { ok: false, reason: fill(ui.packFailed, { reason: result.reason }) };
            const { path, messages, files } = result.value;
            return { ok: true, message: fill(ui.packDone, { path, messages, files }) };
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
        stopWatching,
        () => stopFast?.(),
      ];
      return () => {
        for (const step of undo) step();
      };
    },
  };
}
