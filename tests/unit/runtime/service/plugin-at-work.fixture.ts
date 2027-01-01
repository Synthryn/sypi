import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createSync } from "tar";
import { expect } from "vitest";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { hostPlatform } from "../../../helpers/plugin-activation.ts";
import { profileOf } from "./folder-mcp.fixture.ts";
import type { Fixture, Window } from "./folder-runs.fixture.ts";
import { keepToFolder } from "./plugin-permission.fixture.ts";
import { SECRET } from "./private-at-work.fixture.ts";

// An installed plugin: one command that does what its arguments say, a tool that starts a helper
// agent, a panel with a button, a channel and a secret.

export const PLUGIN = { origin: "fixture", packageId: "managed" };

const handler = (id: string) => ({ id, inputContract: "json-v1", outputContract: "json-v1" });
const command = {
  kind: "command" as const,
  contributionId: "act",
  name: "act",
  description: "Act",
  placement: { surface: "command-palette" as const, position: 0 },
  handler: handler("act"),
};
const view: ContributionDescriptor = {
  kind: "view",
  contributionId: "panel",
  viewId: "panel",
  placement: { surface: "session-panel", position: 0 },
  requiredInteractions: ["button"],
  fallback: { kind: "text", text: "Panel" },
  root: { kind: "button", nodeId: "go", label: "Go" },
  actionHandler: handler("go"),
};

const tool: ContributionDescriptor = {
  kind: "tool",
  contributionId: "help",
  description: "Starts a helper",
  handler: handler("help"),
  inputSchemaRevision: "json-v1",
  outputSchemaRevision: "json-v1",
  inputSchema: {
    type: "object",
    properties: { marker: { type: "string", maxLength: 32 } },
    required: ["marker"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: { marker: { type: "string", maxLength: 32 } },
    required: ["marker"],
    additionalProperties: false,
  },
  consent: { family: "plugin", capability: "tool.invoke" },
};

/** Has the plugin ask to open a page, which names the session, whenever a window comes to one. */
export const ASKS_ON_ATTACH: ContributionDescriptor = {
  kind: "session-event",
  contributionId: "attached",
  phase: "session.attached",
  handler: handler("open"),
};

/** Packs the plugin below `folder` and returns where, with its digest. */
function pack(folder: string, more: readonly ContributionDescriptor[]) {
  const {
    toolTitles: _t,
    menus: _m,
    guidedSetup: _g,
    ...base
  } = JSON.parse(
    readFileSync(resolve("plugins/slack/sypi-plugin.json"), "utf8"),
  ) as PluginManifest & Record<string, unknown>;
  const { contributionId: id, name, description } = command;
  const manifest = {
    ...base,
    platforms: [hostPlatform],
    identity: { ...base.identity, origin: PLUGIN.origin, id: PLUGIN.packageId },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "live-peer.mjs",
        "route",
        "null",
        JSON.stringify([command, view, tool, ...more]),
        JSON.stringify(portableContributionMode),
      ],
    },
    commands: [{ id, name, description }],
    hooks: more.flatMap((event) =>
      event.kind === "session-event" ? [{ event: event.phase, activation: "enabled" }] : [],
    ),
    tools: [tool],
    channels: [{ id: "chat", label: "Chat", hosts: ["127.0.0.1"] }],
    settings: ["chatSenders", "chatApprovers"].map((key) => ({
      id: key,
      kind: "text",
      label: key,
    })),
    secretSettings: [{ id: "token", label: "Token", keyed: true }],
    requestedCapabilities: [
      "channel",
      "child.await",
      "child.roles",
      "child.start",
      "presentation.publish",
      "session.handoff",
      "url.open",
      "workspace.open",
    ],
  };
  const directory = join(folder, "package");
  mkdirSync(directory);
  writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
  const peer = ["live-peer.mjs", "child-work.mjs"];
  for (const file of peer)
    copyFileSync(resolve("tests/fixtures/protocol-peer", file), join(directory, file));
  const artifactPath = join(folder, "plugin.tgz");
  createSync({ cwd: directory, file: artifactPath, gzip: true, portable: true }, [
    "plugin-manifest.json",
    ...peer,
  ]);
  const digest = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
  return { artifactPath, sha256: `sha256:${digest}` };
}

/** Gives the profile the plugin's tool and one role for helper agents. */
function addRole(stateDirectory: string, workspaceDirectory: string, profileId: string): void {
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  const entry = store.loadProfile(profileId);
  if (entry?.status !== "available") throw new Error("the profile is unavailable");
  const { definition } = entry;
  const reference = { ...PLUGIN, contributionId: "help" };
  const role = {
    ...reference,
    roleId: "review",
    revision: "role-1",
    label: "Reviewer",
    credentialReference: "folder-credential",
    modelReference: "folder-model",
    effort: null,
    instructions: "Review it",
    fileGrantIds: [],
    tools: [],
  };
  const limits = { providerRequests: 4, active: 1, queued: 1, total: 4 };
  const section = definition.sections.pluginConfiguration;
  const local = {
    ...section?.local,
    hostSelections: { loop: { kind: "core" }, tools: [reference] },
    hostChildWork: { roles: [role], limits },
  };
  const sections = { ...definition.sections, pluginConfiguration: { ...section, local } };
  expect(store.save({ ...definition, revision: "with-role", sections }, [])).toEqual([]);
}

/**
 * Installs the plugin from a window in the second folder and restarts, so that the first window of
 * the first folder is asked whether it may work there too.
 */
export async function installPlugin(
  f: Fixture,
  more: readonly ContributionDescriptor[] = [],
): Promise<void> {
  const window = await f.window("installer", f.folders.b);
  const { reviewId } = await window.rpc("client.plugins.review", pack(f.folders.b, more));
  await window.rpc("client.plugins.approve", { reviewId });
  const profile = profileOf(window);
  await f.restart(f.folders.a, undefined, async (state) => {
    expect(await keepToFolder(state, profile, f.folders.b)).toBeGreaterThan(0);
    addRole(state, f.folders.a, profile);
  });
}

/** Lets the plugin work in the folder of `window`, which was asked about it. */
export async function permitPlugin(window: Window): Promise<void> {
  const askId = await eventually(async () => {
    const { asks } = await window.rpc("client.runtime.open");
    const ask = ((asks ?? []) as ControlObject[]).find(
      ({ question }) => typeof question === "string" && question.startsWith("Permissions"),
    );
    if (ask === undefined) throw new Error("not asked about the plugin");
    return ask["askId"];
  });
  const answer = { selected: ["Give it permission"], text: "" };
  await window.rpc("client.ask.answer", { askId, answer });
}

/** Shows `window` what plugins offer, as a client does; returns the command and the panels. */
export async function attach(window: Window, attachmentId: string) {
  const read = async () =>
    (await window.rpc("client.contributions.snapshot", { attachmentId })) as {
      snapshot: ControlObject;
      viewBindings: ControlObject[];
    };
  const { identity } = (await read()).snapshot;
  await window.rpc("client.session.subscribe", { attachmentId, identity, afterCursor: "0" });
  return eventually(async () => {
    const { snapshot, viewBindings } = await read();
    const { records, configRevision } = snapshot;
    const act = (records as ControlObject[]).find(
      (record) => (record["descriptor"] as ControlObject)["contributionId"] === "act",
    );
    if (act === undefined) throw new Error("the plugin is not ready");
    const invoke = {
      attachmentId,
      command: { registrationId: act["registrationId"], expectedRevision: act["revision"] },
      profileId: profileOf(window),
      expectedConfigRevision: configRevision,
    };
    return { invoke, identity: identity as ControlObject, panels: viewBindings };
  });
}

interface ChildSession {
  readonly identity: { readonly sessionId: string };
  readonly execution: { readonly runId: string };
}

const count = (window: Window, event: string) =>
  window.heard.filter((heard) => heard === event).length;

/** Waits for question number `nth` of the plugin in `window` and allows it once. */
async function allow(window: Window, nth: number): Promise<void> {
  const asked = "runtime.plugin.approval.pending";
  await eventually(() => expect(count(window, asked)).toBe(nth));
  const approval = JSON.parse(window.notices[window.heard.lastIndexOf(asked)] as string);
  await window.rpc("client.plugin.approval.decide", { approval, decision: "allow-once" });
}

/** Has a helper agent of the session of `hidden` do its task; returns the ids of its run and session. */
export async function helperAtWork(hidden: Window) {
  await attach(hidden, "helper-plugins");
  Object.assign(hidden.opened, await hidden.rpc("client.runtime.open"));
  const turn = hidden.run(`help: ${SECRET}`);
  await allow(hidden, 1);
  await turn;
  const { children } = await hidden.rpc("client.queue.snapshot");
  const [helper] = children as unknown as { child: ChildSession }[];
  if (!helper) throw new Error("no helper agent was started");
  const { identity, execution } = helper.child;
  return { run: execution.runId, session: identity.sessionId };
}

/** What a command is called with to have the host do `spec`. */
const effect = (spec: ControlObject) => ({
  request: {
    method: "host.effect.admit",
    params: { remainingMs: 10_000, effect: spec },
    execute: true,
  },
});

/**
 * Has the plugin do everything it can in the session of `hidden`, with the secret in all of it;
 * returns what presses the button of its panel.
 */
export async function pluginAtWork(hidden: Window): Promise<ControlObject> {
  const attachmentId = "hidden-plugins";
  const { invoke } = await attach(hidden, attachmentId);
  /** Has it do one thing, allowing what it asks for, and waits until it is done. */
  const act = async (given: ControlObject, asks = false) => {
    const ended = "runtime.command.outcome";
    const before = count(hidden, ended);
    const questions = count(hidden, "runtime.plugin.approval.pending");
    const submissionId = `act-${before}`;
    await hidden.rpc("client.command.invoke", { ...invoke, submissionId, arguments: given });
    if (asks) await allow(hidden, questions + 1);
    await eventually(() => expect(count(hidden, ended)).toBe(before + 1));
  };
  await act({ publishPanel: true });
  await act(effect({ kind: "url.open", url: `https://example.com/${SECRET}` }), true);
  await act(effect({ kind: "session.handoff", note: `${SECRET} note` }), true);
  await act(effect({ kind: "workspace.open", path: `${SECRET}.txt` }));
  const message = { channelId: "chat", sender: "U1", conversation: "D1", text: SECRET };
  await act({ tell: { method: "plugin.channel.inbound", params: message } });
  const { panels } = await attach(hidden, attachmentId);
  const { target, execution, scope, actions } = panels[0] as ControlObject;
  const [button] = actions as ControlObject[];
  const press = { nodeId: button?.["nodeId"], ...(button?.["handle"] as ControlObject) };
  return { attachmentId, target, execution, scope, ...press, value: { kind: "press" } };
}
