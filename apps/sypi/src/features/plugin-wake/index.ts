import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { Feature } from "../feature.ts";
import { newestPerView } from "../plugin-views/text.ts";
import { systemTimers, Wakes, type Wake, type WakeTimers } from "./wakes.ts";

const NODE = /^wake:(\d{1,16}):([a-z][a-z0-9-]{0,63})$/u;
const MAX_TEXT = 200;

/** A wake belongs to one view of one package. */
const keyOf = (packageId: string, viewId: string): string => JSON.stringify([packageId, viewId]);
const partsOf = (key: string): [string, string] => JSON.parse(key) as [string, string];

/** The wake a view asks for: its first text node `wake:<epoch ms>:<command>`, whose text is the command's argument. */
export function wakeOf(root: PublicClientNode): Wake | undefined {
  if (root.kind === "text") {
    const found = NODE.exec(root.nodeId);
    if (found === null || root.text.length > MAX_TEXT) return undefined;
    return { at: Number(found[1]), command: found[2] ?? "", text: root.text };
  }
  if (root.kind !== "group") return undefined;
  for (const child of root.children) {
    const wake = wakeOf(child);
    if (wake !== undefined) return wake;
  }
  return undefined;
}

function load(file: string): Record<string, Wake> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, Wake] => {
        const wake: unknown = entry[1];
        return (
          wake !== null &&
          typeof wake === "object" &&
          "at" in wake &&
          typeof wake.at === "number" &&
          "command" in wake &&
          typeof wake.command === "string" &&
          "text" in wake &&
          typeof wake.text === "string"
        );
      }),
    );
  } catch {
    return {};
  }
}

/**
 * The host's shared "wake at" for plugins (docs/plugin-sdk.md, Wake at). A package publishes a view
 * holding a text node `wake:<epoch ms>:<command>`; one timer waits for the earliest such time over
 * every package, and when it comes the client runs that package's command with the node's text, as
 * if the person had typed it. The registrations are kept in `file`, so a wake survives a restart and
 * an overdue one runs as soon as the package's command is available. No wake, no timer.
 */
export function pluginWakeFeature(deps: {
  readonly views: PluginViews;
  /** Where registrations are kept between runs; omitted keeps them in memory only. */
  readonly file?: string;
  readonly timers?: WakeTimers;
}): Feature {
  return {
    id: "plugin-wake",
    install() {
      const { views, file } = deps;
      /** Due wakes whose command is not (yet) offered by the package: retried as the registry changes. */
      const waiting = new Map<string, Wake>();
      /** The delivery that held the wake a package's command was last run for: its wake is spent. */
      const spent = new Map<string, string>();
      let saved = "";

      const save = () => {
        if (file === undefined) return;
        const json = JSON.stringify({
          ...Object.fromEntries(waiting),
          ...Object.fromEntries(wakes.entries()),
        });
        if (json === saved) return;
        saved = json;
        try {
          mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
          writeFileSync(`${file}.tmp`, json, { mode: 0o600 });
          renameSync(`${file}.tmp`, file);
        } catch {
          // A wake that cannot be kept still runs this session.
        }
      };
      const offered = (key: string, wake: Wake) =>
        views
          .records()
          .some(
            (record) =>
              record.state === "eligible" &&
              record.descriptor.kind === "command" &&
              record.package.id === partsOf(key)[0] &&
              record.descriptor.name === wake.command,
          );
      const run = (key: string, wake: Wake) => {
        if (!offered(key, wake)) {
          waiting.set(key, wake);
          return;
        }
        const [packageId] = partsOf(key);
        const newest = newestPerView(views.deliveries()).find(
          (item) =>
            item.delivery.kind !== "notification" &&
            keyOf(item.delivery.view.scope.pluginId, item.delivery.view.scope.viewId) === key,
        );
        if (newest !== undefined) spent.set(key, newest.deliveryId);
        void views.run(packageId, wake.command, wake.text).catch(() => undefined);
      };
      const wakes = new Wakes(deps.timers ?? systemTimers, (key, wake) => {
        run(key, wake);
        save();
      });
      for (const [key, wake] of Object.entries(
        file === undefined || !existsSync(file) ? {} : load(file),
      ))
        wakes.set(key, wake);
      saved = JSON.stringify(Object.fromEntries(wakes.entries()));

      function sync(): void {
        for (const [key, wake] of waiting) {
          if (!offered(key, wake)) continue;
          waiting.delete(key);
          run(key, wake);
        }
        for (const item of newestPerView(views.deliveries())) {
          if (item.delivery.kind === "notification") continue;
          const key = keyOf(item.delivery.view.scope.pluginId, item.delivery.view.scope.viewId);
          if (spent.get(key) === item.deliveryId) continue;
          // A newer publication is the package's current answer: it replaces what was spent or held.
          spent.delete(key);
          waiting.delete(key);
          wakes.set(key, wakeOf(item.delivery.view.root));
        }
        save();
      }
      const stop = views.subscribe(sync);
      sync();
      return () => {
        stop();
        wakes.dispose();
      };
    },
  };
}
