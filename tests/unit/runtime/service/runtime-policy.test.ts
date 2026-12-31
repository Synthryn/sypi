import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const REPLY = "The classified-42 plan is ready.";

function finalReply(): Response {
  const item: ControlObject = {
    type: "message",
    id: "final-item",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: REPLY, annotations: [] }],
  };
  const events: (ControlObject & { readonly type: string })[] = [
    { type: "response.output_item.added", output_index: 0, response_id: "r", item },
    { type: "response.output_item.done", response_id: "r", output_index: 0, item },
    {
      type: "response.completed",
      response_id: "r",
      response: { id: "r", status: "completed", output: [item] },
    },
  ];
  return new Response(
    events.map((event) => `event: ${event["type"]}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  requests.length = 0;
  roleRequests.length = 0;
  otherRequests.length = 0;
  hold = undefined;
});

/** Every request body the provider received, so a test can read what the model was offered. */
const requests: string[] = [];
/** While set, the profile's own model holds its reply, so a later message queues behind it. */
let hold: Promise<void> | undefined;
/** What the second account (the one a model role can bind) received. */
const roleRequests: string[] = [];
/** What the third account (a second profile's role) received. */
const otherRequests: string[] = [];

async function start() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-policy-"));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    additionalProviders: [
      {
        label: "Other",
        credentialReference: "other-credential",
        modelReference: "other-model",
        selection: { accountId: "other-account", apiKey: "other-key", model: "other-model" },
        fetcher: async (_url, init) => {
          otherRequests.push(typeof init?.body === "string" ? init.body : "");
          return finalReply();
        },
      },
      {
        label: "Roles",
        credentialReference: "role-credential",
        modelReference: "role-model",
        selection: { accountId: "role-account", apiKey: "role-key", model: "role-model" },
        fetcher: async (_url, init) => {
          roleRequests.push(typeof init?.body === "string" ? init.body : "");
          return finalReply();
        },
      },
    ],
    provider: {
      label: "Synthetic",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture-account", apiKey: "synthetic-key", model: "fixture-model" },
      fetcher: async (_url, init) => {
        requests.push(typeof init?.body === "string" ? init.body : "");
        await hold;
        return finalReply();
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  let sequence = 0;
  const call = async (method: string, params: ControlObject = {}) =>
    parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `policy-${++sequence}`, params)),
    );
  const another = async () => {
    const second = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    return {
      close: () => second.close(),
      call: async (method: string, params: ControlObject = {}) =>
        parseRpcEnvelope(
          await second.sendFrame(encodeRpcRequest(method, `policy-${++sequence}`, params)),
        ),
    };
  };
  const opened = (await peer.openWorkspace()).runtime;
  const profileId = opened.profile.id;
  const sessionId = opened.session.id;
  await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
  await peer.loadDraft(profileId);
  cleanup = async () => {
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  };
  /** Submits one message: `accepted` settles when the runtime took it, `done` when its run ends. */
  function send(images: readonly ControlObject[] = []) {
    const id = `say-${++sequence}`;
    const done = notification(
      client,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === id,
    );
    const accepted = call("client.session.submit", {
      sequenceId: id,
      payload: { text: "plan", ...(images.length === 0 ? {} : { images }) },
      selectionRevision: peer.getSelectionRevision?.(profileId) as string,
    });
    return { accepted, done };
  }
  async function say(images: readonly ControlObject[] = []): Promise<string> {
    const sent = send(images);
    await sent.accepted;
    await sent.done;
    const transcript = (await peer.openWorkspace()).runtime.transcript;
    return transcript.filter((entry) => entry.kind === "assistant").at(-1)?.content ?? "";
  }
  return { call, another, say, send, profileId, sessionId, peer, workspace, client };
}

const modelWritesEntry = (value: string): ControlObject => ({
  id: "addresses.modelWrites",
  type: "enum",
  description: "Whether the model may write.",
  sensitive: true,
  options: ["read-only", "allowed"],
  value,
});

function mcpClient(): ControlObject {
  return {
    injectInstructions: false,
    roots: "ask",
    readProjectFile: "off",
    elicitation: true,
    elicitationSeconds: 120,
    idleStopMinutes: 5,
    notifications: true,
    notificationDebounceMs: 500,
    shared: false,
    namespaceThreshold: 0,
  };
}

const wholeCatalog = (...entries: ControlObject[]): ControlObject => ({
  settingCatalog: { revision: "r1", entries },
});

/** A complete address policy; `privateSessions` is what a window's `session.private` setting sends. */
const addressPolicy = (privateSessions: boolean): ControlObject => ({
  addresses: {
    modelWrites: false,
    replyPerMinute: 10,
    settingApprovalSeconds: 60,
    settingMaxValueChars: 512,
    sessionSearchSessions: 100,
    sessionSearchRecords: 1000,
    sessionSearchBudget: 50_000,
    privateSessions,
  },
});

const policy = (over: ControlObject = {}): ControlObject => ({
  resumeJitterSeconds: 15,
  redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
  ...over,
});

it("accepts a well-formed policy and names the redaction patterns it had to refuse", async () => {
  const run = await start();
  expect(await run.call("client.runtime.policy.set", policy())).toMatchObject({
    result: { invalidPatterns: [] },
  });
  expect(
    await run.call(
      "client.runtime.policy.set",
      policy({
        unstatedBackoffSeconds: [30, 120],
        redaction: {
          transcript: true,
          log: true,
          patterns: ["(a+)+$", "tok_[a-z]{4}"],
          secretFiles: [],
        },
      }),
    ),
  ).toMatchObject({ result: { invalidPatterns: ["(a+)+$"] } });
});

const childWork = {
  worktreeBase: "",
  branchPrefix: "sypi/child-",
  keepWorktrees: false,
  isolation: true,
  autoApply: false,
  maxRuntimeSeconds: 0,
};

it("takes the child-work settings of a client and refuses unsafe ones", async () => {
  const run = await start();
  expect(
    await run.call(
      "client.runtime.policy.set",
      policy({
        childWork: { ...childWork, worktreeBase: "/tmp/sypi-copies", maxRuntimeSeconds: 90 },
      }),
    ),
  ).toMatchObject({ result: { invalidPatterns: [] } });
  for (const bad of [
    { worktreeBase: "relative/copies" },
    { branchPrefix: "a..b" },
    { branchPrefix: "-flag" },
    { branchPrefix: "x".repeat(41) },
    { maxRuntimeSeconds: 86_401 },
    { autoApply: "yes" },
  ])
    expect(
      await run.call("client.runtime.policy.set", policy({ childWork: { ...childWork, ...bad } })),
    ).toMatchObject({ kind: "response", error: { code: -32602 } });
});

it("takes the delegation settings of a client and refuses malformed ones", async () => {
  const run = await start();
  const delegation = {
    delegation: "balanced",
    structured: true,
    maxBackground: 2,
    maxDetached: 0,
    revive: true,
    directorMode: false,
    allowedModels: [{ credentialReference: "work", modelReference: "small", efforts: ["low"] }],
    maxEffort: "medium",
    isolatedCommands: "ask",
    isolationBackend: "git-worktree",
    ovnfsPath: "",
    roleDirs: ["/tmp/roles"],
  };
  expect(
    await run.call("client.runtime.policy.set", policy({ childDelegation: delegation })),
  ).toMatchObject({ result: { invalidPatterns: [] } });
  for (const bad of [
    { maxEffort: "huge" },
    { maxBackground: 17 },
    { isolatedCommands: "always" },
    { roleDirs: ["relative"] },
    {
      allowedModels: [{ credentialReference: "work", modelReference: "small", efforts: ["max2"] }],
    },
    { allowedModels: [{ credentialReference: "work" }] },
  ])
    expect(
      await run.call(
        "client.runtime.policy.set",
        policy({ childDelegation: { ...delegation, ...bad } }),
      ),
    ).toMatchObject({ kind: "response", error: { code: -32602 } });
});

it.each([
  ["a jitter above ten minutes", { resumeJitterSeconds: 601 }],
  ["a fractional jitter", { resumeJitterSeconds: 1.5 }],
  ["a negative jitter", { resumeJitterSeconds: -1 }],
  [
    "more than 32 patterns",
    { redaction: { transcript: true, log: true, patterns: Array(33).fill("x"), secretFiles: [] } },
  ],
  [
    "a pattern that is not text",
    { redaction: { transcript: true, log: true, patterns: [1], secretFiles: [] } },
  ],
  [
    "a redaction switch that is not a boolean",
    { redaction: { transcript: "yes", log: true, patterns: [], secretFiles: [] } },
  ],
  [
    "an unknown redaction key",
    { redaction: { transcript: true, log: true, patterns: [], secretFiles: [], extra: 1 } },
  ],
  ["a negative usage refresh", { usageRefreshSeconds: -1 }],
  ["a zero-second backoff step", { unstatedBackoffSeconds: [0] }],
  ["a backoff schedule that is too long", { unstatedBackoffSeconds: Array(17).fill(30) }],
  ["a fallback step with an unknown key", { childFallbacks: { review: [{ model: "x" }] } }],
  ["a fallback chain that is not a list", { childFallbacks: { review: "x" } }],
  [
    "a model chain with a step missing its model",
    { modelFallback: { chain: [{ credentialReference: "c" }], revert: "stay", on: "all" } },
  ],
  [
    "a model chain longer than eight",
    {
      modelFallback: {
        chain: Array.from({ length: 9 }, () => ({ credentialReference: "c", modelReference: "m" })),
        revert: "stay",
        on: "all",
      },
    },
  ],
  [
    "a model chain that returns to nothing",
    { modelFallback: { chain: [], revert: "x", on: "all" } },
  ],
  ["no agent running at once", { childParallel: 0 }],
  ["more agents at once than there are slots", { childParallel: 17 }],
  ["a fractional parallelism", { childParallel: 2.5 }],
  [
    "a retry count above ten",
    { providerRetry: { maxAttempts: 11, baseDelayMs: 1000, maxDelayMs: 30_000 } },
  ],
  [
    "a retry wait below a tenth of a second",
    { providerRetry: { maxAttempts: 3, baseDelayMs: 99, maxDelayMs: 30_000 } },
  ],
  ["a retry policy with a missing wait", { providerRetry: { maxAttempts: 3, baseDelayMs: 1000 } }],
  ["a negative stream wait", { providerStall: { firstEventMs: -1, idleMs: 0 } }],
  ["a stream wait over ten minutes", { providerStall: { firstEventMs: 0, idleMs: 600_001 } }],
  ["no model request in flight", { providerMaxInFlight: 0 }],
  ["more than sixteen requests in flight", { providerMaxInFlight: 17 }],
  ["no request in flight for one provider", { providerMaxInFlightBy: { fireworks: 0 } }],
  ["a cap for a name that is not a provider id", { providerMaxInFlightBy: { "Bad Name": 1 } }],
  [
    "an MCP server timeout above thirty seconds",
    { mcpBudget: { connectMs: 31_000, sessionMs: 1_800_000 } },
  ],
  [
    "an MCP session beyond four hours",
    { mcpBudget: { connectMs: 10_000, sessionMs: 241 * 60_000 } },
  ],
  ["an MCP access level that does not exist", { mcpClient: { ...mcpClient(), roots: "always" } }],
  ["an MCP question wait of one second", { mcpClient: { ...mcpClient(), elicitationSeconds: 1 } }],
  ["an MCP policy with an unknown key", { mcpClient: { ...mcpClient(), grantEverything: true } }],
  [
    "an extension tool budget above the host ceiling",
    { plugins: { toolDeadlines: { toolMs: 1_800_001, userWaitMs: 600_000 } } },
  ],
  ["an extension idle stop beyond a day", { plugins: { idleStopMinutes: 1441 } }],
  ["an extension idle stop that is not whole", { plugins: { idleStopMinutes: 2.5 } }],
  ["an extension setting that does not exist", { plugins: { idleStopMinutes: 5, keepAll: true } }],
  [
    "the extension tool budgets under their old flat key",
    { pluginToolDeadlines: { toolMs: 5000, userWaitMs: 60_000 } },
  ],
  ["a model-writes switch that is not a boolean", { addresses: { modelWrites: "yes" } }],
  ["an unknown address setting", { addresses: { modelWrites: true, extra: 1 } }],
  [
    "a settings card that waits too short",
    { addresses: { modelWrites: true, settingApprovalSeconds: 5 } },
  ],
  [
    "a settings value limit above the cap",
    { addresses: { modelWrites: true, settingMaxValueChars: 9000 } },
  ],
  [
    "a catalog that is not a list",
    { addresses: { modelWrites: true, settingCatalog: { revision: "r", entries: {} } } },
  ],
  [
    "a catalog and a delta together",
    {
      addresses: {
        modelWrites: true,
        ...wholeCatalog(),
        settingValues: { revision: "r1", values: {} },
      },
    },
  ],
  [
    "a delta with a value that is not text",
    { addresses: { modelWrites: true, settingValues: { revision: "r1", values: { a: 1 } } } },
  ],
])("refuses %s without changing anything", async (_name, over) => {
  const run = await start();
  const reply = await run.call("client.runtime.policy.set", policy(over));
  expect(reply).toMatchObject({ kind: "response", error: { code: -32602 } });
});

it("takes the transport settings a client owns, leaving the per-package tool budgets alone", async () => {
  const run = await start();
  expect(
    await run.call(
      "client.runtime.policy.set",
      policy({
        providerRetry: { maxAttempts: 0, baseDelayMs: 100, maxDelayMs: 1000 },
        providerMaxInFlight: 1,
        mcpBudget: { connectMs: 5000, sessionMs: 60_000 },
        plugins: {
          toolDeadlines: { toolMs: 5000, userWaitMs: 60_000, maxMs: 120_000 },
          idleStopMinutes: 0,
        },
      }),
    ),
  ).toMatchObject({ result: { invalidPatterns: [] } });
});

it("takes the offline switch, and refuses one that is not a boolean", async () => {
  const run = await start();
  for (const offline of [true, false]) {
    expect(await run.call("client.runtime.policy.set", policy({ offline }))).toMatchObject({
      result: { invalidPatterns: [] },
    });
  }
  expect(await run.call("client.runtime.policy.set", policy({ offline: "yes" }))).toMatchObject({
    error: { message: "invalid offline setting" },
  });
});

it("takes the MCP client choices whole", async () => {
  const run = await start();
  expect(
    await run.call(
      "client.runtime.policy.set",
      policy({ mcpClient: { ...mcpClient(), roots: "on", readProjectFile: "ask" } }),
    ),
  ).toMatchObject({ result: { invalidPatterns: [] } });
});

it("takes the model-writes switch for addresses, and a bad one changes nothing", async () => {
  const run = await start();
  expect(
    await run.call("client.runtime.policy.set", policy({ addresses: { modelWrites: true } })),
  ).toMatchObject({ result: { invalidPatterns: [] } });
  expect(
    await run.call("client.runtime.policy.set", policy({ addresses: { modelWrites: false } })),
  ).toMatchObject({ result: { invalidPatterns: [] } });
});

it("answers the person's own address reads with the policy it was told, refusing what the agent could not read", async () => {
  const run = await start();
  await run.call(
    "client.runtime.policy.set",
    policy({ addresses: { modelWrites: true, ...wholeCatalog(modelWritesEntry("allowed")) } }),
  );
  expect(await run.call("client.address.read", { address: "@help" })).toMatchObject({
    result: { text: expect.stringContaining("@agents") as string },
  });
  expect(
    await run.call("client.address.read", { address: "@settings/addresses.modelWrites" }),
  ).toMatchObject({
    result: {
      text: expect.stringContaining("addresses.modelWrites = (hidden)") as string,
    },
  });
  expect(await run.call("client.address.read", { address: "@bogus/x" })).toMatchObject({
    error: { code: -32008, message: expect.stringContaining("kinds:") as string },
  });
  expect(await run.call("client.address.read", { address: "@session/not-mine" })).toMatchObject({
    error: { code: -32008, message: "@session/not-mine: no such session" },
  });
  expect(await run.call("client.address.read", { address: 7 })).toMatchObject({
    error: { code: -32602 },
  });
});

it("applies a value delta to the catalog it holds, and asks for the catalog again when it holds another", async () => {
  const run = await start();
  const densityEntry: ControlObject = {
    id: "ui.density",
    type: "enum",
    description: "Row spacing.",
    options: ["roomy", "tight"],
    value: "roomy",
  };
  const delta = (revision: string, value: string) =>
    policy({
      addresses: {
        modelWrites: false,
        settingValues: { revision, values: { "ui.density": value } },
      },
    });
  const density = () => run.call("client.address.read", { address: "@settings/ui.density" });

  const lacking = await run.call("client.runtime.policy.set", delta("r1", "tight"));
  expect(lacking).toMatchObject({ result: { invalidPatterns: [], catalogStale: true } });

  await run.call(
    "client.runtime.policy.set",
    policy({ addresses: { modelWrites: false, ...wholeCatalog(densityEntry) } }),
  );
  expect(JSON.stringify(await density())).toContain("ui.density = roomy");

  const applied = await run.call("client.runtime.policy.set", delta("r1", "tight"));
  expect(applied).not.toHaveProperty("result.catalogStale");
  expect(JSON.stringify(await density())).toContain("ui.density = tight");

  const other = await run.call("client.runtime.policy.set", delta("r2", "roomy"));
  expect(other).toMatchObject({ result: { catalogStale: true } });
  expect(JSON.stringify(await density())).toContain("ui.density = tight");
});

it("refuses a value delta from a connection that did not send the catalog it holds", async () => {
  const run = await start();
  const other = await run.another();
  await run.call(
    "client.runtime.policy.set",
    policy({
      addresses: {
        modelWrites: false,
        ...wholeCatalog({
          id: "ui.density",
          type: "enum",
          description: "Row spacing.",
          options: ["roomy", "tight"],
          value: "roomy",
        }),
      },
    }),
  );
  const delta = policy({
    addresses: {
      modelWrites: false,
      settingValues: { revision: "r1", values: { "ui.density": "tight" } },
    },
  });
  expect(await other.call("client.runtime.policy.set", delta)).toMatchObject({
    result: { catalogStale: true },
  });
  expect(
    JSON.stringify(await run.call("client.address.read", { address: "@settings/ui.density" })),
  ).toContain("ui.density = roomy");
  expect(await run.call("client.runtime.policy.set", delta)).not.toHaveProperty(
    "result.catalogStale",
  );
  await other.close();
});

it("tells the client which address kinds are enabled", async () => {
  const run = await start();
  const reply = await run.call("client.address.kinds", {});
  expect(reply).toMatchObject({ result: { kinds: expect.arrayContaining(["agents", "docs"]) } });
  expect(await run.call("client.address.kinds", { extra: 1 })).toMatchObject({
    error: { code: -32602 },
  });
});

it("masks the user's own pattern in an address the person reads", async () => {
  const run = await start();
  await run.call("client.runtime.policy.set", {
    ...policy(),
    redaction: { transcript: true, log: true, patterns: ["Whether the model"], secretFiles: [] },
  });
  await run.call("client.runtime.policy.set", {
    ...policy({ addresses: { modelWrites: true, ...wholeCatalog(modelWritesEntry("allowed")) } }),
    redaction: { transcript: true, log: true, patterns: ["Whether the model"], secretFiles: [] },
  });
  const read = await run.call("client.address.read", {
    address: "@settings/addresses.modelWrites",
  });
  expect(JSON.stringify(read)).toContain("about: ");
  expect(JSON.stringify(read)).not.toContain("Whether the model");
  expect(JSON.stringify(read)).toContain("addresses.modelWrites");
});

it("the redaction it sets masks the user's own pattern in the transcript, and switching it off shows the text", async () => {
  const run = await start();
  await run.call("client.runtime.policy.set", {
    ...policy(),
    redaction: { transcript: true, log: true, patterns: ["classified-\\d+"], secretFiles: [] },
  });
  const masked = await run.say();
  expect(masked).not.toContain("classified-42");
  expect(masked).toContain("plan is ready");
  await run.call("client.runtime.policy.set", {
    ...policy(),
    redaction: { transcript: false, log: true, patterns: ["classified-\\d+"], secretFiles: [] },
  });
  expect(await run.say()).toContain("classified-42");
});

it("reports no paused subscriptions and refuses to resume or cancel one that is not paused", async () => {
  const run = await start();
  expect(await run.call("client.subscription.state")).toMatchObject({ result: { pauses: [] } });
  for (const method of ["client.subscription.resume", "client.subscription.cancel"]) {
    expect(await run.call(method, { key: "nobody\u0000none" })).toMatchObject({
      error: { code: -32008 },
    });
    expect(await run.call(method, { key: 7 })).toMatchObject({ error: { code: -32602 } });
  }
});

const editDescription = (body: string): string => {
  const tools = (JSON.parse(body) as { tools: { name: string; description: string }[] }).tools;
  return tools.find((tool) => tool.name === "edit")?.description ?? "";
};

it("the edit format it sets decides what the model is told the edit tool takes, per model and per profile", async () => {
  const run = await start();
  const ask = async (formats: ControlObject | undefined) => {
    await run.call(
      "client.runtime.policy.set",
      policy(formats === undefined ? {} : { editFormats: formats }),
    );
    requests.length = 0;
    await run.say();
    return editDescription(requests[0] ?? "{}");
  };
  expect(await ask(undefined)).toContain("Replace an authorized text file");
  expect(await ask({ profiles: {}, models: { fixture: "patch" } })).toContain("unified diff");
  expect(await ask({ profiles: {}, models: { fixture: "hashline" } })).toContain("NUMBER#HASH");
  expect(await ask({ profiles: {}, models: { fixture: "replace" } })).toContain("SEARCH");
  expect(await ask({ profiles: {}, models: {} })).toContain("Replace an authorized text file");
});

it("refuses an edit format policy that is not a table of known formats", async () => {
  const run = await start();
  for (const editFormats of [{ profiles: {}, models: { x: "diff" } }, { profiles: {} }, "patch"]) {
    expect(
      await run.call(
        "client.runtime.policy.set",
        policy({ editFormats: editFormats as ControlObject }),
      ),
    ).toMatchObject({ error: { code: -32602 } });
  }
});

const role = (credentialReference: string, modelReference: string) => ({
  credentialReference,
  modelReference,
});
const PIXEL = { name: "dot.png", mimeType: "image/png", data: "iVBORw0KGgo=" };

type Run = Awaited<ReturnType<typeof start>>;
/** Binds roles in the profile's draft, the only place the runtime reads them from. */
const bindRoles = (run: Run, profileId: string, roles: Record<string, unknown>) =>
  run.peer.setContextSettings(profileId, { updates: { modelRoles: JSON.stringify(roles) } });
/** Where a `/side` ask of the profile went: the profile's own model, or each role account. */
let asks = 0;
async function side(run: Run, sessionId = run.sessionId) {
  for (const sent of [requests, roleRequests, otherRequests]) sent.length = 0;
  const reply = await run.call("client.side.ask", {
    sessionId,
    askId: `ask-${++asks}`,
    question: "what is 6 times 7?",
  });
  return {
    reply,
    main: requests.length,
    role: roleRequests.length,
    other: otherRequests.length,
  };
}

it("a bound role routes /side and an image turn to its own model; unset, every request keeps the profile's", async () => {
  const run = await start();
  expect(await side(run)).toMatchObject({ main: 1, role: 0 });
  await bindRoles(run, run.profileId, { fast: role("role-credential", "role-model") });
  expect(await side(run)).toMatchObject({ main: 0, role: 1 });
  // A role bound to an account that is gone falls back to the profile's model.
  await bindRoles(run, run.profileId, { fast: role("gone", "gone") });
  expect(await side(run)).toMatchObject({ main: 1, role: 0 });

  await bindRoles(run, run.profileId, { vision: role("role-credential", "role-model") });
  for (const sent of [requests, roleRequests]) sent.length = 0;
  await run.say();
  expect([requests.length > 0, roleRequests.length]).toEqual([true, 0]);
  requests.length = 0;
  await run.say([PIXEL]);
  expect([requests.length, roleRequests.length > 0]).toEqual([0, true]);
});

it("a vision role whose account is gone refuses the image turn instead of using another model", async () => {
  const run = await start();
  await bindRoles(run, run.profileId, { vision: role("gone", "gone") });
  for (const sent of [requests, roleRequests]) sent.length = 0;
  expect(await run.say([PIXEL])).toContain("vision model bound for this profile is not available");
  expect([requests.length, roleRequests.length]).toEqual([0, 0]);
  // Text turns never use the vision role and keep the profile's model.
  await run.say();
  expect(requests.length).toBeGreaterThan(0);
});

it("a side question names a session the runtime has open", async () => {
  const run = await start();
  const unknown = await side(run, "no-such-session");
  expect(unknown.reply).toMatchObject({ kind: "response", error: { code: -32004 } });
  expect(unknown.main + unknown.role).toBe(0);
  expect((await side(run)).reply).toMatchObject({ result: { status: "answered" } });
});

it("two profiles each use their own roles, and a profile that binds none keeps its own model", async () => {
  const run = await start();
  const copy = await run.peer.saveDraftAsCopy(run.profileId, "other");
  if (copy.status !== "copied") throw new Error("the copy was refused");
  await bindRoles(run, run.profileId, { fast: role("role-credential", "role-model") });
  await bindRoles(run, copy.profile.id, { fast: role("other-credential", "other-model") });
  expect(await side(run)).toMatchObject({ main: 0, role: 1, other: 0 });
  const other = (await run.peer.selectProfile(copy.profile.id)).runtime.session.id;
  expect(await side(run, other)).toMatchObject({ main: 0, role: 0, other: 1 });
  await bindRoles(run, copy.profile.id, {});
  expect(await side(run, other)).toMatchObject({ main: 1, role: 0, other: 0 });
  await run.peer.selectProfile(run.profileId);
  expect(await side(run)).toMatchObject({ main: 0, role: 1 });
});

it("a queued message keeps the roles of the profile it was admitted with", async () => {
  const run = await start();
  await bindRoles(run, run.profileId, { vision: role("role-credential", "role-model") });
  let release!: () => void; // lib target predates Promise.withResolvers
  hold = new Promise<void>((resolve) => (release = resolve));
  for (const sent of [requests, roleRequests]) sent.length = 0;
  const first = run.send();
  await first.accepted;
  await eventually(() => expect(requests.length).toBe(1));
  const queued = run.send([PIXEL]);
  await queued.accepted;
  await bindRoles(run, run.profileId, {}); // the person unbinds the role while it waits
  hold = undefined;
  release();
  await first.done;
  await queued.done;
  expect([requests.length, roleRequests.length]).toEqual([1, 1]);
});

it("the runtime-wide policy no longer takes model roles", async () => {
  const run = await start();
  expect(
    await run.call(
      "client.runtime.policy.set",
      policy({ modelRoles: { fast: role("role-credential", "role-model") } }),
    ),
  ).toMatchObject({ error: { code: -32602 } });
});

it.each([
  ["an unknown role", { turbo: role("a", "b") }],
  ["a role with extra keys", { fast: { ...role("a", "b"), speed: "high" } }],
  ["roles that are not a table", [role("a", "b")]],
])("a profile refuses %s", async (_name, roles) => {
  const run = await start();
  await expect(bindRoles(run, run.profileId, roles as never)).rejects.toThrow(/invalid/i);
  expect(await side(run)).toMatchObject({ main: 1, role: 0 });
});

it("applies the whole policy when one setting's text is far too long, and when an entry is malformed", async () => {
  const run = await start();
  const body = policy({
    redaction: { transcript: true, log: true, patterns: ["(a+)+$"], secretFiles: [] },
    addresses: {
      modelWrites: true,
      ...wholeCatalog(
        { ...modelWritesEntry("x"), id: "later.longText", description: "d".repeat(20_000) },
        { ...modelWritesEntry("x"), id: "later.longValue", value: "v".repeat(20_000) },
        { ...modelWritesEntry("x"), id: "later.manyOptions", options: Array(300).fill("o") },
        { id: "bad", type: "list" },
        {
          id: "ui.fine",
          type: "enum",
          description: "Fine.",
          options: ["a"],
          value: "allowed",
        },
      ),
    },
  });
  expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(MAX_CONTROL_FRAME_BYTES);
  expect(await run.call("client.runtime.policy.set", body)).toMatchObject({
    result: { invalidPatterns: ["(a+)+$"] },
  });
  expect(await run.call("client.address.read", { address: "@settings/ui.fine" })).toMatchObject({
    result: { text: expect.stringContaining("ui.fine = allowed") as string },
  });
  expect(
    await run.call("client.address.read", { address: "@settings/later.longText" }),
  ).toMatchObject({
    error: { code: -32008 },
  });
});

it("the policy's answer length reaches the model's requests, and a bad request setting is refused", async () => {
  const run = await start();
  expect(await run.call("client.runtime.policy.set", policy())).toMatchObject({ result: {} });
  await run.say();
  expect(requests.at(-1)).not.toContain('"verbosity"');
  expect(
    await run.call(
      "client.runtime.policy.set",
      policy({ modelRequest: { sampling: { textVerbosity: "low" } } }),
    ),
  ).toMatchObject({ result: {} });
  await run.say();
  expect(JSON.parse(requests.at(-1) ?? "{}")).toMatchObject({ text: { verbosity: "low" } });
  for (const bad of [{ sampling: { temperature: 9 } }, { sampling: { unknown: 1 } }, "low"])
    expect(
      await run.call("client.runtime.policy.set", policy({ modelRequest: bad as never })),
    ).toMatchObject({ error: { code: -32602 } });
});

it("reads the workspace MCP file only when allowed, and saves a server only after its exact command is approved", async () => {
  const run = await start();
  const { peer, profileId } = run;
  const file = join(run.workspace, ".mcp.json");
  const write = (files: Record<string, unknown>) =>
    writeFileSync(file, JSON.stringify({ mcpServers: files }));
  write({
    files: { command: "/bin/echo", args: ["hi"], env: { TOKEN: "env-s3cr3t-value" } },
    web: {
      type: "http",
      url: "https://mcp.example.test/mcp",
      headers: { "X-Key": "hdr-value-123" },
    },
    local: { command: "./run.sh" },
  });
  expect(await peer.listMcpProjectFile(profileId)).toMatchObject({
    mode: "off",
    present: false,
    candidates: [],
  });
  const allow = (readProjectFile: string) =>
    run.call(
      "client.runtime.policy.set",
      policy({ mcpClient: { ...mcpClient(), readProjectFile } }),
    );
  await allow("ask");
  const listed = await peer.listMcpProjectFile(profileId);
  const by = (id: string) => listed.candidates.find((entry) => entry.id === id);
  expect(by("files")).toMatchObject({
    state: "pending",
    resolvedCommand: "/bin/echo",
    droppedEnvValues: ["TOKEN"],
  });
  expect(by("web")).toMatchObject({ state: "pending", droppedHeaders: ["X-Key"] });
  expect(by("local")).toMatchObject({ state: "rejected" });
  expect(JSON.stringify(listed)).not.toContain("env-s3cr3t-value");
  expect(JSON.stringify(listed)).not.toContain("hdr-value-123");
  expect(Object.keys((await peer.getMcpSettings(profileId)).servers)).toEqual([]);

  const digest = by("files")?.digest ?? "";
  await expect(peer.approveMcpProjectFile(profileId, "files", "0".repeat(64))).rejects.toThrow(
    "review it again",
  );
  await expect(peer.approveMcpProjectFile(profileId, "local", "")).rejects.toThrow(
    "review it again",
  );
  await peer.approveMcpProjectFile(profileId, "files", digest);
  const saved = (await peer.getMcpSettings(profileId)).servers["files"];
  expect(saved).toMatchObject({
    source: "project",
    definition: {
      enabled: false,
      transport: { kind: "stdio", command: "/bin/echo", argv: ["hi"], env: ["TOKEN"] },
    },
  });
  expect(
    (await peer.listMcpProjectFile(profileId)).candidates.find((entry) => entry.id === "files")
      ?.state,
  ).toBe("approved");

  // A command that changed in the file is a new question; the saved one is untouched.
  write({ files: { command: "/bin/echo", args: ["other"] } });
  const changed = await peer.listMcpProjectFile(profileId);
  expect(changed.candidates[0]).toMatchObject({ id: "files", state: "changed" });
  expect(
    (await peer.getMcpSettings(profileId)).servers["files"]?.definition.transport,
  ).toMatchObject({ argv: ["hi"] });

  // `on` saves what is new, disabled, and still leaves a changed command to be approved.
  await allow("on");
  write({
    files: { command: "/bin/echo", args: ["other"] },
    fresh: { command: "/bin/echo", args: ["new"] },
  });
  await peer.listMcpProjectFile(profileId);
  const servers = (await peer.getMcpSettings(profileId)).servers;
  expect(servers["fresh"]?.definition.enabled).toBe(false);
  expect(servers["files"]?.definition.transport).toMatchObject({ argv: ["hi"] });

  // A broken file reports itself and blocks nothing.
  writeFileSync(file, "{ not json");
  expect(await peer.listMcpProjectFile(profileId)).toMatchObject({
    present: true,
    error: "the file is not valid JSON",
    candidates: [],
  });
});

it("marks a session private from its own connection's policy, not from the last connection that set one", async () => {
  const run = await start();
  const normalWindow = await run.another();
  // This window is private; the other window's later policy must not undo that.
  await run.call("client.runtime.policy.set", policy(addressPolicy(true)));
  await normalWindow.call("client.runtime.policy.set", policy(addressPolicy(false)));
  await run.say();
  const found = await run.call("client.address.read", { address: "@session?query=plan" });
  expect(found).toMatchObject({ result: { text: expect.any(String) as string } });
  expect(JSON.stringify(found)).not.toContain(run.sessionId);
  await normalWindow.close();
});

it("lists a session its own connection did not mark private, whatever another window's policy says", async () => {
  const run = await start();
  const privateWindow = await run.another();
  await privateWindow.call("client.runtime.open");
  await privateWindow.call("client.runtime.policy.set", policy(addressPolicy(true)));
  await run.call("client.runtime.policy.set", policy(addressPolicy(false)));
  await run.say();
  const found = await run.call("client.address.read", { address: "@session?query=plan" });
  expect(JSON.stringify(found)).toContain(run.sessionId);
  await privateWindow.close();
});

it("takes from a window what holds for its own sessions alone, and changes nothing for the others", async () => {
  const run = await start();
  const normal = await run.another();
  await normal.call("client.runtime.policy.set", policy(addressPolicy(false)));
  expect(await run.call("client.window.policy.set", { privateSessions: true })).toMatchObject({
    result: {},
  });
  await run.say();
  const search = { address: "@session?query=plan" };
  expect(JSON.stringify(await normal.call("client.address.read", search))).not.toContain(
    run.sessionId,
  );
  for (const bad of [{}, { privateSessions: "yes" }, { privateSessions: true, offline: true }])
    expect(await run.call("client.window.policy.set", bad)).toMatchObject({
      error: { message: "invalid window policy" },
    });
  await normal.close();
});

const densityEntry = (value: string, extra: ControlObject = {}): ControlObject => ({
  id: "ui.density",
  type: "enum",
  description: "Row spacing.",
  options: ["roomy", "tight"],
  value,
  ...extra,
});

it("answers from the catalog a later policy sent, never from the one it replaced", async () => {
  const run = await start();
  const read = async () =>
    JSON.stringify(await run.call("client.address.read", { address: "@settings/ui.density" }));
  await run.call(
    "client.runtime.policy.set",
    policy({ addresses: { modelWrites: false, ...wholeCatalog(densityEntry("roomy")) } }),
  );
  expect(await read()).toContain("ui.density = roomy");
  await run.call(
    "client.runtime.policy.set",
    policy({
      addresses: {
        modelWrites: false,
        settingCatalog: {
          revision: "r2",
          entries: [densityEntry("tight", { description: "Gaps." })],
        },
      },
    }),
  );
  const replaced = await read();
  expect(replaced).toContain("ui.density = tight");
  expect(replaced).toContain("Gaps.");
  expect(replaced).not.toContain("Row spacing.");
});

// A kept piece of a parsed frame can hold the whole frame text: with 40 plugins, 1.2 MB a window.
it("keeps the catalog a policy sent without holding the frame it came in", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const run = await start();
  const body = policy({
    addresses: {
      modelWrites: false,
      ...wholeCatalog({
        id: "ui.density",
        type: "enum",
        description: "Row spacing between transcript entries.",
        options: ["roomy", "tight"],
        value: "roomy",
      }),
    },
  });
  const used = () => {
    collect();
    return process.memoryUsage().heapUsed;
  };
  await run.call("client.runtime.policy.set", body);
  const before = used();
  // The same policy in a frame padded by a 900 KB request ID, which the runtime only echoes.
  // Only the status is kept: the reply echoes the ID.
  const status = Object.keys(
    parseRpcEnvelope(
      await run.client.sendFrame(
        encodeRpcRequest("client.runtime.policy.set", `padded-${"x".repeat(900_000)}`, body),
      ),
    ),
  );
  expect(status).toContain("result");
  expect(
    JSON.stringify(await run.call("client.address.read", { address: "@settings/ui.density" })),
  ).toContain("ui.density = roomy");
  expect(used() - before).toBeLessThan(400_000);
});

it("keeps out of searches what a private connection starts, a copy or an import too, and not a session it joined", async () => {
  const run = await start();
  await run.call("client.runtime.policy.set", policy(addressPolicy(false)));
  await run.say();
  await run.call("client.runtime.policy.set", policy(addressPolicy(true)));
  await run.say();
  const found = async () =>
    JSON.stringify(await run.call("client.address.read", { address: "@session?query=plan" }));
  expect(await found()).toContain(run.sessionId);

  const fork = await run.call("client.session.fork", { excerptChars: 12 });
  if (fork.kind !== "response" || "error" in fork) throw new Error(JSON.stringify(fork));
  const sessionId = (fork.result as ControlObject)["sessionId"] as string;
  expect(await found()).not.toContain(sessionId);

  const path = join(run.workspace, "copy.tar.gz");
  await run.call("client.session.pack", {
    sessionId: run.sessionId,
    path,
    includeFiles: false,
    maxBytes: 1_000_000,
  });
  const unpacked = await run.call("client.session.unpack", {
    path,
    maxBytes: 1_000_000,
    apply: true,
  });
  const { imported } = (unpacked as unknown as { result: { imported: { sessionId: string } } })
    .result;
  expect(await found()).not.toContain(imported.sessionId);
  expect(await found()).toContain(run.sessionId);
});
