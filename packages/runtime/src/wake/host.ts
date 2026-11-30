import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
  ContributionDelivery,
  ContributionRecord,
} from "../../../protocol/src/plugin-contribution-snapshot.ts";
import type { PublicClientNode } from "../../../protocol/src/public-session-contract.ts";
import { systemTimers, Wakes, type Wake, type WakeTimers } from "./wakes.ts";

const NODE = /^wake:(\d{1,16}):([a-z][a-z0-9-]{0,63})$/u;
const MAX_TEXT = 200;

/** A wake that runs more than this after its time was due while nothing was watching: it is late. */
export const LATE_AFTER_MS = 30_000;

/** What the host reads of the installed packages and the one thing it does to them. */
export interface WakeViews {
  records(): readonly ContributionRecord[];
  deliveries(): readonly { readonly deliveryId: string; readonly delivery: ContributionDelivery }[];
  /** Calls `listener` whenever the registry or a published view changes. */
  subscribe(listener: () => void): () => void;
  /** Runs a package command with `text` as its argument. */
  run(packageId: string, name: string, text: string): Promise<unknown>;
}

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

/** The newest delivery of every package view; a notification is not a view. */
function newestViews(
  views: WakeViews,
): Map<string, { deliveryId: string; root: PublicClientNode }> {
  const newest = new Map<string, { deliveryId: string; root: PublicClientNode }>();
  for (const { deliveryId, delivery } of views.deliveries()) {
    if (delivery.kind === "notification") continue;
    const { pluginId, viewId } = delivery.view.scope;
    newest.set(keyOf(pluginId, viewId), { deliveryId, root: delivery.view.root });
  }
  return newest;
}

/**
 * The runtime's shared "wake at" for plugins (docs/plugin-sdk.md, Wake at). A package publishes a view
 * holding a text node `wake:<epoch ms>:<command>`; one timer waits for the earliest such time over
 * every package, and when it comes the runtime runs that package's command with the node's text,
 * with or without a client attached. The registrations are kept in `file`, so a wake survives a
 * restart; one that is overdue runs once, as soon as the package's command is available, and is
 * reported late through `onLate` when it was due long before. No wake, no timer.
 */
export function startWakeHost(deps: {
  readonly views: WakeViews;
  /** Where registrations are kept between runs; omitted keeps them in memory only. */
  readonly file?: string;
  readonly timers?: WakeTimers;
  readonly onLate?: (packageId: string, command: string, dueAt: number) => void;
}): () => void {
  const { views, file } = deps;
  const timers = deps.timers ?? systemTimers;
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
      // A wake that cannot be kept still runs while the runtime lives.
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
    const newest = newestViews(views).get(key);
    if (newest !== undefined) spent.set(key, newest.deliveryId);
    if (timers.now() - wake.at > LATE_AFTER_MS) deps.onLate?.(packageId, wake.command, wake.at);
    void views.run(packageId, wake.command, wake.text).catch(() => undefined);
  };
  const wakes = new Wakes(timers, (key, wake) => {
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
    for (const [key, item] of newestViews(views)) {
      if (spent.get(key) === item.deliveryId) continue;
      // A newer publication is the package's current answer: it replaces what was spent or held.
      spent.delete(key);
      waiting.delete(key);
      wakes.set(key, wakeOf(item.root));
    }
    save();
  }
  const stop = views.subscribe(sync);
  sync();
  return () => {
    stop();
    wakes.dispose();
  };
}
