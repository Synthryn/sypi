import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import type { SandboxMode } from "../commands/sandbox.ts";
import { onPath } from "../mcp/project-file.ts";
import type { BundleHookRun } from "./bundle-hooks.ts";
import {
  scanBundles,
  type Bundle,
  type BundleHookEvent,
  type BundleProblem,
} from "./bundle-dirs.ts";

/** What a person agreed to: bundle id -> the fingerprint of the exact contents they reviewed. */
export interface BundleConsent {
  read(): Readonly<Record<string, string>>;
  write(next: Readonly<Record<string, string>>): void;
}

/** Where a bundle's MCP servers are kept; the host adds them only after consent and removes them with it. */
export interface BundleMcpSink {
  /** The ids of the servers configured now. */
  list(): Promise<readonly string[]>;
  save(
    server: { readonly id: string; readonly name: string } & (
      | {
          readonly kind: "stdio";
          readonly command: string;
          readonly argv: readonly string[];
          readonly env: Readonly<Record<string, string>>;
        }
      | { readonly kind: "remote"; readonly url: string }
    ),
  ): Promise<{ readonly ok: boolean; readonly reason?: string }>;
  remove(id: string): Promise<unknown>;
}

export interface BundleView {
  readonly bundle: Bundle;
  /** `enabled` only while the stored consent matches the bundle's contents exactly. */
  readonly state: "disabled" | "enabled";
  /** Consent was given for different contents: the bundle changed and needs a new review. */
  readonly changed: boolean;
}

type BundleResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface BundleHost {
  /** Reads the folders; runs and connects nothing. */
  list(): { readonly bundles: readonly BundleView[]; readonly problems: readonly BundleProblem[] };
  /** Agrees to the bundle whose reviewed contents hash to `fingerprint`; only then do its parts start. */
  enable(id: string, fingerprint: string): Promise<BundleResult>;
  disable(id: string): Promise<BundleResult>;
  /** Stops the servers of bundles that are not agreed to (or changed since); call once at start. */
  reconcile(): Promise<void>;
  /** Skill folders and prompt folders of the agreed bundles. */
  skillRoots(): string[];
  promptDirectories(): string[];
  /** Runs the agreed bundles' hooks for `event`. */
  run(
    event: BundleHookEvent,
    payload: Readonly<Record<string, unknown>>,
    where: {
      readonly workspace: string;
      readonly sandbox: SandboxMode;
      readonly signal?: AbortSignal;
    },
  ): Promise<BundleHookRun[]>;
}

// Server ids allow only the characters a bundle name has, so no separator is free: a fixed-width digest
// of the bundle id keeps `x@m` and `x-m` (and their servers) apart.
const prefixOf = (id: string): string =>
  `bundle-${createHash("sha256").update(id).digest("hex").slice(0, 12)}-`;
const OWNED = /^bundle-[0-9a-f]{12}-/;
const serverId = (bundle: Bundle, name: string): string => `${prefixOf(bundle.id)}${name}`;

export function createBundleHost(deps: {
  readonly directories: () => readonly string[];
  readonly consent: BundleConsent;
  readonly mcp?: BundleMcpSink;
  readonly path?: () => string;
}): BundleHost {
  const views = () => {
    const scan = scanBundles(deps.directories());
    const stored = deps.consent.read();
    return {
      problems: scan.problems,
      bundles: scan.bundles.map((bundle): BundleView => {
        const agreed = stored[bundle.id];
        return {
          bundle,
          state: agreed === bundle.fingerprint ? "enabled" : "disabled",
          changed: agreed !== undefined && agreed !== bundle.fingerprint,
        };
      }),
    };
  };
  const enabled = (): Bundle[] =>
    views()
      .bundles.filter((v) => v.state === "enabled")
      .map((v) => v.bundle);

  const dropServers = async (bundle: Bundle): Promise<void> => {
    if (deps.mcp === undefined) return;
    const mine = new Set(bundle.mcpServers.map((s) => serverId(bundle, s.name)));
    for (const id of await deps.mcp.list()) if (mine.has(id)) await deps.mcp.remove(id);
  };

  return {
    list: views,
    async enable(id, fingerprint) {
      const view = views().bundles.find((v) => v.bundle.id === id);
      if (view === undefined) return { ok: false, reason: `No bundle ${id}` };
      const { bundle } = view;
      if (bundle.fingerprint !== fingerprint)
        return { ok: false, reason: `${id} changed since it was reviewed; review it again` };
      const sink = deps.mcp;
      if (bundle.mcpServers.length > 0 && sink === undefined)
        return {
          ok: false,
          reason:
            "This bundle has MCP servers, which would be added to the other runtime's list; start SyPi without --connect to use it",
        };
      const search = deps.path?.() ?? process.env["PATH"] ?? "";
      for (const server of bundle.mcpServers) {
        if (sink === undefined) break;
        const spawn =
          server.kind === "remote"
            ? undefined
            : isAbsolute(server.command)
              ? server.command
              : onPath(server.command, search);
        if (server.kind === "stdio" && spawn === undefined) {
          await dropServers(bundle);
          return {
            ok: false,
            reason: `MCP server ${server.name}: "${server.command}" was not found on the PATH`,
          };
        }
        const saved = await sink.save({
          id: serverId(bundle, server.name),
          name: `${bundle.name}: ${server.name}`,
          ...(server.kind === "remote"
            ? { kind: "remote" as const, url: server.url }
            : {
                kind: "stdio" as const,
                command: spawn as string,
                argv: server.argv,
                env: server.env,
              }),
        });
        if (!saved.ok) {
          await dropServers(bundle);
          return {
            ok: false,
            reason: `MCP server ${server.name}: ${saved.reason ?? "was not saved"}`,
          };
        }
      }
      deps.consent.write({ ...deps.consent.read(), [id]: fingerprint });
      return { ok: true };
    },
    async disable(id) {
      const { [id]: _gone, ...rest } = deps.consent.read();
      deps.consent.write(rest);
      // By prefix, so a bundle that was not scanned this run still loses its servers.
      if (deps.mcp !== undefined) {
        const prefix = prefixOf(id);
        for (const server of await deps.mcp.list())
          if (server.startsWith(prefix)) await deps.mcp.remove(server);
      }
      return { ok: true };
    },
    async reconcile() {
      // A scanned bundle's servers live only while it is agreed to as it is now. A bundle not scanned
      // this run (another --plugin-dir, an unreadable folder) keeps them while its consent stands;
      // servers of a bundle with no consent at all are removed.
      if (deps.mcp === undefined) return;
      const keep = new Set<string>();
      const prefixes = views().bundles.map((v) => {
        if (v.state === "enabled")
          for (const s of v.bundle.mcpServers) keep.add(serverId(v.bundle, s.name));
        return prefixOf(v.bundle.id);
      });
      const consented = Object.keys(deps.consent.read()).map(prefixOf);
      for (const id of await deps.mcp.list()) {
        if (keep.has(id)) continue;
        const owned = OWNED.exec(id)?.[0];
        if (owned === undefined) continue;
        if (prefixes.includes(owned) || !consented.includes(owned)) await deps.mcp.remove(id);
      }
    },
    skillRoots: () => enabled().flatMap((b) => b.skillDirectories),
    promptDirectories: () => enabled().flatMap((b) => b.promptDirectories),
    // Not a static import: only a hook run needs the command runner and the sandbox.
    run: async (event, payload, where) =>
      (await import("./bundle-hooks.ts")).runBundleHooks(
        enabled().flatMap((b) => b.hooks),
        event,
        payload,
        where,
      ),
  };
}
