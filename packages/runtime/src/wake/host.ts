import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
  ContributionDelivery,
  ContributionRecord,
} from "../../../protocol/src/plugin-contribution-snapshot.ts";
import type { PublicClientNode } from "../../../protocol/src/public-session-nodes.ts";
import { setAside } from "../storage/set-aside.ts";
import { systemTimers, Wakes, type Wake, type WakeTimers } from "./wakes.ts";

const NODE = /^wake:(\d{1,16}):([a-z][a-z0-9-]{0,63})$/u;
const MAX_TEXT = 200;

/** A wake that runs more than this after its time was due while nothing was watching: it is late. */
export const LATE_AFTER_MS = 30_000;
/** The least time between two wake runs of one view. */
export const MIN_GAP_MS = 5_000;
/** After this many failures in a row a view's wakes are held until the runtime restarts. */
const MAX_FAILURES = 5;

export interface WakeViews {
  records(): readonly ContributionRecord[];
  deliveries(): readonly { readonly deliveryId: string; readonly delivery: ContributionDelivery }[];
  subscribe(listener: () => void): () => void;
  profileId(): string;
  /** Runs a package command with `text` as its argument, only in `expected.profileId` and for a package of `expected.origin` ("" is any). */
  run(
    packageId: string,
    name: string,
    text: string,
    expected: { readonly profileId: string; readonly origin: string },
  ): Promise<unknown>;
}

/** A wake belongs to one view of one package (and its origin) in the profile that registered it. */
const keyOf = (profileId: string, packageId: string, viewId: string, origin: string): string =>
  JSON.stringify([profileId, packageId, viewId, origin]);
const partsOf = (key: string) => {
  const parts: readonly unknown[] = JSON.parse(key);
  const part = (index: number): string => {
    const value = parts[index];
    return typeof value === "string" ? value : "";
  };
  return { profileId: part(0), packageId: part(1), viewId: part(2), origin: part(3) };
};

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

/**
 * Reads the kept wakes. A two-part key (`[package, view]`) names no profile: the wake is adopted by
 * `profileId`, the one the runtime serves on this start, and matches any origin.
 */
function load(
  file: string,
  profileId: string,
  onProblem: ((message: string) => void) | undefined,
): Record<string, Wake> {
  const out: Record<string, Wake> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object") throw new SyntaxError("not an object");
    for (const [key, wake] of Object.entries(parsed)) {
      if (
        wake === null ||
        typeof wake !== "object" ||
        typeof (wake as Wake).at !== "number" ||
        typeof (wake as Wake).command !== "string" ||
        typeof (wake as Wake).text !== "string"
      )
        continue;
      let parts: unknown;
      try {
        parts = JSON.parse(key);
      } catch {
        onProblem?.(`a wake in ${file} has a key that is not JSON and was skipped`);
        continue;
      }
      if (!Array.isArray(parts) || !parts.every((part) => typeof part === "string")) continue;
      if (parts.length === 2)
        out[keyOf(profileId, parts[0] ?? "", parts[1] ?? "", "")] = wake as Wake;
      else if (parts.length === 4) out[key] = wake as Wake;
    }
    return out;
  } catch (error) {
    // Only a damaged file is set aside; one that cannot be read throws rather than be overwritten.
    if (!(error instanceof SyntaxError)) throw error;
    const aside = setAside(file);
    onProblem?.(`wakes file was damaged and was set aside as ${aside}`);
    return {};
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The origin of the package a view belongs to: its record's, or the package's only one; else unknown (""). */
function originOf(views: WakeViews, packageId: string, generation: string): string {
  const mine = views.records().filter((record) => record.package.id === packageId);
  const exact = mine.find((record) => record.key.generation === generation);
  if (exact !== undefined) return exact.package.origin;
  const origins = new Set(mine.map((record) => record.package.origin));
  return origins.size === 1 ? (origins.values().next().value ?? "") : "";
}

/** The newest delivery of every package view in the open profile; a notification is not a view. */
function newestViews(
  views: WakeViews,
): Map<string, { deliveryId: string; root: PublicClientNode }> {
  const newest = new Map<string, { deliveryId: string; root: PublicClientNode }>();
  const profileId = views.profileId();
  for (const { deliveryId, delivery } of views.deliveries()) {
    if (delivery.kind === "notification") continue;
    const { pluginId, pluginGeneration, viewId } = delivery.view.scope;
    const origin = originOf(views, pluginId, pluginGeneration);
    newest.set(keyOf(profileId, pluginId, viewId, origin), {
      deliveryId,
      root: delivery.view.root,
    });
  }
  return newest;
}

/**
 * The runtime's shared "wake at" for plugins (docs/plugin-sdk.md, Wake at): runs a package's command
 * when the time in its view comes, with or without a client attached. A wake survives a restart, and
 * an overdue one runs once, as soon as the command is available.
 */
export function startWakeHost(deps: {
  readonly views: WakeViews;
  /** Where registrations are kept between runs; omitted keeps them in memory only. */
  readonly file?: string;
  readonly timers?: WakeTimers;
  readonly onLate?: (packageId: string, command: string, dueAt: number) => void;
  /** A due wake that cannot run yet is kept; this says why, once per change of reason. */
  readonly onHeld?: (packageId: string, command: string, reason: string) => void;
  /** A wake file that was set aside, a wake that could not be kept, a wake command that failed. */
  readonly onProblem?: (message: string) => void;
}): () => void {
  const { views, file } = deps;
  const timers = deps.timers ?? systemTimers;
  /** Due wakes that cannot run yet (package not ready, profile not open): retried as the registry changes. */
  const waiting = new Map<string, Wake>();
  /** The reason last reported for a held wake. */
  const reported = new Map<string, string>();
  /** The delivery that held the wake a package's command was last run for: its wake is spent. */
  const spent = new Map<string, string>();
  /** Per view: when its command was last run, and how often in a row it failed. */
  const ran = new Map<string, number>();
  const failures = new Map<string, number>();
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
    } catch (error) {
      // The wake still runs while the runtime lives; say once that it will not survive a restart.
      deps.onProblem?.(`wakes cannot be kept: ${describe(error)}`);
    }
  };
  /** Why the wake cannot run now, or undefined when its package offers the command in its profile. */
  const blocked = (key: string, wake: Wake): string | undefined => {
    const { profileId, packageId, origin } = partsOf(key);
    if ((failures.get(key) ?? 0) >= MAX_FAILURES)
      return `it failed ${MAX_FAILURES} times in a row and waits for a restart`;
    if (profileId !== views.profileId()) return `profile ${profileId} is not the open profile`;
    const mine = views
      .records()
      .filter(
        (record) =>
          record.package.id === packageId && (origin === "" || record.package.origin === origin),
      );
    if (mine.length === 0) return "the package is not installed, is disabled or is not loaded yet";
    const live = mine.filter((record) => record.state === "eligible");
    if (live.length === 0) return `the package is ${mine[0]?.state ?? "unavailable"}`;
    const offers = live.some(
      (record) => record.descriptor.kind === "command" && record.descriptor.name === wake.command,
    );
    return offers ? undefined : `the package does not offer /${wake.command}`;
  };
  const run = (key: string, wake: Wake) => {
    const { profileId, packageId, origin } = partsOf(key);
    const reason = blocked(key, wake);
    if (reason !== undefined) {
      waiting.set(key, wake);
      if (reported.get(key) !== reason) {
        reported.set(key, reason);
        deps.onHeld?.(packageId, wake.command, reason);
      }
      return;
    }
    reported.delete(key);
    const newest = newestViews(views).get(key);
    if (newest !== undefined) spent.set(key, newest.deliveryId);
    if (timers.now() - wake.at > LATE_AFTER_MS) deps.onLate?.(packageId, wake.command, wake.at);
    ran.set(key, timers.now());
    void views.run(packageId, wake.command, wake.text, { profileId, origin }).then(
      () => failures.delete(key),
      (error: unknown) => {
        failures.set(key, (failures.get(key) ?? 0) + 1);
        deps.onProblem?.(`wake ${packageId}/${wake.command} failed: ${describe(error)}`);
      },
    );
  };
  const wakes = new Wakes(timers, (key, wake) => {
    run(key, wake);
    save();
  });
  for (const [key, wake] of Object.entries(
    file === undefined || !existsSync(file) ? {} : load(file, views.profileId(), deps.onProblem),
  ))
    wakes.set(key, wake);
  // An existing file is rewritten on the first save, so a wake adopted from an older file is kept under its profile.
  saved =
    file !== undefined && existsSync(file)
      ? ""
      : JSON.stringify(Object.fromEntries(wakes.entries()));

  function sync(): void {
    for (const [key, wake] of waiting) {
      if (blocked(key, wake) !== undefined) continue;
      waiting.delete(key);
      run(key, wake);
    }
    for (const [key, item] of newestViews(views)) {
      if (spent.get(key) === item.deliveryId) continue;
      // A newer publication is the package's current answer: it replaces what was spent or held.
      spent.delete(key);
      waiting.delete(key);
      reported.delete(key);
      const wake = wakeOf(item.root);
      const earliest = (ran.get(key) ?? -MIN_GAP_MS) + MIN_GAP_MS;
      wakes.set(key, wake && wake.at < earliest ? { ...wake, at: earliest } : wake);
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
