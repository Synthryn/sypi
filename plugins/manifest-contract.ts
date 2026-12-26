import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
  readonly commands: readonly {
    readonly id: string;
    readonly name: string;
    readonly aliases?: readonly string[];
  }[];
  readonly tools: readonly {
    readonly contributionId: string;
    readonly consent?: { readonly readOnly?: boolean; readonly everyCall?: boolean };
  }[];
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

/**
 * Tools that run commands, write, or change what a later run sends: each call is asked on its own,
 * because a saved grant covers a tool with any arguments.
 */
const EVERY_CALL: Readonly<Record<string, readonly string[]>> = {
  "ssh-hosts": ["ssh.exec", "ssh.upload", "ssh.download", "address-write"],
  "task-runner": ["tasks.run", "tasks.service"],
  "test-runner": ["tests.run"],
  terraform: ["tf.plan", "tf.plan.destroy", "tf.apply"],
  github: [
    "github.issue.create",
    "github.issue.comment",
    "github.pr.comment",
    "github.pr.create",
    "github.pr.update",
    "github.pr.merge",
    "github.pr.checkout",
    "github.pr.review",
  ],
  "db-migrations": ["migrations.apply"],
  "dep-updates": ["deps.upgrade"],
  "http-client": ["http.request", "http.run", "http.saved.save", "http.env.set", "http.import"],
  kubernetes: ["k8s.rollout", "k8s.scale", "k8s.delete_pod", "k8s.apply"],
};

/**
 * In the packages above, every other tool is `readOnly` or listed here with the reason one grant
 * may cover later calls. No plugin tool declares a held-write view yet, so none is excused that way.
 */
const GRANTABLE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "task-runner": { "tasks.stop": "only stops a task this session started" },
  terraform: {
    "tf.validate": "starts the providers `terraform init` installed; git-tracked ones are refused",
    "tf.state.show":
      "starts the providers `terraform init` installed; git-tracked ones are refused",
    "tf.workspace.select": "changes only the selected workspace; apply asks and names it",
  },
  "db-migrations": {
    "migrations.status": "runs the project's own migration tool to read, and applies nothing",
  },
  "http-client": { "http.saved.delete": "removes a saved request; nothing is sent" },
};

/** A listed tool must keep `everyCall`; a new tool that is not read-only must pick a side. */
export function checkConsent(manifest: Pick<Manifest, "identity" | "tools">): void {
  const required = EVERY_CALL[manifest.identity.id];
  if (required === undefined) return;
  const tools = new Map(manifest.tools.map((tool) => [tool.contributionId, tool.consent]));
  for (const id of required)
    expect(tools.get(id)?.everyCall, `${id} must ask on every call`).toBe(true);
  for (const [id, consent] of tools)
    expect(
      consent?.readOnly === true ||
        consent?.everyCall === true ||
        Object.hasOwn(GRANTABLE[manifest.identity.id] ?? {}, id),
      `${id} is not readOnly: set everyCall, or list why one grant may cover later calls`,
    ).toBe(true);
}

/** Slash names the host already answers to, and every sibling package's commands and aliases. */
function claimed(own: string): Set<string> {
  const names = new Set([
    ...defaultMeta(defaultConfig("/tmp/home").keys).flatMap((action) => action.slash ?? []),
    ...Object.values(COMMAND_ALIASES).flat(),
  ]);
  const plugins = import.meta.dirname;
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
  const graph = validatePluginManifestGraph([manifest as never], [manifest.identity as never]);
  expect(graph).toMatchObject({ status: "disclosed" });
  if (declarations) checkDeclarations(manifest, declarations);
  checkConsent(manifest);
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
 * where: `ui.modes` of `["full"]`, or including `"zen"` once the client ships that variant.
 */
function checkModes(manifest: Manifest): void {
  const { module, terminals } = manifest.clientSurfaces ?? {};
  const layouts = manifest.ui?.layouts ?? [];
  const modes = manifest.ui?.modes;
  if (module === undefined && (terminals ?? []).length === 0 && layouts.length === 0) return;
  expect(
    modes,
    'draws its own UI (client module, terminal or layout): set ui.modes to ["full"], or add "zen" with a Zen variant',
  ).toBeDefined();
  if (!modes?.some((mode) => mode !== "full")) return;
  expect(layouts.length, 'a layout has no Zen variant: use ui.modes ["full"]').toBe(0);
  if (module !== undefined)
    expect(
      clientModules[module]?.zen,
      `client module "${module}" ships no Zen variant: use ui.modes ["full"]`,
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
  expect(sent("command")).toEqual((manifest.commands ?? []).map((command) => command.id));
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
