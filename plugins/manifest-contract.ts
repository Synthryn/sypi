import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { COMMAND_ALIASES } from "../apps/sypi/src/actions/aliases.ts";
import { defaultMeta } from "../apps/sypi/src/actions/defaults.ts";
import { defaultConfig } from "../apps/sypi/src/config/schema.ts";
import { isContributionDescriptor } from "../packages/protocol/src/plugin-contribution-validation.ts";
import { portableContributionMode } from "../packages/protocol/src/plugin-contribution-contract.ts";
import { clientModules } from "../apps/sypi/src/client-extensions/modules.ts";
import { validatePluginManifestGraph } from "../packages/runtime/src/plugins/manifest.ts";

interface Manifest {
  readonly identity: { readonly id: string };
  readonly commands: readonly { readonly name: string; readonly aliases?: readonly string[] }[];
  readonly tools: readonly { readonly contributionId: string }[];
  readonly hooks?: readonly {
    readonly event: string;
    readonly includeText?: boolean;
    readonly includeResults?: boolean;
  }[];
  readonly ui?: { readonly layouts?: readonly unknown[]; readonly modes?: readonly string[] };
  readonly clientSurfaces?: {
    readonly module?: string;
    readonly pages: readonly { readonly slash: readonly string[] }[];
    readonly terminals?: readonly unknown[];
  };
}
interface Declared {
  readonly kind: string;
  readonly contributionId: string;
  readonly name?: string;
  readonly phase?: string;
  readonly includeText?: true;
  readonly includeResults?: true;
}

/** Slash names the host already answers to, and every sibling package's commands and aliases. */
function claimed(own: string): Set<string> {
  const names = new Set([
    ...defaultMeta(defaultConfig("/tmp/home").keys).flatMap((action) => action.slash ?? []),
    ...Object.values(COMMAND_ALIASES).flat(),
  ]);
  const plugins = join(dirname(fileURLToPath(import.meta.url)));
  for (const id of readdirSync(plugins).filter((name) => name !== own)) {
    try {
      const other = JSON.parse(readFileSync(join(plugins, id, "sypi-plugin.json"), "utf8")) as {
        commands?: Manifest["commands"];
        clientSurfaces?: Manifest["clientSurfaces"];
      };
      for (const { name, aliases } of other.commands ?? [])
        [name, ...(aliases ?? [])].forEach((n) => names.add(n));
      for (const page of other.clientSurfaces?.pages ?? []) page.slash.forEach((n) => names.add(n));
    } catch {
      // Not a package directory.
    }
  }
  return names;
}

/**
 * What the live host refuses, checked with the host's own validators: the whole manifest as the
 * installer reads it, every declaration the plugin sends, declarations matching the manifest, and
 * slash names that no other command already holds (the host drops a shadowed command silently).
 */
export function checkManifest(manifest: Manifest, declarations?: readonly Declared[]): void {
  const graph = validatePluginManifestGraph(
    [manifest as never],
    [(manifest as never as { identity: never }).identity],
  );
  expect(graph).toMatchObject({ status: "disclosed" });
  if (declarations) checkDeclarations(manifest, declarations);
  const taken = claimed(manifest.identity.id);
  for (const { name, aliases } of manifest.commands ?? [])
    for (const slash of [name, ...(aliases ?? [])])
      expect(taken.has(slash), `/${slash} is already a command or alias`).toBe(false);
  checkModes(manifest);
  if (manifest.clientSurfaces !== undefined) {
    // The client half must ship with the client, and a page's slash names are as taken as a command's.
    if (manifest.clientSurfaces.module !== undefined)
      expect(
        Object.hasOwn(clientModules, manifest.clientSurfaces.module),
        `no client module "${manifest.clientSurfaces.module}" ships with the client`,
      ).toBe(true);
    for (const slash of manifest.clientSurfaces.pages.flatMap((page) => page.slash))
      expect(taken.has(slash), `/${slash} is already a command, alias or page`).toBe(false);
  }
}

/**
 * Portable UI (views, notifications, menus, status, pages that name a view) is drawn by the host in
 * both modes. A client module, terminal or layout is drawn by the package, so its manifest must say
 * where: `ui.modes` of `["full"]`, or including `"minimal"` once the client ships that variant.
 */
function checkModes(manifest: Manifest): void {
  const { module, terminals } = manifest.clientSurfaces ?? {};
  const layouts = manifest.ui?.layouts ?? [];
  const modes = manifest.ui?.modes;
  if (module === undefined && (terminals ?? []).length === 0 && layouts.length === 0) return;
  expect(
    modes,
    'draws its own UI (client module, terminal or layout): set ui.modes to ["full"], or add "minimal" with a Minimal variant',
  ).toBeDefined();
  if (!modes?.includes("minimal")) return;
  expect(layouts.length, 'a layout has no Minimal variant: use ui.modes ["full"]').toBe(0);
  if (module !== undefined)
    expect(
      clientModules[module]?.minimal,
      `client module "${module}" ships no Minimal variant: use ui.modes ["full"]`,
    ).toBe(true);
}

function checkDeclarations(manifest: Manifest, declarations: readonly Declared[]): void {
  for (const descriptor of declarations)
    expect(
      isContributionDescriptor(descriptor, portableContributionMode),
      `${descriptor.kind} ${descriptor.contributionId}`,
    ).toBe(true);
  const sent = (kind: string) =>
    declarations.filter((item) => item.kind === kind).map((item) => item.contributionId);
  expect(sent("command")).toEqual(
    (manifest.commands ?? []).map((command) => (command as never as { id: string }).id),
  );
  expect(declarations.filter((item) => item.kind === "command").map((item) => item.name)).toEqual(
    (manifest.commands ?? []).map((command) => command.name),
  );
  expect(sent("tool")).toEqual((manifest.tools ?? []).map((tool) => tool.contributionId));
  // The host refuses an observer the reviewed hooks do not name, or one asking for text they withhold.
  for (const { kind, contributionId, phase, includeText, includeResults } of declarations)
    if (kind === "observer" || includeResults !== undefined)
      expect(
        (manifest.hooks ?? []).some(
          (hook) =>
            hook.event === phase &&
            (includeText === undefined || hook.includeText === true) &&
            (includeResults === undefined || hook.includeResults === true),
        ),
        `${kind} ${contributionId} exceeds the manifest hooks`,
      ).toBe(true);
  const ids = declarations.map((item) => item.contributionId);
  expect(new Set(ids).size).toBe(ids.length);
}
