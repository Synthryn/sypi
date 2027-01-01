import { existsSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sypiHome } from "../config/home.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { FixtureScriptName } from "../testing/fixture/index.ts";
import type { SystemText } from "./adapter.ts";
import { takeStartupNotices } from "../../../../packages/runtime/src/storage/startup-notices.ts";
import {
  accessProblem,
  accessRule,
  makePrivateDirectory,
} from "../../../../packages/protocol/src/private-access.ts";
import { LastingFailure } from "../../../../packages/client/src/lasting-failure.ts";
import { installNetworkProxy } from "../../../../packages/runtime/src/network-proxy.ts";
import { networkStamp } from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import {
  attachOrStartRuntime,
  beginEarlyLaunch,
  connectedRuntime,
  findRuntimeEntry,
  runtimeAlive,
  type RuntimeEndpoint,
  takeEarlyLaunch,
  waitForRuntimeExit,
} from "./attach.ts";
import type { RuntimeSession } from "./connect.ts";
import { homeQuitChoice } from "./leave.ts";
import { postNoticeWhenOpen } from "./pending.ts";
import type { NamedSession } from "./named-session.ts";
import {
  openCurrent,
  openPastOlder,
  runtimeStaleness,
  staleNotice,
  type Staleness,
} from "./upgrade.ts";
import type { ExtensionsOptions } from "./extensions-peer.ts";
import { requireApart, runtimeArguments, type Arguments, type ToolAccess } from "./launch-args.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

/** The runtime state lives in the SyPi home, shared with `pnpm run start`, so both clients attach to one runtime. */
export function defaultStateDirectory(env: NodeJS.ProcessEnv): string {
  return join(sypiHome(env), "state");
}

/**
 * The private state directory, created unless it is someone else's; the runtime refuses symlinked
 * paths (macOS /tmp, /var), so it is the physical one.
 */
export function stateDirectoryFor(args: Arguments): string {
  const state = resolve(args.stateDirectory ?? defaultStateDirectory(process.env));
  if (!args.connectOnly) makePrivateDirectory(state);
  else if (!existsSync(state)) return state;
  return realPath(state);
}

function requirePrivate(state: string): void {
  if (accessProblem(state, lstatSync(state), 0o700) !== undefined)
    throw new LastingFailure(`${state} must be yours and closed to others (${accessRule("0700")})`);
}

/**
 * The state folder of the runtime this run uses, and `own` when this run may write into it: someone
 * else's (`--connect`) is left as it is. A folder no session can open in is refused here, before
 * anything is asked or drawn. Neither for a scripted fixture run.
 */
export async function runtimeFolders(
  args: Arguments,
  workspace: string,
  fixture?: string,
): Promise<{ readonly state?: string; readonly own?: string }> {
  if (fixture !== undefined) return {};
  const state = stateDirectoryFor(args);
  if (args.connectOnly) {
    await connectedRuntime(state);
    // Only a runtime on this machine keeps its state here; a relay holds no lock, and the paths are
    // those of the machine it leads to.
    if (runtimeAlive(state)) requireApart(state, workspace);
    return { state };
  }
  requireApart(state, workspace);
  return { state, own: state };
}

/** Starts the runtime before the screen is built; the first attach takes it over. */
export function beginRuntime(
  args: Arguments,
  stateDirectory: string,
  workspace: string,
  runtime: { readonly toolHeartbeatMs: number; readonly access: ToolAccess },
): void {
  if (args.connectOnly) return;
  beginEarlyLaunch(
    stateDirectory,
    workspace,
    runtimeArguments(
      stateDirectory,
      workspace,
      runtime.toolHeartbeatMs,
      args.fixtureProvider,
      runtime.access,
      args.fixtureScenario,
    ),
  );
}

export async function connectRuntimeFor(
  args: Arguments,
  workspace: string,
  client: ClientStore,
  toolHeartbeatMs: number,
  access: ToolAccess,
  extensions: Omit<ExtensionsOptions, "checkout">,
  systemText: SystemText,
  /** The session to open instead of the one the runtime picks for the folder. */
  named?: NamedSession,
  // What the runtime repaired while starting; a caller without a transcript says it elsewhere.
  notice: (text: string) => void = (text) => postNoticeWhenOpen(client, text),
  /** Set by a window that comes back to its runtime: gives the try up. */
  signal?: AbortSignal,
): Promise<RuntimeSession> {
  const stateDirectory = stateDirectoryFor(args);
  // A runtime started in a folder others can read only refuses, so none is started for it again and again.
  if (signal !== undefined && !args.connectOnly) requirePrivate(stateDirectory);
  if (!args.connectOnly) requireApart(stateDirectory, workspace);
  const runtimeArgs = runtimeArguments(
    stateDirectory,
    workspace,
    toolHeartbeatMs,
    args.fixtureProvider,
    access,
    args.fixtureScenario,
  );
  // Not static imports: the connection and package-catalog code (a hundred modules) loads while
  // the runtime starts, so the screen can be drawn before either is done.
  const open = (): Promise<RuntimeSession> => {
    const modules = Promise.all([import("./connect.ts"), import("./extensions-artifact.ts")]);
    // Runs while the launcher still holds the launch lease, so the runtime it started stays ours.
    const attach = async (endpoint: RuntimeEndpoint): Promise<RuntimeSession> => {
      const [{ connectRuntime }, { findCheckout }] = await modules;
      const checkout = findCheckout(dirname(fileURLToPath(import.meta.url)));
      return connectRuntime(
        endpoint,
        workspace,
        client,
        { ...extensions, checkout },
        systemText,
        args.connectOnly ? homeQuitChoice(sypiHome(process.env)) : undefined,
        named,
        signal,
      );
    };
    if (args.connectOnly) return connectedRuntime(stateDirectory).then(attach);
    return (
      takeEarlyLaunch(stateDirectory, workspace, runtimeArgs, attach) ??
      attachOrStartRuntime(stateDirectory, workspace, runtimeArgs, undefined, attach, signal)
    );
  };
  // A runtime keeps the proxy choice it started with, so one started with another is replaced too.
  const proxy = access.tuning?.["networkProxy"];
  const proxySetting = typeof proxy === "string" ? proxy : "";
  // This process fetches too (version check, notification webhooks): same proxy as the runtime.
  installNetworkProxy(proxySetting);
  const network = networkStamp(proxySetting, process.env);
  let staleness: Staleness | undefined;
  const { session, stale } = await openCurrent({
    // Someone else's runtime is never asked to leave.
    open: args.connectOnly
      ? open
      : () => openPastOlder(stateDirectory, () => fileURLToPath(findRuntimeEntry()), open),
    current: () => {
      // Possibly on another machine.
      if (args.connectOnly) return true;
      let entry: URL;
      try {
        entry = findRuntimeEntry();
      } catch {
        return true; // nothing built here, so there is no other build to switch to
      }
      staleness = runtimeStaleness(stateDirectory, fileURLToPath(entry), network);
      return staleness === undefined;
    },
    released: () => waitForRuntimeExit(stateDirectory),
  });
  if (args.connectOnly) {
    // The protocol carries no host name, so the folder is what says where this session runs.
    if (signal === undefined)
      notice(
        `Connected to the runtime at ${stateDirectory}. SyPi never stops or replaces it: /restart starts only this window again, and quitting stops at most the work you started here. Its settings apply to your work too, not yours, such as offline mode, masking and model roles.`,
      );
    return session; // its startup notices are for its own windows, which each show them once
  }
  if (stale !== undefined && staleness !== undefined)
    postNoticeWhenOpen(client, staleNotice(staleness, stale));
  for (const text of takeStartupNotices(stateDirectory)) notice(`[SyPi warning] ${text}`);
  return session;
}

/** A scripted fixture's name, checked. */
export async function fixtureName(name: string): Promise<FixtureScriptName> {
  // Not a static import: only a run that asks for a fixture pays for loading the fixtures.
  const { FIXTURE_NAMES, isFixtureName } = await import("../testing/fixture/index.ts");
  if (!isFixtureName(name)) {
    throw new Error(`unknown fixture "${name}"; available: ${FIXTURE_NAMES.join(", ")}`);
  }
  return name;
}

/**
 * Shows the runtime with its model, so the header is never attached yet unnamed, then keeps the
 * profile label in the store equal to the one the session reports.
 */
export async function showRuntime<
  S extends { readonly runtime?: { readonly profile: string } | undefined },
>(
  client: { subscribe(listener: () => void): () => void },
  session: { readonly status: { readonly profile: string } },
  store: { set(update: (current: S) => S): void },
  real: RuntimeSession,
): Promise<void> {
  const model = await real.models.current();
  const level = model === undefined ? undefined : (await real.models.controls())?.effort;
  const runtime = { ...real.status, ...(model && { model }), ...(level && { effort: level }) };
  store.set((current) => ({ ...current, runtime }));
  client.subscribe(() => {
    const { profile } = session.status;
    store.set((current) =>
      current.runtime === undefined || current.runtime.profile === profile
        ? current
        : { ...current, runtime: { ...current.runtime, profile } },
    );
  });
}
