import { join } from "node:path";
import { PLUGIN } from "./plugin-at-work.fixture.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type {
  RuntimeEvent,
  RuntimeMethod,
} from "../../../../packages/runtime/src/service/application/private-rules.ts";

// Parameters every method takes, so that one which says too much is not hidden behind a refusal.

/** What the ordinary window of the walk may know, and the ids of the private one it may not. */
export interface Names {
  readonly folder: string;
  /** The window's own profile, one made from a starter, and one it may delete. */
  readonly profile: string;
  readonly starter: string;
  readonly spare: string;
  readonly document: ControlObject;
  readonly offer: ControlObject;
  /** Where its server `remote` listens. */
  readonly origin: string;
  readonly selection: string;
  /** The queue it last followed. */
  readonly queue: ControlObject;
  /** What calls the plugin's command from it, and the identity of its session. */
  readonly invoke: ControlObject;
  readonly own: ControlObject;
  /** The private session: a word it is full of, its identity, and the run, message, command and questions in it. */
  readonly identity: ControlObject;
  readonly secret: string;
  readonly session: string;
  readonly execution: ControlObject;
  readonly submission: string;
  /** The run of its helper agent. */
  readonly helper: string;
  readonly job: string;
  readonly approval: string;
  readonly target: ControlObject;
}

type Params = (names: Names) => ControlObject;

const profile: Params = (n) => ({ profileId: n.profile });
const session: Params = (n) => ({ sessionId: n.session });
const decision: Params = (n) => ({ target: n.target, decision: "deny" });
const offers: Params = (n) => ({ target: n.target });
const message: Params = (n) => ({ sessionId: n.session, submissionId: n.submission });
const scope = (n: Names) => ({
  identity: n.identity,
  clientId: "someone",
  submissionId: n.submission,
});
const held: Params = (n) => ({ scope: scope(n), expectedVersion: "1" });
const follows: Params = (n) => ({ profileId: n.profile, sourceProfileId: n.starter });
const original: Params = (n) => ({ submissionId: n.submission, effectId: "effect" });
const remote: Params = (n) => ({ profileId: n.profile, serverId: "remote" });
const headed: Params = (n) => ({ profileId: n.profile, serverId: "headed" });
const local: Params = (n) => ({ profileId: n.profile, serverId: "local" });
const running: Params = (n) => ({
  identity: n.identity,
  submissionId: n.submission,
  execution: n.execution,
});
const secret = { ...PLUGIN, secretId: "token", name: "app" };
const plugin = { origin: "https://plugins.example", packageId: "example" };
const OPERATION = "0f8b6c1e-3d52-4a7b-9c55-2f1f8f0d9a11";
const binding = { credentialReference: "folder-credential", modelReference: "folder-model" };
const operation: Params = (n) => ({ operationId: OPERATION, profileId: n.profile });

/** Methods left out have none, or only the profile, or only the private session. */
export const PARAMS: Partial<Record<RuntimeMethod, Params>> = {
  "client.account.resets": () => ({ accountId: "folder-account" }),
  "client.account.spendReset": () => ({
    accountId: "folder-account",
    creditId: "credit",
    confirm: true,
  }),
  "client.acp.mcp.attach": (n) => ({
    sessionId: n.session,
    profileId: n.profile,
    servers: [],
    stdioApproved: [],
  }),
  "client.acp.mcp.detach": session,
  "client.address.read": (n) => ({ address: `@session/${n.session}` }),
  "client.approval.decide": (n) => ({ approval: n.target, decision: "deny" }),
  "client.approval.note": (n) => ({ approvalId: n.approval, note: "no" }),
  "client.approval.offers.get": (n) => ({ approval: n.target }),
  "client.approval.review": (n) => ({ approval: n.target, selection: [] }),
  "client.ask.answer": () => ({ askId: "ask", answer: null }),
  "client.ask.hold": () => ({ askId: "ask" }),
  "client.child.entries": (n) => ({ childRunId: n.helper }),
  "client.child.revive": (n) => ({ childRunId: n.helper }),
  "client.child.steer": (n) => ({ childRunId: n.helper, text: "go on" }),
  "client.child.stop": (n) => ({ childRunId: n.helper }),
  "client.command.approval.decide": decision,
  "client.command.approval.mode.set": () => ({ mode: "always-ask" }),
  "client.command.approval.offers.get": offers,
  "client.command.approval.session": offers,
  "client.command.grant.migrate": (n) => ({
    profileId: n.profile,
    sourceId: "source",
    selector: {},
    scope: {},
    incarnation: "one",
    expectedEpoch: 0,
    highRiskConfirmed: false,
  }),
  "client.command.grant.revoke": () => ({ grantId: "grant" }),
  "client.command.invoke": (n) => ({ ...n.invoke, submissionId: "walk-command", arguments: {} }),
  "client.contributions.snapshot": () => ({ attachmentId: "walk" }),
  "client.context.compact.request": session,
  "client.context.consent.decide": (n) => ({
    target: { runId: n.execution["runId"] },
    choice: "accept",
  }),
  "client.context.prune.request": (n) => ({ sessionId: n.session, mode: "keep-last", count: 0 }),
  "client.context.state.get": session,
  "client.file.grant.revoke": () => ({ grantId: "grant" }),
  "client.handoff.summarize": (n) => ({
    sessionId: n.session,
    askId: "ask",
    instructions: "sum up",
    material: "",
    role: "fast",
  }),
  "client.hosttools.result": () => ({ callId: "call", content: [] }),
  "client.hosttools.set": () => ({ tools: [] }),
  "client.hosttools.update": () => ({ callId: "call" }),
  "client.job.cancel": (n) => ({ jobId: n.job }),
  "client.job.output": (n) => ({ jobId: n.job, offset: 0, limit: 100 }),
  "client.mcp.approval.decide": decision,
  "client.mcp.approval.offers.get": offers,
  "client.mcp.connection.connect": remote,
  "client.mcp.connection.disconnect": remote,
  "client.mcp.connection.refresh": remote,
  "client.mcp.context.cancel": operation,
  "client.mcp.context.invoke": (n) => ({
    ...operation(n),
    serverId: "remote",
    reference: "command:example",
    arguments: {},
  }),
  "client.mcp.context.original.get": operation,
  "client.mcp.context.page": remote,
  "client.mcp.credential.clear": remote,
  "client.mcp.credential.set": (n) => ({
    ...remote(n),
    token: "token",
    expectedOrigin: n.origin,
  }),
  "client.mcp.credential.status": remote,
  "client.mcp.env.clear": (n) => ({ ...local(n), name: "TOKEN" }),
  "client.mcp.env.set": (n) => ({ ...local(n), name: "TOKEN", value: "value" }),
  "client.mcp.env.status": (n) => ({ ...local(n), name: "TOKEN" }),
  "client.mcp.header.clear": (n) => ({ ...headed(n), name: "X-Token" }),
  "client.mcp.header.set": (n) => ({ ...headed(n), name: "X-Token", value: "value" }),
  "client.mcp.header.status": (n) => ({ ...headed(n), name: "X-Token" }),
  "client.mcp.oauth.begin": headed,
  "client.mcp.oauth.cancel": headed,
  "client.mcp.oauth.complete": (n) => ({ ...headed(n), pasted: "code" }),
  "client.mcp.oauth.signout": headed,
  "client.mcp.oauth.status": headed,
  "client.mcp.projectFile.approve": (n) => ({ profileId: n.profile, id: "one", digest: "two" }),
  "client.mcp.settings.clear": (n) => ({
    profileId: n.profile,
    scope: "profile",
    expectedRevision: 0,
    serverId: "other",
  }),
  "client.mcp.settings.set": (n) => ({
    profileId: n.profile,
    scope: "profile",
    expectedRevision: 0,
    server: {
      id: "other",
      name: "other",
      enabled: false,
      transport: { kind: "remote", url: "http://127.0.0.1:9/other" },
    },
  }),
  "client.network.credential.clear": () => ({ reference: "proxy" }),
  "client.network.credential.set": () => ({
    reference: "proxy",
    value: "token",
    scheme: "Bearer",
  }),
  "client.network.credential.status": () => ({ reference: "proxy" }),
  "client.network.destinations.remove": () => ({ id: "example" }),
  "client.network.destinations.set": () => ({
    destination: {
      id: "example",
      url: "https://example.com/hook",
      method: "POST",
      credentialReference: null,
      allowPrivateAddresses: false,
      loopbackDevelopment: false,
    },
  }),
  "client.originals.settings.set": () => ({ expectedRevision: 0, retentionDays: 7 }),
  "client.plugin.approval.decide": decision,
  "client.plugin.approval.offers.get": offers,
  "client.plugin.secret.clear": () => secret,
  "client.plugin.secret.set": () => ({ ...secret, value: "value" }),
  "client.plugin.secret.status": () => secret,
  "client.plugins.restart": () => PLUGIN,
  "client.plugins.approve": () => ({ reviewId: "review" }),
  "client.plugins.enabled.set": () => ({ ...plugin, scope: "global", enabled: false }),
  "client.plugins.permission": () => ({ ...plugin, choice: "deny" }),
  "client.plugins.remove": () => ({ ...plugin, mode: "drain" }),
  "client.plugins.review": () => ({ artifactPath: "/nowhere", sha256: "0" }),
  "client.plugins.update.settle": () => ({ ...plugin, mode: "drain" }),
  "client.profile.appearance.follow": follows,
  "client.profile.authReferences.follow": follows,
  "client.profile.authReferences.select": (n) => ({ profileId: n.profile, ...binding }),
  "client.profile.appearance.settings.set": (n) => ({
    profileId: n.profile,
    updates: { contextUsage: "hide" },
  }),
  "client.profile.context.follow": follows,
  "client.profile.copy": (n) => ({ profileId: n.profile, displayName: "Copied" }),
  "client.profile.create": () => ({ displayName: "Made" }),
  "client.profile.delete": (n) => ({ profileId: n.spare }),
  "client.profile.grants.list": profile,
  "client.profile.grants.revoke": (n) => ({
    profileId: n.profile,
    incarnation: "one",
    grantId: "grant",
    expectedEpoch: 0,
    expectedRevision: 0,
  }),
  "client.profile.import": (n) => ({ document: n.document, displayName: "Imported" }),
  "client.profile.import.preview": (n) => ({ document: n.document }),
  "client.profile.instructions.follow": follows,
  "client.profile.instructions.set": (n) => ({ profileId: n.profile, text: "Be brief." }),
  "client.profile.name.set": (n) => ({ profileId: n.profile, displayName: "Named" }),
  "client.profile.pluginConfiguration.follow": follows,
  "client.profile.pluginOrder.set": (n) => ({ profileId: n.profile, order: [] }),
  "client.profile.pluginSettings.set": (n) => ({
    profileId: n.profile,
    settings: [],
    expectedGuard: {},
  }),
  "client.profile.pluginTools.set": (n) => ({ profileId: n.profile, tools: [] }),
  "client.profile.skills.follow": follows,
  "client.profile.skills.set": (n) => ({ profileId: n.profile, selectedSkillIds: [] }),
  "client.profile.starter.confirm": (n) => ({ offer: n.offer, confirmed: true }),
  "client.profile.starter.offer": (n) => ({ profileId: n.starter }),
  "client.profile.theme.set": (n) => ({ profileId: n.profile, theme: "dark" }),
  "client.profile.unattended.set": (n) => ({
    profileId: n.profile,
    unattended: { mode: "read-only", grantIds: [] },
  }),
  "client.provider.auth": () => ({ action: "list" }),
  "client.provider.models.list": () => binding,
  "client.queue.continue": (n) => ({ identity: n.identity }),
  "client.queue.follow": (n) => n.queue,
  "client.queue.policy.set": () => ({ mode: "fifo", controller: null }),
  "client.queue.read": (n) => ({ scope: scope(n) }),
  "client.queue.remove": held,
  "client.queue.resume": held,
  "client.runtime.policy.set": () => ({
    resumeJitterSeconds: 15,
    redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
  }),
  "client.runtime.quit": () => ({ behavior: "continue" }),
  "client.runtime.quitChoice.set": () => ({ choice: null }),
  "client.session.admission.metadata.get": (n) => ({ submissionId: n.submission }),
  "client.session.catalog.page": () => ({
    query: {
      title: "",
      profileId: null,
      recovery: null,
      view: "all",
      pinnedOnly: false,
      order: "recent",
    },
  }),
  "client.session.contributors.get": message,
  "client.session.fork": () => ({ excerptChars: 80 }),
  "client.session.handoff.link": () => ({ excerpt: "" }),
  "client.session.history.page": (n) => ({ ...n.identity, profileId: n.profile, limit: 10 }),
  "client.session.metadata.update": (n) => ({
    sessionId: n.session,
    expectedRevision: "0",
    values: { title: "found", pinned: false, archived: false },
  }),
  "client.session.model.default": session,
  "client.session.model.select": (n) => ({ sessionId: n.session, ...binding }),
  "client.session.original.get": original,
  "client.session.original.lifetime.get": original,
  "client.session.original.pin": (n) => ({ ...original(n), pinned: true }),
  "client.session.original.range.get": (n) => ({ ...original(n), offset: 0, length: 10 }),
  "client.session.pack": (n) => ({
    sessionId: n.session,
    path: join(n.folder, "packed.json"),
    includeFiles: false,
    maxBytes: 1_000_000,
  }),
  "client.session.recorded.filtered.page": () => ({ filter: { profileId: null, recovery: null } }),
  "client.session.recorded.messages.search": (n) => ({ query: n.secret }),
  "client.session.shell": () => ({ command: "echo mine", addToContext: false }),
  "client.session.steer": (n) => ({ sessionId: n.session, text: "go on" }),
  "client.session.stop": running,
  "client.session.stopAndContinue": running,
  "client.session.subscribe": (n) => ({ attachmentId: "late", identity: n.own, afterCursor: "0" }),
  "client.session.submit": (n) => ({
    sequenceId: "walk",
    payload: { text: "attach: mine" },
    selectionRevision: n.selection,
  }),
  "client.session.unpack": (n) => ({
    path: join(n.folder, "packed.json"),
    apply: false,
    maxBytes: 1_000_000,
  }),
  "client.session.unsubscribe": () => ({ subscriptionId: "subscription" }),
  "client.session.usage.get": message,
  "client.side.ask": (n) => ({ sessionId: n.session, askId: "ask", question: "what is this?" }),
  "client.side.cancel": () => ({ askId: "ask" }),
  "client.skills.settings.clear": () => ({
    scope: "project",
    expectedRevision: 0,
    selectedSkillIds: true,
  }),
  "client.skills.settings.set": () => ({
    scope: "project",
    expectedRevision: 0,
    selectedSkillIds: [],
  }),
  "client.subscription.cancel": () => ({ key: "account" }),
  "client.subscription.resume": () => ({ key: "account" }),
  "client.window.policy.set": () => ({ privateSessions: false }),
  "client.workspace.directories": () => ({ action: "list" }),
};

/** Methods that answer nothing here, whatever their parameters, and why that is so. */
export const UNREACHED: Partial<Record<RuntimeMethod, string>> = {
  "client.view.action": "takes only a button of a panel its window shows; pressed apart",
  "client.worktrees.settle":
    "takes only what client.worktrees.leftovers listed, and nothing is left",
};

/** Notifications nothing in the walk raises, and where one is raised instead. */
export const UNHEARD: Partial<Record<RuntimeEvent, string>> = {
  "runtime.connection.closing":
    "sent to a window that reads too slowly or signs in with a wrong credential",
  "runtime.context.consent.pending": "needs a profile that asks before it compacts",
  "runtime.context.consent.resolved": "needs a profile that asks before it compacts",
  "runtime.context.pruned": "needs a tool result large enough to be dropped",
  "runtime.contributions.stale": "needs more than one frame of plugins; names a subscription",
  "runtime.hosttools.call": "needs a program that offers tools; goes to that program alone",
  "runtime.hosttools.cancel": "needs a program that offers tools; goes to that program alone",
  "runtime.mcp.context.approval.pending": "needs a server with prompts; goes to who asked for one",
  "runtime.session.repair": "needs a panel that fits no frame; names the window's own session",
  "runtime.subscription.pause": "needs an account that ran out; names the account",
};

/** Parameters to try in turn for a method that is not in `PARAMS`. */
export const plain: readonly Params[] = [() => ({}), profile, session];
