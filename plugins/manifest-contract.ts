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
 * Tools that run programs, write files, send data out or change what a later run does: each call is
 * asked on its own, because a saved grant covers a tool with any arguments.
 */
const EVERY_CALL: Readonly<Record<string, readonly string[]>> = {
  "api-mock": ["mock.start"],
  "auto-format": ["format.run"],
  browser: [
    "browser.click",
    "browser.type",
    "browser.select",
    "browser.drag",
    "browser.dialog",
    "browser.har",
  ],
  checkpoints: ["new-context"],
  cloud: ["cloud.query"],
  "code-tour": ["code_tour_write"],
  "db-migrations": ["migrations.apply", "migrations.status"],
  debugger: ["debug.breakpoints"],
  "dep-updates": ["deps.outdated", "deps.upgrade"],
  "docs-gen": ["docs_gen_apply"],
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
  "http-client": [
    "http.request",
    "http.run",
    "http.saved.save",
    "http.saved.delete",
    "http.env.set",
    "http.import",
  ],
  kubernetes: ["k8s.rollout", "k8s.scale", "k8s.delete_pod", "k8s.apply"],
  loop: ["ratchet"],
  memory: ["memory.write", "memory.edit", "memory.delete"],
  "ssh-hosts": ["ssh.exec", "ssh.upload", "ssh.download", "address-write"],
  subagents: ["delegate-apply"],
  "task-runner": ["tasks.run", "tasks.service"],
  terraform: [
    "tf.plan",
    "tf.plan.destroy",
    "tf.apply",
    "tf.validate",
    "tf.state.show",
    "tf.workspace.select",
  ],
  "test-runner": ["tests.run"],
};

const OWN_SESSION = "changes only this session's own notes or progress";
const READS_SESSION = "reads what this session's own earlier calls produced";
const DRIVES_APPROVED_DEBUGGEE = "only drives a program whose launch or attach was asked";
const OWN_CHILDREN =
  "reaches only this session's subagents, on the role and grants they started with";
const USER_CONFIRMS = "only proposes; nothing changes until the user confirms it in the panel";

/**
 * Every other tool is `readOnly` or listed here with the reason one grant may cover later calls with
 * any arguments. No plugin tool declares a held-write view yet, so none is excused that way.
 */
const GRANTABLE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "api-mock": { "mock.stop": "only stops the mock server this plugin started" },
  browser: {
    "browser.open": "the host asks for each destination host before anything is loaded from it",
    "browser.tabs":
      "lists and switches tabs; attaching to the user's tab asks per destination, closing only detaches it",
    "browser.close": "only stops the browser this plugin started",
    "browser.snapshot": READS_SESSION,
    "browser.frames": READS_SESSION,
    "browser.console": READS_SESSION,
  },
  checkpoints: {
    "context-checkpoint": OWN_SESSION,
    "context-rewind": "shortens this session's context to a report; files are not touched",
  },
  "code-intelligence": {
    "code.servers": "lists or restarts the language servers the settings already select",
  },
  "custom-tools": {
    "custom.run":
      "runs nothing itself: the argv goes through the command tool, which asks about that exact command",
  },
  debugger: {
    "debug.continue": DRIVES_APPROVED_DEBUGGEE,
    "debug.step": DRIVES_APPROVED_DEBUGGEE,
    "debug.pause": DRIVES_APPROVED_DEBUGGEE,
    "debug.threads": DRIVES_APPROVED_DEBUGGEE,
    "debug.output": READS_SESSION,
    "debug.stop": "only ends the debugging session this plugin started",
  },
  "eval-kernel": {
    "eval.result": READS_SESSION,
    "eval.reset": "only stops this session's own kernels and drops their variables",
  },
  goal: { "goal-checkpoint": OWN_SESSION, "goal-complete": OWN_SESSION },
  jira: { jira_link: "links an issue to this session; nothing is changed in Jira or in git" },
  linear: { "linear.link": "links an issue to this session; nothing is changed in Linear" },
  memory: {
    "memory.pin": "only changes how a stored memory ranks",
    "memory.reflect": "sends stored memories to the configured model; nothing is saved",
  },
  "skills-registry": {
    "skill.create": USER_CONFIRMS,
    "skill.update": USER_CONFIRMS,
    "skill.delete": USER_CONFIRMS,
  },
  subagents: {
    "delegate-tool":
      "starts only the roles the user pre-approved, whose own tool calls ask; an outside agent needs the user's acpCommand setting",
    "agent-message": OWN_CHILDREN,
    "agent-revive": OWN_CHILDREN,
    "agent-collect": OWN_CHILDREN,
  },
  "task-runner": {
    "tasks.stop": "only stops a task or service tasks.run or tasks.service started",
  },
  voice: { "voice.speak": "plays text on this computer's speakers" },
  "web-preview": {
    "preview.screenshot":
      "loads a path of the dev server the user started and shows it to the user",
  },
};

/** A listed tool must keep `everyCall`; every other tool that is not read-only must give a reason. */
export function checkConsent(manifest: Pick<Manifest, "identity" | "tools">): void {
  const { id: owner } = manifest.identity;
  const tools = new Map((manifest.tools ?? []).map((tool) => [tool.contributionId, tool.consent]));
  for (const id of EVERY_CALL[owner] ?? [])
    expect(tools.get(id)?.everyCall, `${id} must ask on every call`).toBe(true);
  const reasons = GRANTABLE[owner] ?? {};
  for (const id of Object.keys(reasons))
    expect(tools.has(id), `${id} has a consent reason but is not a ${owner} tool`).toBe(true);
  for (const [id, consent] of tools)
    expect(
      consent?.readOnly === true || consent?.everyCall === true || Object.hasOwn(reasons, id),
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
  // The runtime refuses a package whose tool differs from its manifest, consent included.
  for (const tool of declarations.filter(({ kind }) => kind === "tool"))
    expect(
      manifest.tools.find(({ contributionId }) => contributionId === tool.contributionId),
      `${tool.contributionId} differs between the manifest and the declarations`,
    ).toEqual(tool);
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
