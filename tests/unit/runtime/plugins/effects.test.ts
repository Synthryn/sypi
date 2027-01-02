import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  PluginEffectLedger,
  PrivateEffectState,
  EffectFailure,
  EffectCancellation,
  EffectRefusal,
  type EffectBackend,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import type {
  PluginHostEffectSpec,
  PluginHostJson,
} from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { DatabaseSync } from "node:sqlite";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  applyGrantCommand,
  type AuthoritySnapshot,
} from "../../../../packages/runtime/src/permissions/grants.ts";
import {
  createGrantService,
  type GrantDecision,
} from "../../../../packages/runtime/src/service/grants.ts";
import {
  pluginConsentPreparation,
  type PluginConsentTarget,
} from "../../../../packages/runtime/src/plugins/dispatch-effects.ts";
import { PluginTurnBackend } from "../../../../packages/runtime/src/plugins/turn-service.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";

const input: EffectOccurrenceInput = {
  instance: {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId: "original",
    generation: "g1",
    configRevision: "c1",
    stateNamespace: "private",
    package: {
      origin: "local",
      id: "example",
      digest: "sha256-reviewed",
      version: { major: 1, minor: 0, patch: 0 },
    },
  },
  purpose: "invocation",
  admittedConfig: { revision: "c1" },
  registryLease: "lease-g1",
  operationId: "operation",
  runId: "run",
  permissionMode: "declared",
  requestedCapabilities: ["desktop.submit", "state.read", "state.write"],
  permissionCeiling: ["desktop.submit", "state.read", "state.write"],
  deadline: 10000,
};
const desktop: PluginHostEffectSpec = { kind: "desktop.submit", title: "notice", body: "original" };

it("model submission requires a user command binding and rejects a wider ceiling", async () => {
  const turns = new PluginTurnBackend();
  const submitted: string[] = [];
  const release = turns.bindSubmission("operation", async (text) => {
    submitted.push(text);
    return { text: "Final review", usage: { tokens: 0, costUsd: 0, unpriced: false } };
  });
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "model.submit": turns },
    () => 0,
  );
  const issue = (purpose: EffectOccurrenceInput["purpose"], operationId = "operation") =>
    ledger.issue({
      ...input,
      purpose,
      operationId,
      requestedCapabilities: ["model.submit"],
      permissionCeiling: ["model.submit"],
    });
  const effect = { kind: "model.submit", text: "Review", admission: "read-only" } as const;
  const perform = (occurrenceId: string) =>
    ledger.execute(
      ledger.admit({
        instanceId: "instance",
        occurrenceId,
        remainingMs: 1000,
        effect,
      }),
    );
  expect(() => perform(issue("initialization"))).toThrow("not-authorized");
  for (const purpose of ["observation", "client-action"] as const)
    expect(await perform(issue(purpose))).toMatchObject({
      status: "refused",
      effects: "none",
      reason: "not-authorized",
    });
  expect(await perform(issue("invocation", "background"))).toMatchObject({
    status: "refused",
    effects: "none",
    reason: "not-authorized",
  });
  const occurrenceId = issue("invocation");
  // A package asks for read-only and nothing else: the unattended mode is the profile's, not its.
  for (const wider of ["unrestricted", "unattended", "pre-approved"])
    expect(() =>
      ledger.admit({
        instanceId: "instance",
        occurrenceId,
        remainingMs: 1000,
        effect: { ...effect, admission: wider } as unknown as PluginHostEffectSpec,
      }),
    ).toThrow("invalid plugin host frame");
  expect(await perform(occurrenceId)).toMatchObject({
    status: "completed",
    value: { text: "Final review", usage: { tokens: 0, costUsd: 0, unpriced: false } },
  });
  release();
  expect(await perform(issue("invocation"))).toMatchObject({
    status: "refused",
    effects: "none",
    reason: "not-authorized",
  });
  expect(submitted).toEqual(["Review"]);
});
it.each([false, true])(
  "model submission refreshes owned read grants without crossing revocation: %s",
  async (revoke) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-submit-consent-"));
    const journal = await openJournal(join(root, "journal.sqlite"));
    const database = new DatabaseSync(join(root, "journal.sqlite"), { readOnly: true });
    const grants = createGrantService({ store: journal.grants, workspaceId: root, notify() {} });
    const execution = {
      profileId: "original",
      runId: "run",
      generation: "g1",
      configRevision: "c1",
    };
    const grantRead = async (approvalId: string) => {
      const target = {
        approvalId,
        execution: { ...execution, runId: "nested-run" },
        refreshOwner: { execution, operationId: "operation" },
        target: { path: "fixture.ts" },
        selectors: [
          { family: "file", operations: ["read"], resource: { kind: "exact", path: "fixture.ts" } },
        ] as Parameters<typeof grants.offers>[0]["selectors"],
      };
      const offers = await grants.offers(target);
      const offer = offers.offers.find((item) => item.scope.kind === "workspace");
      if (!offer) throw new Error("Missing read offer");
      await grants.decide(
        approvalId,
        target.target,
        {
          decision: "always-workspace",
          offerId: offer.id,
          expectedEpoch: offers.epoch,
          revision: offers.revision,
          highRiskConfirmed: offer.highRisk,
        },
        () => true,
      );
    };
    const turns = new PluginTurnBackend();
    turns.bindSubmission("operation", async () => {
      await grantRead("read");
      if (revoke) {
        const snapshot = await grants.read("original");
        const grant = snapshot.grants.find((item) => item.status === "active");
        if (!grant) throw new Error("Missing read grant");
        await grants.revoke({
          profileId: "original",
          incarnation: snapshot.incarnation,
          expectedEpoch: snapshot.epoch,
          grantId: grant.id,
          expectedRevision: grant.revision,
          revokedAt: new Date().toISOString(),
        });
        await grantRead("later-read");
      }
      return { text: "Retained review", usage: { tokens: 0, costUsd: 0, unpriced: false } };
    });
    // The clock is fixed, so the ledger's deadline timer must be too: journal work may be slow.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ledger = new PluginEffectLedger(
      {
        current() {
          const snapshot = applyGrantCommand(database, {
            kind: "read",
            profileId: "original",
          }) as AuthoritySnapshot;
          return { epoch: snapshot.epoch, allowed: true };
        },
        prepare: pluginConsentPreparation(grants.enforcement, async () => {
          throw new Error("Declared submission needs no consent");
        }),
      },
      { "model.submit": turns },
      () => 0,
    );
    try {
      const occurrenceId = ledger.issue({
        ...input,
        requestedCapabilities: ["model.submit"],
        permissionCeiling: ["model.submit"],
      });
      const result = await ledger.execute(
        ledger.admit({
          instanceId: "instance",
          occurrenceId,
          remainingMs: 5000,
          effect: { kind: "model.submit", text: "Review", admission: "read-only" },
        }),
      );
      expect(result).toMatchObject({
        status: "completed",
        effects: "known",
        value: { usage: { tokens: 0, costUsd: 0, unpriced: false } },
        reason: revoke ? "not-authorized" : null,
      });
      // A revoked run still answers what it used, never what it said.
      expect(JSON.stringify(result).includes("Retained review")).toBe(!revoke);
    } finally {
      vi.useRealTimers();
      database.close();
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
class DesktopPort implements EffectBackend {
  readonly capMs = 5000;
  readonly submitted: PluginHostEffectSpec[] = [];
  readonly acquired = gate();
  readonly dispatched = gate();
  before?: Promise<void>;
  after?: Promise<void>;
  async prepare(effect: PluginHostEffectSpec) {
    this.acquired.resolve();
    await this.before;
    return {
      dispatch: async (): Promise<PluginHostJson> => {
        this.submitted.push(effect);
        this.dispatched.resolve();
        await this.after;
        return { status: "submitted" };
      },
      release() {},
    };
  }
}
function setup(port = new DesktopPort(), admitted = input) {
  let epoch = 0;
  let allowed = true;
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch, allowed }) },
    { "desktop.submit": port },
    () => 0,
  );
  const occurrenceId = ledger.issue(admitted);
  const admit = (effect = desktop) =>
    ledger.admit({
      instanceId: admitted.instance.instanceId,
      occurrenceId,
      remainingMs: 1000,
      effect,
    });
  return {
    port,
    ledger,
    admit,
    revoke() {
      epoch++;
      allowed = false;
    },
  };
}

it("backend failures keep their certainty and pre-dispatch cancellation", async () => {
  for (const [error, status, effects, reason] of [
    [
      new EffectFailure({ effects: "none", reason: "not-delivered" }),
      "failed",
      "none",
      "not-delivered",
    ],
    [
      new EffectFailure({ effects: "known", reason: "partial-delivery" }),
      "failed",
      "known",
      "partial-delivery",
    ],
    [
      new EffectCancellation("cancelled-before-dispatch"),
      "cancelled",
      "none",
      "cancelled-before-dispatch",
    ],
    [new EffectRefusal("not-authorized"), "refused", "none", "not-authorized"],
    [new Error("lost-response"), "unknown", "unknown", "unavailable"],
    [null, "completed", "known", null],
  ] as const) {
    let released = false;
    const ledger = new PluginEffectLedger(
      { current: () => ({ epoch: 0, allowed: true }) },
      {
        "desktop.submit": {
          capMs: 5000,
          async prepare() {
            return {
              async dispatch() {
                if (error) throw error;
                return { status: "submitted" };
              },
              release() {
                released = true;
              },
            };
          },
        },
      },
      () => 0,
    );
    const occurrenceId = ledger.issue(input);
    const action = ledger.admit({
      instanceId: input.instance.instanceId,
      occurrenceId,
      remainingMs: 1000,
      effect: desktop,
    });
    expect(await ledger.execute(action)).toMatchObject({ status, effects, reason });
    expect(released).toBe(true);
    await expect(ledger.execute(action)).rejects.toThrow("already-terminal");
    ledger.close(occurrenceId);
  }
});

it("settled effect frames release byte capacity without removing replay or concurrent limits", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-effect-capacity-"));
  const workspace = mkdtempSync(join(realpathSync(tmpdir()), "sypi-effect-work-"));
  const store = new PrivateEffectState(root, workspace);
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "state.compare-exchange": store },
    () => 0,
  );
  const occurrenceId = ledger.issue(input);
  let index = 0;
  const admit = () =>
    ledger.admit({
      instanceId: input.instance.instanceId,
      occurrenceId,
      remainingMs: 1000,
      effect: {
        kind: "state.compare-exchange",
        key: `document-${index++}`,
        expectedRevision: null,
        value: Array.from({ length: 4 }, () => "x".repeat(14000)),
      },
    });
  try {
    for (let count = 0; count < 6; count++) {
      const action = admit();
      expect(await ledger.execute(action)).toMatchObject({ status: "completed" });
      await expect(ledger.execute(action)).rejects.toThrow("already-terminal");
    }
    const pending = Array.from({ length: 4 }, admit);
    expect(() => admit()).toThrow("limit-exceeded");
    const first = pending[0];
    if (!first) throw new Error("Missing pending effect");
    expect(await ledger.execute(first)).toMatchObject({ status: "completed" });
    expect(() => admit()).not.toThrow();
    expect(() => admit()).toThrow("limit-exceeded");
  } finally {
    ledger.closeAll();
    rmSync(root, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("revocation after callback blocks dispatch beside a permitted effect", async () => {
  const blocked = gate();
  const s = setup();
  s.port.before = blocked.promise;
  const action = s.admit();
  const pending = s.ledger.execute(action);
  await s.port.acquired.promise;
  s.revoke();
  blocked.resolve();
  expect(await pending).toMatchObject({
    status: "refused",
    effects: "none",
    reason: "not-authorized",
  });
  expect(s.port.submitted).toEqual([]);
  const permitted = setup();
  expect(await permitted.ledger.execute(permitted.admit())).toMatchObject({
    status: "completed",
    effects: "known",
  });
  expect(permitted.port.submitted).toEqual([desktop]);
});

it("changed arguments and duplicate execute cannot repeat an admitted effect", async () => {
  const s = setup();
  const spec = { ...desktop, body: "captured" };
  const action = s.admit(spec);
  spec.body = "changed";
  await expect(s.ledger.execute({ ...action, effect: desktop } as typeof action)).rejects.toThrow(
    "stale-contract",
  );
  const first = s.ledger.execute(action);
  await expect(s.ledger.execute(action)).rejects.toThrow("already-terminal");
  expect(await first).toMatchObject({ status: "completed" });
  await expect(s.ledger.execute(action)).rejects.toThrow("already-terminal");
  expect(s.port.submitted).toEqual([{ ...desktop, body: "captured" }]);
  s.ledger.close(action.occurrenceId);
  await expect(s.ledger.execute(action)).rejects.toThrow("stale-instance");
  await expect(setup().ledger.execute(action)).rejects.toThrow("stale-instance");
});

it("cancelled submitted effect remains unknown while undispatched control has no effect", async () => {
  const finish = gate();
  const s = setup();
  s.port.after = finish.promise;
  const action = s.admit();
  const pending = s.ledger.execute(action);
  await s.port.dispatched.promise;
  expect(s.ledger.cancel({ ...action, reason: "user" }).status).toBe("accepted");
  expect(await pending).toMatchObject({ status: "unknown", effects: "unknown" });
  await expect(s.ledger.execute(action)).rejects.toThrow("already-terminal");
  finish.resolve();
  expect(s.port.submitted).toEqual([desktop]);
  const control = setup();
  const unstarted = control.admit();
  control.ledger.cancel({ ...unstarted, reason: "user" });
  await expect(control.ledger.execute(unstarted)).rejects.toThrow("already-terminal");
  expect(control.port.submitted).toEqual([]);
});

it("inherit profile permissions resolve from the admitted profile not the current selection", async () => {
  let selected = "original";
  const port = new DesktopPort();
  const profiles: Record<string, boolean> = { original: true, other: false };
  const ledger = new PluginEffectLedger(
    {
      current: (occurrence) => ({
        epoch: 0,
        allowed: profiles[occurrence.instance.profileId] === true,
      }),
    },
    { "desktop.submit": port },
    () => 0,
  );
  const occurrenceId = ledger.issue({
    ...input,
    permissionMode: "inherit-profile",
    requestedCapabilities: [],
  });
  selected = "other";
  const action = ledger.admit({
    instanceId: "instance",
    occurrenceId,
    effect: desktop,
    remainingMs: 1000,
  });
  expect(await ledger.execute(action)).toMatchObject({ status: "completed" });
  expect(port.submitted).toEqual([desktop]);
  const other = ledger.issue({
    ...input,
    instance: { ...input.instance, profileId: selected },
    permissionMode: "inherit-profile",
    requestedCapabilities: [],
  });
  expect(() =>
    ledger.admit({
      instanceId: "instance",
      occurrenceId: other,
      effect: desktop,
      remainingMs: 1000,
    }),
  ).toThrow("not-authorized");
});

it("effect deadline is fixed at first admission", async () => {
  let now = 0;
  const port = new DesktopPort();
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "desktop.submit": port },
    () => now,
  );
  const occurrenceId = ledger.issue(input);
  const action = ledger.admit({
    instanceId: "instance",
    occurrenceId,
    effect: desktop,
    remainingMs: 10,
  });
  now = 11;
  expect(await ledger.execute({ ...action, remainingMs: 100000 })).toMatchObject({
    status: "cancelled",
    effects: "none",
  });
  expect(port.submitted).toEqual([]);
  expect(
    await ledger.execute(
      ledger.admit({ instanceId: "instance", occurrenceId, effect: desktop, remainingMs: 100 }),
    ),
  ).toMatchObject({ status: "completed" });
  expect(port.submitted).toEqual([desktop]);
});

it("namespaced state compare exchange preserves revision and unknown publication", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-effect-state-"));
  const workspace = mkdtempSync(join(realpathSync(tmpdir()), "sypi-effect-work-"));
  let uncertain = false;
  const generations = new PluginGenerationRegistry();
  const graph = { revision: "g1", packages: [] };
  generations.commit(graph, [], () => graph);
  const store = new PrivateEffectState(
    root,
    workspace,
    (path, value, maximum) => {
      expect(generations.drainStatus("g1").references["state-writer"]).toBe(1);
      writePrivateJsonAtomic(path, value, maximum);
      if (uncertain) throw new Error("publication acknowledgement lost");
    },
    generations,
  );
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "state.read": store, "state.compare-exchange": store },
    () => 0,
  );
  const occurrenceId = ledger.issue(input);
  const perform = (effect: PluginHostEffectSpec, occurrence = occurrenceId) =>
    ledger.execute(
      ledger.admit({ instanceId: "instance", occurrenceId: occurrence, remainingMs: 1000, effect }),
    );
  try {
    const first = await perform({
      kind: "state.compare-exchange",
      key: "document",
      expectedRevision: null,
      value: { note: "saved" },
    });
    expect(first.status).toBe("completed");
    const saved = first.value as { revision: string; mutation: Record<string, unknown> };
    expect(saved.mutation).toMatchObject({
      occurrenceId,
      actionId: first.actionId,
      packageDigest: "sha256-reviewed",
      generation: "g1",
      operationId: "operation",
      runId: "run",
      beforeRevision: null,
      afterRevision: saved.revision,
    });
    expect(
      await perform({
        kind: "state.compare-exchange",
        key: "document",
        expectedRevision: null,
        value: null,
      }),
    ).toMatchObject({ effects: "none", reason: "revision-conflict" });
    const deleted = await perform({
      kind: "state.compare-exchange",
      key: "document",
      expectedRevision: saved.revision,
      value: null,
    });
    const deletion = deleted.value as { revision: string };
    expect(deletion.revision).not.toBe(saved.revision);
    expect((await perform({ kind: "state.read", key: "document" })).value).toMatchObject({
      revision: deletion.revision,
      value: null,
    });
    const other = ledger.issue({ ...input, instance: { ...input.instance, profileId: "other" } });
    expect((await perform({ kind: "state.read", key: "document" }, other)).value).toEqual({
      revision: null,
      value: null,
      mutation: null,
    });
    uncertain = true;
    const lost = await perform({
      kind: "state.compare-exchange",
      key: "document",
      expectedRevision: deletion.revision,
      value: "published",
    });
    expect(lost).toMatchObject({ status: "unknown", effects: "unknown" });
    const reopened = (await perform({ kind: "state.read", key: "document" })).value;
    expect(reopened).toMatchObject({
      value: "published",
      mutation: { actionId: lost.actionId, beforeRevision: deletion.revision },
    });
  } finally {
    ledger.closeAll();
    rmSync(root, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("managed state refuses a document whose later read response would overflow", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-state-roundtrip-"));
  const workspace = mkdtempSync(join(realpathSync(tmpdir()), "sypi-state-work-"));
  let document: Record<string, unknown> = {};
  const store = new PrivateEffectState(root, workspace, (path, value, maximum) => {
    document = value as Record<string, unknown>;
    writePrivateJsonAtomic(path, value, maximum);
  });
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "state.read": store, "state.compare-exchange": store },
    () => 0,
  );
  const occurrenceId = ledger.issue(input);
  const perform = (effect: PluginHostEffectSpec) =>
    ledger.execute(
      ledger.admit({
        instanceId: "instance",
        occurrenceId,
        remainingMs: 1000,
        effect,
      }),
    );
  try {
    expect(
      await perform({
        kind: "state.compare-exchange",
        key: "document",
        expectedRevision: null,
        value: "saved",
      }),
    ).toMatchObject({ status: "completed" });
    // "near-max" has the same byte length as "document", so ownership metadata sizes identically.
    const bytes =
      65535 - Buffer.byteLength(JSON.stringify({ ...document, value: ["", "", "", ""] }));
    const value = Array.from({ length: 4 }, (_, index) =>
      "x".repeat(Math.floor(bytes / 4) + (index < bytes % 4 ? 1 : 0)),
    );
    expect(Buffer.byteLength(JSON.stringify({ ...document, value })) + 1).toBe(65536);
    expect(
      await perform({
        kind: "state.compare-exchange",
        key: "near-max",
        expectedRevision: null,
        value,
      }),
    ).toMatchObject({ status: "refused", effects: "none", reason: "limit-exceeded" });
    expect(await perform({ kind: "state.read", key: "near-max" })).toMatchObject({
      status: "completed",
      value: { revision: null, value: null },
    });
    const read = await perform({ kind: "state.read", key: "document" });
    expect(read).toMatchObject({ status: "completed", value: { value: "saved" } });
    // Array.isArray does not narrow readonly JSON arrays, so read the record field directly.
    const revision = (read.value as { readonly revision?: unknown } | null | undefined)?.revision;
    if (typeof revision !== "string") throw new Error("Missing managed revision");
    expect(
      await perform({
        kind: "state.compare-exchange",
        key: "document",
        expectedRevision: revision,
        value: null,
      }),
    ).toMatchObject({ status: "completed" });
  } finally {
    ledger.closeAll();
    rmSync(root, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("purge retains unattributed legacy state until its authenticated key is read", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-effect-legacy-"));
  const workspace = mkdtempSync(join(realpathSync(tmpdir()), "sypi-effect-work-"));
  const store = new PrivateEffectState(root, workspace);
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "state.read": store, "state.compare-exchange": store },
    () => 0,
  );
  const occurrenceId = ledger.issue(input);
  const perform = (effect: PluginHostEffectSpec) =>
    ledger.execute(
      ledger.admit({
        instanceId: input.instance.instanceId,
        occurrenceId,
        effect,
        remainingMs: 1000,
      }),
    );
  try {
    expect(
      await perform({
        kind: "state.compare-exchange",
        key: "document",
        expectedRevision: null,
        value: "legacy",
      }),
    ).toMatchObject({ status: "completed" });
    const file = store.packageData("local", "example").files[0];
    if (!file) throw new Error("missing persisted state");
    const document = readPrivateJson(file.path, 65536) as Record<string, unknown>;
    delete document["owner"];
    // Exactly fills the legacy budget: state at the limit must stay readable once an owner is attributed.
    const legacy = [...Array<string>(4).fill("x".repeat(16000)), ""];
    document["value"] = legacy;
    legacy[4] = "x".repeat(65536 - Buffer.byteLength(JSON.stringify(document)) - 1);
    expect(Buffer.byteLength(JSON.stringify(document)) + 1).toBe(65536);
    writePrivateJsonAtomic(file.path, document, 65536);
    expect(store.purgePackage("local", "example")).toEqual([
      "unattributed legacy plugin state retained",
    ]);
    expect(readPrivateJson(file.path, 65536)).toMatchObject({ value: legacy });
    expect(store.packageData("local", "example")).toMatchObject({
      namespaces: [],
      unattributed: true,
    });
    // Exercise storage directly: the outer effect response has its own smaller payload budget.
    const context = {
      occurrence: input,
      occurrenceId,
      actionId: "read-legacy",
      actionRevision: "read-legacy",
      signal: new AbortController().signal,
      deadline: 1000,
      assertCurrent() {},
    };
    const migrated = await store.prepare({ kind: "state.read", key: "document" }, context);
    expect(await migrated.dispatch()).toMatchObject({
      value: legacy,
      mutation: document["mutation"],
    });
    const reopened = new PrivateEffectState(root, workspace);
    const read = await reopened.prepare({ kind: "state.read", key: "document" }, context);
    expect(await read.dispatch()).toMatchObject({ value: legacy, mutation: document["mutation"] });
    expect(store.packageData("local", "example")).toMatchObject({
      namespaces: [{ profileId: "original", namespace: "private" }],
      unattributed: false,
    });
    expect(store.purgePackage("local", "example")).toEqual([]);
    expect((await perform({ kind: "state.read", key: "document" })).value).toEqual({
      revision: null,
      value: null,
      mutation: null,
    });
  } finally {
    ledger.closeAll();
    rmSync(root, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("trusted approval binds the issued action and captured arguments before dispatch", async () => {
  const port = new DesktopPort();
  let approved: string | undefined;
  const backend: EffectBackend = {
    capMs: 1000,
    async prepare(effect, context) {
      approved = context.actionId;
      return port.prepare(effect);
    },
  };
  const ledger = new PluginEffectLedger(
    {
      current: (_owner, effect, check) => ({
        epoch: 0,
        allowed:
          check.phase !== "dispatch" ||
          (check.actionId === approved &&
            effect.kind === "desktop.submit" &&
            effect.body === "original"),
      }),
    },
    { "desktop.submit": backend },
    () => 0,
  );
  const occurrenceId = ledger.issue(input);
  const action = ledger.admit({
    instanceId: "instance",
    occurrenceId,
    effect: desktop,
    remainingMs: 1000,
  });
  expect(await ledger.execute(action)).toMatchObject({ status: "completed" });
  expect(port.submitted).toEqual([desktop]);
  const changed = ledger.admit({
    instanceId: "instance",
    occurrenceId,
    effect: { ...desktop, body: "unapproved" },
    remainingMs: 1000,
  });
  expect(await ledger.execute(changed)).toMatchObject({ status: "refused", effects: "none" });
  expect(port.submitted).toEqual([desktop]);
});

it("declared and admitted ceilings cannot grant absent capabilities or initialize effects", async () => {
  for (const denied of [
    { ...input, requestedCapabilities: [] },
    { ...input, requestedCapabilities: ["unknown"] },
    { ...input, permissionCeiling: [] },
    { ...input, purpose: "initialization" as const },
  ]) {
    const s = setup(new DesktopPort(), denied);
    expect(() => s.admit()).toThrow("not-authorized");
    expect(s.port.submitted).toEqual([]);
  }
  const permitted = setup();
  expect(await permitted.ledger.execute(permitted.admit())).toMatchObject({ status: "completed" });
  expect(permitted.port.submitted).toEqual([desktop]);
});

it("terminal tombstones exhaust admission rather than evicting executable identities", async () => {
  const s = setup();
  const first = s.admit();
  s.ledger.cancel({ ...first, reason: "user" });
  for (let index = 1; index < 128; index++) {
    const action = s.admit();
    s.ledger.cancel({ ...action, reason: "user" });
  }
  expect(() => s.admit()).toThrow("limit-exceeded");
  await expect(s.ledger.execute(first)).rejects.toThrow("already-terminal");
  expect(s.port.submitted).toEqual([]);
  s.ledger.close(first.occurrenceId);
  const occurrenceId = s.ledger.issue(input);
  const action = s.ledger.admit({
    instanceId: "instance",
    occurrenceId,
    effect: desktop,
    remainingMs: 1000,
  });
  expect(await s.ledger.execute(action)).toMatchObject({ status: "completed" });
  expect(s.port.submitted).toEqual([desktop]);
});

const panelUpdate: PluginHostEffectSpec = {
  kind: "presentation.publish",
  registrationId: "registered",
  expectedRevision: "view-v1",
  delivery: {
    kind: "panel",
    view: {
      target: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        operationId: "operation",
      },
      execution: { profileId: "original", runId: "run", generation: "g1", configRevision: "c1" },
      scope: {
        pluginId: "example",
        pluginGeneration: "g1",
        viewId: "view",
        viewRevision: "view-v1",
      },
      requiredInteractions: ["text"],
      fallback: { kind: "text", text: "Status" },
      root: { kind: "text", nodeId: "status", text: "Status" },
    },
  },
};

it("a panel can redraw once a second for five minutes, but a flood still reaches the limit", async () => {
  let now = 0;
  let delivered = 0;
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "presentation.publish": {
        capMs: 1000,
        async prepare() {
          return {
            async dispatch() {
              delivered++;
              return { deliveryId: "host-delivery", status: "accepted" };
            },
            release() {},
          };
        },
      },
    },
    () => now,
    {
      protocol: { major: 1, minor: 1 },
      features: ["contribution.registry.v1", "contribution.portable.v1"],
      interactions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  );
  const issue = () =>
    ledger.issue({
      ...input,
      deadline: 1_000_000,
      requestedCapabilities: ["presentation.publish"],
      permissionCeiling: ["presentation.publish"],
    });
  const admit = (occurrenceId: string) =>
    ledger.admit({
      instanceId: "instance",
      occurrenceId,
      effect: panelUpdate,
      remainingMs: 1000,
    });
  const steady = issue();
  const first = admit(steady);
  await ledger.execute(first);
  for (let second = 1; second < 300; second++) {
    now = second * 1000;
    expect(await ledger.execute(admit(steady))).toMatchObject({ status: "completed" });
  }
  await expect(ledger.execute(first)).rejects.toThrow("stale-scope");
  expect(delivered).toBe(300);
  ledger.close(steady);
  const flood = issue();
  for (let index = 0; index < 128; index++) await ledger.execute(admit(flood));
  expect(() => admit(flood)).toThrow("limit-exceeded");
  expect(delivered).toBe(428);
});

it("helpers that run for a long time leave room for other effects, but a flood of questions does not", async () => {
  let now = 0;
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    Object.fromEntries(
      (["child.await", "child.status"] as const).map((kind) => [
        kind,
        {
          capMs: 120_000,
          prepare: async () => ({ dispatch: async () => ({}), release() {} }),
        } satisfies EffectBackend,
      ]),
    ),
    () => now,
  );
  const issue = () =>
    ledger.issue({
      ...input,
      deadline: 10_000_000,
      requestedCapabilities: ["child.await", "child.status"],
      permissionCeiling: ["child.await", "child.status"],
    });
  const ask = (occurrenceId: string, kind: "child.await" | "child.status", childRunId: string) =>
    ledger.admit({
      instanceId: "instance",
      occurrenceId,
      effect: { kind, parentRunId: "run", childRunId },
      remainingMs: 1000,
    });
  const waiting = issue();
  const first = ask(waiting, "child.await", "child-0");
  await ledger.execute(first);
  // The host ends each wait after two minutes at most; the plugin then asks and waits again.
  for (let round = 1; round <= 10; round++) {
    now = round * 115_000;
    for (let child = 0; child < 16; child++)
      for (const kind of ["child.status", "child.await"] as const)
        expect(await ledger.execute(ask(waiting, kind, `child-${child}`))).toMatchObject({
          status: "completed",
        });
  }
  await expect(ledger.execute(first)).rejects.toThrow("stale-scope");
  ledger.close(waiting);
  const flood = issue();
  for (let index = 0; index < 128; index++)
    await ledger.execute(ask(flood, "child.status", "child-0"));
  expect(() => ask(flood, "child.status", "child-0")).toThrow("limit-exceeded");
});

it("generic presentation and network ports retain exact destinations and refuse credential overrides", async () => {
  const published: PluginHostEffectSpec[] = [];
  const posted: PluginHostEffectSpec[] = [];
  const ledger = new PluginEffectLedger(
    {
      current: (_owner, effect) => ({
        epoch: 0,
        allowed:
          effect.kind !== "network.request" ||
          (effect.destinationId === "configured" &&
            effect.destinationRevision === "destination-v1"),
      }),
    },
    {
      "presentation.publish": {
        capMs: 1000,
        async prepare(effect) {
          return {
            async dispatch() {
              published.push(effect);
              return { deliveryId: "host-delivery", status: "accepted" };
            },
            release() {},
          };
        },
      },
      "network.request": {
        capMs: 1000,
        async prepare(effect) {
          return {
            async dispatch() {
              posted.push(effect);
              return { statusCode: 202, body: "accepted" };
            },
            release() {},
          };
        },
      },
    },
    () => 0,
    {
      protocol: { major: 1, minor: 1 },
      features: ["contribution.registry.v1", "contribution.portable.v1"],
      interactions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  );
  const occurrenceId = ledger.issue({
    ...input,
    requestedCapabilities: ["presentation.publish", "network.request"],
    permissionCeiling: ["presentation.publish", "network.request"],
  });
  const effect: PluginHostEffectSpec = {
    kind: "presentation.publish",
    registrationId: "registered",
    expectedRevision: "view-v1",
    delivery: {
      kind: "panel",
      view: {
        target: {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          operationId: "operation",
        },
        execution: { profileId: "original", runId: "run", generation: "g1", configRevision: "c1" },
        scope: {
          pluginId: "example",
          pluginGeneration: "g1",
          viewId: "view",
          viewRevision: "view-v1",
        },
        requiredInteractions: ["text"],
        fallback: { kind: "text", text: "Status" },
        root: { kind: "text", nodeId: "status", text: "Status" },
      },
    },
  };
  const admit = (spec: PluginHostEffectSpec) =>
    ledger.admit({ instanceId: "instance", occurrenceId, effect: spec, remainingMs: 1000 });
  expect(await ledger.execute(admit(effect))).toMatchObject({
    value: { deliveryId: "host-delivery", status: "accepted" },
  });
  expect(published).toEqual([effect]);
  const request: PluginHostEffectSpec = {
    kind: "network.request",
    destinationId: "configured",
    destinationRevision: "destination-v1",
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "body",
  };
  expect(() => admit({ ...request, headers: { Host: "other" } })).toThrow("not-authorized");
  expect(() => admit({ ...request, headers: { Authorization: "secret" } })).toThrow(
    "not-authorized",
  );
  expect(() => admit({ ...request, destinationRevision: "changed" })).toThrow("not-authorized");
  expect(await ledger.execute(admit(request))).toMatchObject({
    value: { statusCode: 202, body: "accepted" },
  });
  expect(posted).toEqual([request]);
});

it("detached submitted work retains original late settlement without replaying or releasing revoked data", async () => {
  const finish = gate();
  const recorded = gate();
  const port = new DesktopPort();
  port.after = finish.promise;
  const settlements: {
    profile: string;
    generation: string;
    status: string;
    value: PluginHostJson;
  }[] = [];
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "desktop.submit": port },
    () => 0,
    undefined,
    (owner, outcome) => {
      settlements.push({
        profile: owner.instance.profileId,
        generation: owner.instance.generation,
        status: outcome.status,
        value: outcome.value,
      });
      if (outcome.status === "completed") recorded.resolve();
    },
  );
  const occurrenceId = ledger.issue(input);
  const action = ledger.admit({
    instanceId: "instance",
    occurrenceId,
    effect: desktop,
    remainingMs: 1000,
  });
  const pending = ledger.execute(action);
  await port.dispatched.promise;
  ledger.fence("original");
  expect(await pending).toMatchObject({ status: "unknown", effects: "unknown" });
  ledger.close(occurrenceId);
  finish.resolve();
  await recorded.promise;
  expect(settlements).toEqual([
    { profile: "original", generation: "g1", status: "unknown", value: null },
    { profile: "original", generation: "g1", status: "completed", value: null },
  ]);
  expect(port.submitted).toEqual([desktop]);
  await expect(ledger.execute(action)).rejects.toThrow("stale-instance");
});

it("inherit profile effect waits for original profile consent and revocation fences prepared dispatch", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-consent-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  const database = new DatabaseSync(join(root, "journal.sqlite"), { readOnly: true });
  let pending:
    | { target: PluginConsentTarget; resolve(this: void, value: boolean): void }
    | undefined;
  let requested = gate();
  let selectedProfile = "original";
  const grants = createGrantService({
    store: journal.grants,
    workspaceId: root,
    notify() {},
    async fence(profileId) {
      if (pending?.target.execution.profileId === profileId) pending.resolve(false);
    },
  });
  const port = new DesktopPort();
  // The clock is fixed, so the ledger's deadline timer must be too: consent writes may be slow.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const ledger = new PluginEffectLedger(
    {
      current(occurrence) {
        const snapshot = applyGrantCommand(database, {
          kind: "read",
          profileId: occurrence.instance.profileId,
        }) as AuthoritySnapshot;
        return { epoch: snapshot.epoch, allowed: true };
      },
      prepare: pluginConsentPreparation(grants.enforcement, async (target) => {
        return await new Promise<boolean>((resolve) => {
          pending = { target, resolve };
          requested.resolve();
        });
      }),
    },
    { "desktop.submit": port, "state.read": port },
    () => 0,
  );
  const action = (profileId = selectedProfile, effect: PluginHostEffectSpec = desktop) => {
    const occurrenceId = ledger.issue({
      ...input,
      instance: { ...input.instance, profileId },
      permissionMode: "inherit-profile",
      requestedCapabilities: [],
    });
    return ledger.admit({
      instanceId: input.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
  };
  const decide = async (decision: GrantDecision) => {
    if (!pending) throw new Error("no consent request");
    const { target, resolve } = pending;
    const offers = await grants.offers(target);
    const offer = offers.offers.find((candidate) =>
      decision === "always-workspace"
        ? candidate.scope.kind === "workspace"
        : candidate.id === offers.defaultOfferId,
    );
    if (!offer) throw new Error("no selector offer");
    await grants.decide(
      target.approvalId,
      target.target,
      {
        decision,
        offerId: offer.id,
        expectedEpoch: offers.epoch,
        revision: offers.revision,
        highRiskConfirmed: true,
      },
      () => true,
    );
    pending = undefined;
    resolve(decision !== "deny");
    requested = gate();
  };
  try {
    const denied = ledger.execute(action());
    await requested.promise;
    selectedProfile = "other";
    expect(pending?.target.execution.profileId).toBe("original");
    expect(port.submitted).toEqual([]);
    await decide("deny");
    expect(await denied).toMatchObject({ status: "refused", effects: "none" });
    expect(port.submitted).toEqual([]);

    const allowed = ledger.execute(action("original"));
    await requested.promise;
    await decide("always-workspace");
    expect(await allowed).toMatchObject({ status: "completed", effects: "known" });
    expect(port.submitted).toEqual([desktop]);
    const revoke = async () => {
      const snapshot = await grants.read("original");
      const grant = snapshot.grants.find((candidate) => candidate.status === "active");
      if (!grant) throw new Error("no active grant");
      await grants.revoke({
        profileId: "original",
        incarnation: snapshot.incarnation,
        expectedEpoch: snapshot.epoch,
        grantId: grant.id,
        expectedRevision: grant.revision,
        revokedAt: new Date().toISOString(),
      });
    };
    const waiting = ledger.execute(action("original", { kind: "state.read", key: "another-key" }));
    await requested.promise;
    await revoke();
    expect(await waiting).toMatchObject({ status: "refused", effects: "none" });
    pending = undefined;
    requested = gate();
    expect(port.submitted).toEqual([desktop]);

    const sibling = ledger.execute(action("sibling"));
    await requested.promise;
    expect(pending).toMatchObject({ target: { execution: { profileId: "sibling" } } });
    await decide("allow-once");
    expect(await sibling).toMatchObject({ status: "completed", effects: "known" });

    const regrant = ledger.execute(action("original"));
    await requested.promise;
    await decide("always-workspace");
    expect(await regrant).toMatchObject({ status: "completed" });
    const prepared = gate();
    const acquired = gate();
    port.before = prepared.promise;
    const originalPrepare = port.prepare.bind(port);
    port.prepare = async (effect) => {
      acquired.resolve();
      return await originalPrepare(effect);
    };
    const fenced = ledger.execute(action("original"));
    await acquired.promise;
    await revoke();
    prepared.resolve();
    expect(await fenced).toMatchObject({ status: "refused", effects: "none" });
    expect(port.submitted).toEqual([desktop, desktop, desktop]);
  } finally {
    vi.useRealTimers();
    database.close();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ["state.read", "Read plugin state in namespace private"],
  ["state.write", "Write plugin state in namespace private"],
  ["presentation.publish", "Publish presentation exact-target"],
  ["desktop.submit", "desktop notification to target exact-target"],
  ["network.request", "https://notify.example.test/events"],
])(
  "plugin consent discloses %s risk and preserves all-workspace confirmation",
  async (capability, disclosure) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-disclosure-"));
    const journal = await openJournal(join(root, "journal.sqlite"));
    try {
      const grants = createGrantService({ store: journal.grants, workspaceId: root, notify() {} });
      const target = {
        approvalId: "disclosure",
        execution: {
          profileId: "original",
          runId: null,
          generation: "generation",
          configRevision: "config",
        },
        target: { occurrenceId: "non-run-occurrence", actionId: "exact-action" },
        networkDestination: "https://notify.example.test/events",
        selectors: [
          {
            family: "plugin" as const,
            origin: "local",
            packageId: "fixture",
            digest: "digest",
            capability,
            namespace: "private",
            targetId: "exact-target",
            destinationId: "destination",
            revision: "exact-revision",
          },
        ],
      };
      const offers = await grants.offers(target);
      expect(offers.offers.map((offer) => offer.risk)).toEqual([
        expect.stringContaining(disclosure),
        expect.stringContaining(disclosure),
      ]);
      const workspace = offers.offers.find((offer) => offer.scope.kind === "workspace");
      const all = offers.offers.find((offer) => offer.scope.kind === "all-workspaces");
      expect(workspace?.highRisk).toBe(false);
      expect(all?.highRisk).toBe(true);
      if (!all) throw new Error("all-workspace offer missing");
      await expect(
        grants.decide(
          target.approvalId,
          target.target,
          {
            decision: "always-all",
            offerId: all.id,
            expectedEpoch: offers.epoch,
            revision: offers.revision,
            highRiskConfirmed: false,
          },
          () => true,
        ),
      ).rejects.toThrow("consent scope or risk changed");
      expect((await journal.grants.read("original")).grants).toEqual([]);
    } finally {
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("a package reads the installed tool names of its profile only when it asks", () => {
  const asked: string[] = [];
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {},
    () => 0,
  );
  ledger.installedTools = ({ profileId }) => {
    asked.push(profileId);
    return ["eval.run", "notebook.read"];
  };
  const occurrenceId = ledger.issue(input);
  const plain = ledger.readConfiguration({ instanceId: "instance", occurrenceId });
  expect(Object.keys(plain).toSorted()).toEqual([
    "configRevision",
    "configuration",
    "instanceId",
    "occurrenceId",
  ]);
  expect(asked).toEqual([]);
  expect(
    ledger.readConfiguration({ instanceId: "instance", occurrenceId, includeInstalledTools: true }),
  ).toMatchObject({ installedTools: ["eval.run", "notebook.read"] });
  expect(asked).toEqual(["original"]);
  ledger.installedTools = undefined;
  expect(
    ledger.readConfiguration({ instanceId: "instance", occurrenceId, includeInstalledTools: true }),
  ).toMatchObject({ installedTools: [] });
});

const consentLedger = (answer: (signal: AbortSignal) => Promise<void>) =>
  new PluginEffectLedger(
    {
      current: () => ({ epoch: 0, allowed: true }),
      async prepare(_effect, context, epoch) {
        await answer(context.signal);
        return { epoch, current: () => true };
      },
    },
    {
      "desktop.submit": {
        capMs: 5000,
        async prepare(_effect, context) {
          return {
            async dispatch() {
              // The effect's own budget starts after approval.
              await new Promise((resolve) => setTimeout(resolve, 20));
              return { left: context.deadline - Date.now() };
            },
            release() {},
          };
        },
      },
    },
    () => Date.now(),
  );
const consentRun = (ledger: PluginEffectLedger, occurrenceMs: number, budgetMs: number) =>
  ledger.execute(
    ledger.admit({
      instanceId: input.instance.instanceId,
      occurrenceId: ledger.issue({ ...input, deadline: Date.now() + occurrenceMs }),
      remainingMs: budgetMs,
      effect: desktop,
    }),
  );

afterEach(() => vi.useRealTimers());

it("consent wait does not spend the effect's budget; an approved effect then gets all of it", async () => {
  vi.useFakeTimers();
  const slow = consentLedger(() => new Promise((resolve) => setTimeout(resolve, 150)));
  const waited = consentRun(slow, 5000, 100);
  await vi.advanceTimersByTimeAsync(170);
  expect(await waited).toMatchObject({ status: "completed", value: { left: 80 } });
  const prompt = consentLedger(() => Promise.resolve());
  const immediate = consentRun(prompt, 5000, 100);
  await vi.advanceTimersByTimeAsync(20);
  expect(await immediate).toMatchObject({ status: "completed", value: { left: 80 } });
});

it("an approval nobody answers ends at the occurrence deadline with the reason, and is aborted", async () => {
  vi.useFakeTimers();
  let aborted = false;
  const ledger = consentLedger(
    (signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(new EffectRefusal("not-authorized"));
        }),
      ),
  );
  const unanswered = consentRun(ledger, 80, 30_000);
  await vi.advanceTimersByTimeAsync(80);
  expect(await unanswered).toMatchObject({
    status: "cancelled",
    effects: "none",
    reason: "timed out waiting for approval",
  });
  expect(aborted).toBe(true);
});

it("a denied approval reports the refusal", async () => {
  vi.useFakeTimers();
  const ledger = consentLedger(() => Promise.reject(new EffectRefusal("not-authorized")));
  expect(await consentRun(ledger, 5000, 100)).toMatchObject({
    status: "refused",
    reason: "not-authorized",
  });
});

it("a submitted turn that fails still answers what it used", async () => {
  const turns = new PluginTurnBackend();
  turns.bindSubmission("operation", async (_text, _signal, _role, usage) => {
    usage.tokens += 700;
    usage.costUsd += 0.5;
    throw new EffectFailure({ effects: "known", reason: "model stopped" });
  });
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { "model.submit": turns },
    () => 0,
  );
  const occurrenceId = ledger.issue({
    ...input,
    requestedCapabilities: ["model.submit"],
    permissionCeiling: ["model.submit"],
  });
  const answer = await ledger.execute(
    ledger.admit({
      instanceId: "instance",
      occurrenceId,
      remainingMs: 1000,
      effect: { kind: "model.submit", text: "Review", admission: "read-only" },
    }),
  );
  expect(answer).toMatchObject({
    status: "failed",
    effects: "known",
    value: { usage: { tokens: 700, costUsd: 0.5, unpriced: false } },
  });
});

it("a turn whose permission is withdrawn while it runs still answers what it used", async () => {
  let allowed = true;
  const turns = new PluginTurnBackend();
  turns.bindSubmission("operation", async (_text, _signal, _role, usage) => {
    usage.tokens += 700;
    allowed = false;
    return { text: "withheld answer" } as never;
  });
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed }) },
    { "model.submit": turns },
    () => 0,
  );
  const occurrenceId = ledger.issue({
    ...input,
    requestedCapabilities: ["model.submit"],
    permissionCeiling: ["model.submit"],
  });
  const answer = await ledger.execute(
    ledger.admit({
      instanceId: "instance",
      occurrenceId,
      remainingMs: 1000,
      effect: { kind: "model.submit", text: "Review", admission: "read-only" },
    }),
  );
  expect(answer).toMatchObject({
    status: "completed",
    reason: "not-authorized",
    value: { usage: { tokens: 700 } },
  });
  expect(JSON.stringify(answer)).not.toContain("withheld");
});
