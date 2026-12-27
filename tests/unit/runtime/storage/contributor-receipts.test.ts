import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ProfileEntry } from "../../../../packages/runtime/src/profiles/resolve.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  captureProviderRequestContext,
  registerPrivateConversationOrigin,
} from "../../../../packages/runtime/src/context/request-context.ts";
import { appendAdmittedUserMessage } from "../../../../packages/runtime/src/context/request-conversation.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  openContributorReceiptStore,
  readSubmissionContributors,
} from "../../../../packages/runtime/src/storage/contributor-receipts.ts";
import {
  registerBuiltinToolDefinitions,
  parseContributors,
  parseContributorReadback,
  requestContributor,
  withToolContributors,
  selectedSkillSnapshotSourceId,
  type ContributorObservation,
} from "../../../../packages/runtime/src/usage/contributors.ts";

const classify = (id: string) => (id.startsWith("native-request-") ? true : undefined);

function expectUnknownToolContributors(
  contributors: ReturnType<typeof withToolContributors>,
  format: "responses" | "messages" = "responses",
): void {
  expect(contributors).toMatchObject([
    { ordinal: 0, sourceId: "unknown", redacted: { kind: "tool-definition", format } },
    { ordinal: 1, sourceId: "unknown", redacted: { kind: "tool-description", format } },
  ]);
}

it("request contributor receipts preserve first observations across journal restart and storage gaps", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-contributor-store-"));
  const stateDirectory = join(temporary, "state"),
    workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile" },
    clientId: "private-user",
    submissionId: "submission",
  };
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    await journal.admit({ scope, payload: { text: "synthetic-private-prompt" } });
    let store = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    const firstIntent = await journal.recordIntent(scope, "native-request-1", {
      request: "synthetic-private-prompt",
    });
    const first: ContributorObservation = {
      scope,
      effectId: "native-request-1",
      intentSequence: firstIntent.sequence,
      contributors: [requestContributor("user-message", "responses", 0)],
    };
    store.record(first);
    store.record(first);
    await journal.recordResult(scope, first.effectId, "completed");
    await journal.recordIntent(scope, "native-request-2", { request: "gap" });
    await journal.recordIntent(scope, "not-provider", { tool: "not a model request" });
    const directory = join(stateDirectory, "contributor-receipts");
    const file = readdirSync(directory).find((name) => name.endsWith(".json"));
    if (!file) throw new Error("missing contributor receipt");
    const path = join(directory, file),
      original = readFileSync(path, "utf8");
    expect(original).not.toContain("synthetic-private-prompt");
    expect(() =>
      store.record({
        ...first,
        contributors: [requestContributor("assistant-message", "responses", 0)],
      }),
    ).toThrow("request contributor receipt conflict");
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(store.read(first).status).toBe("unavailable");
    await journal.close();
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    store = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    const submission = await journal.readSubmission(scope);
    const restored = readSubmissionContributors({
      scope,
      profileId: "profile",
      submission,
      store,
      classify,
    });
    expect(parseContributorReadback(restored)).toEqual(restored);
    expect(restored.status).toBe("unknown");
    expect(restored.requests).toHaveLength(2);
    expect(restored.requests[0]).toMatchObject({
      status: "available",
      intentSequence: firstIntent.sequence,
      contributors: first.contributors,
    });
    expect(restored.requests[1]).toMatchObject({ status: "unknown", contributors: [] });
    const duplicate = await journal.recordIntent(scope, first.effectId, {
      request: "synthetic-private-prompt",
    });
    expect(duplicate.created).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(store.read({ ...first, intentSequence: "999" }).status).toBe("unavailable");
    expect(
      readSubmissionContributors({
        scope,
        profileId: "profile",
        submission,
        store: undefined,
        classify,
      }).status,
    ).toBe("unavailable");
    expect(
      readSubmissionContributors({
        scope: { ...scope, submissionId: "wrong" },
        profileId: "profile",
        submission,
        store,
        classify,
      }).status,
    ).toBe("unavailable");
    writeFileSync(path, "corrupt");
    expect(store.read(first).status).toBe("unavailable");
    expect(() => store.record(first)).toThrow(/JSON/u);
    expect(readFileSync(path, "utf8")).toBe("corrupt");
    unlinkSync(path);
    expect(store.read(first).status).toBe("unknown");
    symlinkSync(join(temporary, "outside"), path);
    expect(store.read(first).status).toBe("unavailable");
    expect(() => store.record(first)).toThrow(/ELOOP|regular file|cannot contain symlinks/u);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("redacted tool contributors discard free-form bytes before checksums", () => {
  for (const format of [
    "responses",
    "messages",
    "generate-content",
    "bedrock-converse",
    "chat-completions",
  ] as const) {
    const definitions = (secret: string) => {
      const definition = {
        name: secret,
        description: secret,
        parameters: { [secret]: { type: "string", default: secret, maximum: 912345 } },
      };
      return format === "generate-content"
        ? [{ functionDeclarations: [definition] }]
        : format === "bedrock-converse"
          ? [{ toolSpec: definition }]
          : format === "chat-completions"
            ? [{ function: definition }]
            : [definition];
    };
    const first = withToolContributors([], format, definitions("synthetic-secret-one/path"));
    const second = withToolContributors([], format, definitions("synthetic-secret-two/path"));
    expect(first).toEqual(second);
    expect(first.map((entry) => entry.redacted.kind)).toEqual([
      "tool-definition",
      "tool-description",
    ]);
    expect(parseContributors(first)).toEqual(first);
    expect(JSON.stringify(first)).not.toContain("synthetic-secret");
    expect(JSON.stringify(first)).not.toContain("912345");
    expect(withToolContributors([], format, undefined)).toEqual([]);
    expect(parseContributors([{ ...first[0], sourceId: "unsafe-path" }])).toBeUndefined();
    expect(
      parseContributors([{ ...first[0], redacted: { ...first[0]?.redacted, secret: "hidden" } }]),
    ).toBeUndefined();
  }
});

it("conversation contributor identities preserve old receipts and reject unsafe provenance", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-contributor-identities-"));
  const stateDirectory = join(temporary, "state"),
    workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const profileId = "12345678-1234-4123-8123-123456789abc";
  const scope = {
    identity: {
      runtimeId: "private-runtime",
      historyId: "private-history-v1",
      sessionId: profileId,
    },
    clientId: "private-user",
    submissionId: "identity-submission",
  };
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        profileId,
        {
          status: "available",
          definition: {
            id: profileId,
            displayName: "Identity profile",
            revision: "saved:1",
            sections: { instructions: { local: { text: "synthetic-secret-instructions" } } },
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspaceDirectory,
      profiles: catalog,
      journal,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: async () => false,
        isRevokedNow: () => false,
      },
    });
    const admitted = await runtime.submit({
      scope,
      profileId,
      message: { text: "synthetic-secret-message" },
    });
    if (admitted.status !== "admitted") throw new Error("missing identity admission");
    await appendAdmittedUserMessage(journal, admitted);
    const captureJournal = journal;
    const capture = (candidate: typeof admitted, requestId: string) =>
      captureProviderRequestContext({
        journal: captureJournal,
        admitted: candidate,
        requestId,
        provider: "messages",
        accountBindingId: "synthetic-account",
        apiKey: "synthetic-key",
      });
    const generic = await capture(admitted, "generic");
    expect(generic.contributors).toMatchObject([
      { sourceId: "unknown", redacted: { kind: "profile-instructions" } },
      { sourceId: "unknown", redacted: { kind: "user-message" } },
    ]);
    registerPrivateConversationOrigin(admitted, {
      profileId,
      sessionId: profileId,
      runtimeId: scope.identity.runtimeId,
    });
    const trusted = await capture(admitted, "trusted");
    const user = trusted.contributors.find((entry) => entry.redacted.kind === "user-message");
    if (!user) throw new Error("missing trusted user contributor");
    expect(user.sourceId).toBe(`conversation-v1:${profileId}:1`);
    expect(user.checksum).toBe(
      generic.contributors.find((entry) => entry.redacted.kind === "user-message")?.checksum,
    );
    expect((await capture({ ...admitted }, "copied")).contributors).toMatchObject([
      { sourceId: "unknown", redacted: { kind: "profile-instructions" } },
      { sourceId: "unknown", redacted: { kind: "user-message" } },
    ]);
    const mismatched = { ...admitted };
    registerPrivateConversationOrigin(mismatched, {
      profileId,
      sessionId: profileId,
      runtimeId: "different-runtime",
    });
    expect((await capture(mismatched, "mismatched-origin")).contributors).toMatchObject([
      { sourceId: "unknown", redacted: { kind: "profile-instructions" } },
      { sourceId: "unknown", redacted: { kind: "user-message" } },
    ]);
    const intent = await journal.recordIntent(scope, "native-request-old", {
      request: "synthetic-secret-message",
    });
    const newIntent = await journal.recordIntent(scope, "native-request-new", {
      request: "changed-secret-message",
    });
    await journal.recordResult(scope, "native-request-old", "completed");
    await journal.recordResult(scope, "native-request-new", "completed");
    await journal.conversation.completeSubmission({ ...scope, profileId });
    await expect(
      journal.recordIntent(scope, "native-request-after-completion", { request: "new-effect" }),
    ).rejects.toThrow("completed conversation submissions cannot start another effect");
    const changedScope = { ...scope, submissionId: "changed-content" };
    const changed = await runtime.submit({
      scope: changedScope,
      profileId,
      message: { text: "changed-secret-content" },
    });
    if (changed.status !== "admitted") throw new Error("missing changed-content admission");
    await appendAdmittedUserMessage(journal, changed);
    registerPrivateConversationOrigin(changed, {
      profileId,
      sessionId: profileId,
      runtimeId: scope.identity.runtimeId,
    });
    const changedContext = await capture(changed, "changed");
    const changedUsers = changedContext.contributors.filter(
      (entry) => entry.redacted.kind === "user-message",
    );
    expect(changedUsers).toHaveLength(2);
    expect(changedUsers[0]?.sourceId).toBe(user.sourceId);
    expect(changedUsers[1]?.sourceId).not.toBe(user.sourceId);
    expect(changedUsers[1]?.checksum).toBe(user.checksum);
    const otherId = "87654321-4321-4321-8321-cba987654321";
    expect(catalog.createProfile(otherId, "Other generated profile").status).toBe("created");
    const otherScope = {
      ...scope,
      identity: { ...scope.identity, sessionId: otherId },
      submissionId: "excluded-record",
    };
    const other = await runtime.submit({
      scope: otherScope,
      profileId: otherId,
      message: { text: "synthetic-secret-other" },
    });
    if (other.status !== "admitted") throw new Error("missing other admission");
    await appendAdmittedUserMessage(journal, other);
    const excluded = await journal.conversation.appendRecord({
      ...otherScope,
      profileId: otherId,
      recordId: "empty-assistant",
      kind: "assistant-message",
      content: { text: "synthetic-secret-excluded" },
      provider: {
        providerId: "openai-responses",
        accountBindingId: "synthetic-account",
        opaque: [],
      },
    });
    registerPrivateConversationOrigin(other, {
      profileId: otherId,
      sessionId: otherId,
      runtimeId: otherScope.identity.runtimeId,
    });
    const projected = await captureProviderRequestContext({
      journal,
      admitted: other,
      requestId: "excluded-cut",
      provider: "responses",
      accountBindingId: "synthetic-account",
      apiKey: "synthetic-key",
    });
    expect(
      projected.contributors.filter((entry) => entry.redacted.kind === "user-message"),
    ).toHaveLength(1);
    expect(
      projected.contributors.some(
        (entry) => entry.sourceId === `conversation-v1:${otherId}:${excluded.sequence}`,
      ),
    ).toBe(false);
    expect(
      projected.contributors.some((entry) => entry.redacted.kind === "assistant-message"),
    ).toBe(false);
    expect(JSON.stringify(projected.fields)).not.toContain("synthetic-secret-excluded");
    expect(catalog.createProfile("legacy-profile", "Legacy profile").status).toBe("created");
    const legacyScope = {
      ...scope,
      identity: { ...scope.identity, sessionId: "legacy-profile" },
      submissionId: "legacy",
    };
    const legacy = await runtime.submit({
      scope: legacyScope,
      profileId: "legacy-profile",
      message: { text: "synthetic-secret-legacy" },
    });
    if (legacy.status !== "admitted") throw new Error("missing legacy admission");
    await appendAdmittedUserMessage(journal, legacy);
    registerPrivateConversationOrigin(legacy, {
      profileId: "legacy-profile",
      sessionId: "legacy-profile",
      runtimeId: scope.identity.runtimeId,
    });
    expect((await capture(legacy, "legacy-cut")).contributors).toMatchObject([
      { sourceId: "unknown", redacted: { kind: "user-message" } },
    ]);
    let store = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    const old = {
      scope,
      effectId: "native-request-old",
      intentSequence: intent.sequence,
      contributors: generic.contributors,
    };
    store.record(old);
    const directory = join(stateDirectory, "contributor-receipts");
    const oldFile = readdirSync(directory).find((name) => name.endsWith(".json"));
    if (!oldFile) throw new Error("missing old receipt");
    const path = join(directory, oldFile),
      bytes = readFileSync(path, "utf8");
    expect(JSON.parse(bytes).schemaVersion).toBe(1);
    expect(() => store.record({ ...old, contributors: trusted.contributors })).toThrow("conflict");
    expect(readFileSync(path, "utf8")).toBe(bytes);
    const fresh = {
      ...old,
      effectId: "native-request-new",
      intentSequence: newIntent.sequence,
      contributors: trusted.contributors,
    };
    store.record(fresh);
    const newFile = readdirSync(directory).find(
      (name) => name.endsWith(".json") && name !== oldFile,
    );
    if (!newFile) throw new Error("missing new receipt");
    const newPath = join(directory, newFile),
      newBytes = readFileSync(newPath, "utf8");
    expect(JSON.parse(newBytes).schemaVersion).toBe(2);
    expect(newBytes).not.toContain("synthetic-secret");
    for (const unsafe of [
      "unsafe/path",
      `conversation-v1:${profileId}:01`,
      `conversation-v1:${profileId}:0`,
      `conversation-v1:${profileId.toUpperCase()}:1`,
      `conversation-v1:${profileId}:${"1".repeat(129)}`,
    ]) {
      const candidate: unknown = {
        ...fresh,
        effectId: "unsafe",
        contributors: [{ ...user, ordinal: 0, sourceId: unsafe }],
      };
      expect(() => store.record(candidate as ContributorObservation)).toThrow("invalid");
    }
    for (const unsafeScope of [
      {
        ...scope,
        identity: { ...scope.identity, sessionId: "87654321-4321-4321-8321-cba987654321" },
      },
      { ...scope, identity: { ...scope.identity, historyId: "generic-history" } },
      { ...scope, clientId: "generic-client" },
    ])
      expect(() => store.record({ ...fresh, scope: unsafeScope })).toThrow("invalid");
    await journal.close();
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    store = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    expect(store.read(old)).toEqual({ status: "available", contributors: generic.contributors });
    expect(store.read(fresh)).toEqual({ status: "available", contributors: trusted.contributors });
    expect(readFileSync(path, "utf8")).toBe(bytes);
    for (const mutation of [
      { ...JSON.parse(newBytes), schemaVersion: 3 },
      { ...JSON.parse(newBytes), schemaVersion: 1 },
      {
        ...JSON.parse(newBytes),
        contributors: [{ ...user, ordinal: 0, sourceId: `conversation-v1:${profileId}:01` }],
      },
    ]) {
      writeFileSync(newPath, JSON.stringify(mutation));
      expect(store.read(fresh).status).toBe("unavailable");
    }
    expect(
      (await journal.recordIntent(scope, fresh.effectId, { request: "changed-secret-message" }))
        .created,
    ).toBe(false);
    expect(
      (await journal.recordIntent(scope, old.effectId, { request: "synthetic-secret-message" }))
        .created,
    ).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(bytes);
    const replayed = await journal.readSubmission(scope);
    if (!replayed) throw new Error("missing reopened identity submission");
    expect(
      replayed.effects.map((effect) => ({ effectId: effect.effectId, outcome: effect.outcome })),
    ).toEqual([
      { effectId: "native-request-new", outcome: "completed" },
      { effectId: "native-request-old", outcome: "completed" },
    ]);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("built-in contributor identities preserve old observations and reject custom names", () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-builtin-contributors-"));
  const stateDirectory = join(temporary, "state"),
    workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile" },
    clientId: "user",
    submissionId: "submission",
  };
  try {
    let store = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    const old = {
      scope,
      effectId: "old",
      intentSequence: "1",
      contributors: [requestContributor("tool-definition", "responses", 0)],
    };
    store.record(old);
    const directory = join(stateDirectory, "contributor-receipts");
    const oldFile = readdirSync(directory).find((name) => name.endsWith(".json"));
    if (!oldFile) throw new Error("missing old receipt");
    const oldPath = join(directory, oldFile),
      oldBytes = readFileSync(oldPath, "utf8");
    const definition = Object.freeze({ name: "read", description: "synthetic-secret-one" });
    const definitions = registerBuiltinToolDefinitions("responses", [definition]);
    const contributors = withToolContributors([], "responses", definitions);
    expect(contributors.map((entry) => entry.sourceId)).toEqual([
      "builtin-tool-v1:read",
      "builtin-tool-v1:read",
    ]);
    const edited = withToolContributors(
      [],
      "responses",
      registerBuiltinToolDefinitions("responses", [
        Object.freeze({ name: "read", description: "synthetic-secret-two" }),
      ]),
    );
    expect(edited).toEqual(contributors);
    expectUnknownToolContributors(withToolContributors([], "responses", [{ ...definition }]));
    expectUnknownToolContributors(
      withToolContributors([], "responses", [
        Object.freeze({
          ...definition,
          parameters: { "synthetic-secret-key": { default: "synthetic-secret-value" } },
        }),
      ]),
    );
    expectUnknownToolContributors(withToolContributors([], "messages", definitions), "messages");
    const mutable = { name: "read", description: "before" };
    registerBuiltinToolDefinitions("responses", [mutable]);
    let accessorName = "read";
    const accessor = Object.freeze({
      get name() {
        return accessorName;
      },
      description: "secret",
    });
    registerBuiltinToolDefinitions("responses", [accessor]);
    accessorName = "custom-secret";
    expectUnknownToolContributors(withToolContributors([], "responses", [accessor]));
    mutable.name = "custom-secret";
    expectUnknownToolContributors(withToolContributors([], "responses", [mutable]));
    expectUnknownToolContributors(
      withToolContributors(
        [],
        "responses",
        registerBuiltinToolDefinitions("responses", [
          Object.freeze({ name: "custom-secret", description: "secret" }),
        ]),
      ),
    );
    const noDescription = withToolContributors(
      [],
      "responses",
      registerBuiltinToolDefinitions("responses", [Object.freeze({ name: "edit" })]),
    );
    expect(noDescription.map((entry) => entry.redacted.kind)).toEqual(["tool-definition"]);
    const current = { scope, effectId: "current", intentSequence: "2", contributors };
    store.record(current);
    expect(() => store.record({ ...old, contributors })).toThrow("receipt conflict");
    expect(readFileSync(oldPath, "utf8")).toBe(oldBytes);
    store = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    expect(store.read(old)).toEqual({ status: "available", contributors: old.contributors });
    expect(store.read(current)).toEqual({ status: "available", contributors });
    expect(parseContributors(contributors, 1)).toBeUndefined();
    for (const sourceId of [
      "builtin-tool-v1:custom-secret",
      "builtin-tool-v1:Read",
      "builtin-tool-v2:read",
      "builtin-tool-v1:read:path",
      `builtin-tool-v1:${"x".repeat(300)}`,
    ]) {
      const invalid = [{ ...contributors[0], sourceId }];
      expect(parseContributors(invalid)).toBeUndefined();
      expect(() =>
        store.record({ ...current, contributors: invalid as typeof contributors }),
      ).toThrow("invalid request contributor observation");
    }
    expect(
      parseContributors([
        { ...requestContributor("user-message", "responses", 0), sourceId: "builtin-tool-v1:read" },
      ]),
    ).toBeUndefined();
    expect(
      parseContributorReadback({
        identity: scope.identity,
        profileId: "profile",
        submissionId: scope.submissionId,
        status: "available",
        requests: [{ effectId: "current", intentSequence: "2", status: "available", contributors }],
      }),
    ).toBeDefined();
    expect(readdirSync(directory).length).toBeGreaterThan(0);
    for (const file of readdirSync(directory)) {
      const bytes = readFileSync(join(directory, file), "utf8");
      expect(bytes).not.toContain("synthetic-secret");
      expect(bytes).not.toContain("custom-secret");
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("selected private profile instruction captures preserve immutable redacted observations", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-skill-contributors-"));
  const stateDirectory = join(temporary, "state"),
    workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed/reader"), { recursive: true, mode: 0o700 });
  const skillFile = join(workspaceDirectory, "allowed/reader/SKILL.md");
  writeFileSync(
    skillFile,
    "---\nname: reader\ndescription: private guidance\n---\nsynthetic-secret-skill\n",
  );
  const profileId = "12345678-1234-4123-8123-123456789abc";
  const emptyProfileId = "87654321-4321-4321-8321-cba987654321";
  const scope = {
    identity: { runtimeId: "runtime", historyId: "private-history-v1", sessionId: profileId },
    clientId: "private-user",
    submissionId: "skill-submission",
  };
  const profiles = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [
        profileId,
        {
          status: "available",
          definition: {
            id: profileId,
            displayName: "Skill profile",
            revision: "saved:1",
            sections: {
              instructions: { local: { text: "synthetic-secret-profile-instructions" } },
            },
          },
        },
      ],
      [
        emptyProfileId,
        {
          status: "available",
          definition: {
            id: emptyProfileId,
            displayName: "Empty instructions profile",
            revision: "saved:1",
            sections: { instructions: { local: { text: "" } } },
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  let journal: OpenJournal | undefined;
  let isolatedJournal: OpenJournal | undefined;
  let revoked = false;
  try {
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const owner = {
      requestEdit: async () => undefined,
      isRevoked: async () => revoked,
      isRevokedNow: () => revoked,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspaceDirectory,
      profiles,
      journal,
      owner,
      selectedSkillIds: ["reader"],
      policy: { grants: [{ id: "private-grant", directory: "allowed", operations: ["read"] }] },
    });
    const preview = await runtime.capturePreviewSkills(["reader"]);
    expect(preview.status).toBe("ready");
    expect(preview.skills).toHaveLength(1);
    const previewSkill = preview.skills[0];
    if (!previewSkill) throw new Error("missing preview Skill");
    expect(selectedSkillSnapshotSourceId(previewSkill)).toBe("unknown");
    const admitted = await runtime.submit({
      scope,
      profileId,
      message: { text: "synthetic-secret-user" },
    });
    if (admitted.status !== "admitted") throw new Error("missing Skill admission");
    await appendAdmittedUserMessage(journal, admitted);
    const captureJournal = journal;
    const capture = (candidate: typeof admitted, requestId: string, sourceJournal?: OpenJournal) =>
      captureProviderRequestContext({
        journal: sourceJournal ?? captureJournal,
        admitted: candidate,
        requestId,
        provider: "messages",
        accountBindingId: "account",
        apiKey: "synthetic-key",
      });
    const genericContext = await capture(admitted, "unregistered");
    expect(
      genericContext.contributors.find((entry) => entry.redacted.kind === "profile-instructions")
        ?.sourceId,
    ).toBe("unknown");
    registerPrivateConversationOrigin(admitted, {
      profileId,
      sessionId: profileId,
      runtimeId: "runtime",
    });
    const context = await capture(admitted, "permitted");
    const skill = context.contributors.find((entry) => entry.redacted.kind === "selected-skill");
    if (!skill) throw new Error("missing included Skill contributor");
    expect(skill.sourceId).toMatch(
      /^selected-skill-snapshot-v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    const profileInstructions = context.contributors.find(
      (entry) => entry.redacted.kind === "profile-instructions",
    );
    if (!profileInstructions) throw new Error("missing included profile instructions");
    expect(JSON.stringify(context.fields)).toContain("synthetic-secret-profile-instructions");
    expect(JSON.stringify(context.contributors)).not.toContain(
      "synthetic-secret-profile-instructions",
    );
    expect(profileInstructions.sourceId).toMatch(
      /^profile-instructions-snapshot-v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    expect(profileInstructions.sourceId).not.toContain(profileId);
    expect(profileInstructions.checksum).toBe(
      requestContributor("profile-instructions", "messages", profileInstructions.ordinal).checksum,
    );
    registerPrivateConversationOrigin(admitted, {
      profileId,
      sessionId: profileId,
      runtimeId: "different-runtime",
    });
    expect(
      (await capture(admitted, "same-registered-snapshot")).contributors.find(
        (entry) => entry.redacted.kind === "profile-instructions",
      )?.sourceId,
    ).toBe(profileInstructions.sourceId);
    const original = admitted.skillInstructions.skills[0];
    if (!original) throw new Error("missing captured Skill");
    const copied = {
      ...admitted,
      skillInstructions: {
        ...admitted.skillInstructions,
        skills: [Object.freeze({ ...original })],
      },
    };
    const copiedContext = await capture(copied, "copied");
    expect(copiedContext.fields).toEqual(context.fields);
    expect(
      copiedContext.contributors.find((entry) => entry.redacted.kind === "profile-instructions")
        ?.sourceId,
    ).toBe("unknown");
    expect(
      copiedContext.contributors.find((entry) => entry.redacted.kind === "selected-skill")
        ?.sourceId,
    ).toBe("unknown");
    expect((await capture(admitted, "same-capture")).contributors).toEqual(context.contributors);
    const mismatched = { ...admitted, execution: { ...admitted.execution, runId: "wrong-run" } };
    await expect(capture(mismatched, "wrong-binding")).rejects.toThrow(
      "Selected Skill instructions are unavailable",
    );
    revoked = true;
    await expect(capture(admitted, "revoked")).rejects.toThrow(
      "Selected Skill instructions are unavailable",
    );
    revoked = false;
    const deniedRuntime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspaceDirectory,
      profiles,
      journal,
      owner,
      selectedSkillIds: ["reader"],
      policy: { grants: [] },
    });
    const denied = await deniedRuntime.submit({
      scope: { ...scope, submissionId: "denied" },
      profileId,
      message: { text: "denied" },
    });
    if (denied.status !== "admitted") throw new Error("missing denied admission");
    await expect(capture(denied, "denied")).rejects.toThrow(
      "Selected Skill instructions are unavailable",
    );
    isolatedJournal = await openJournal(join(stateDirectory, "distinct-session.sqlite"));
    const distinctJournal = isolatedJournal;
    const distinctRuntime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspaceDirectory,
      profiles,
      journal: distinctJournal,
      owner,
      selectedSkillIds: ["reader"],
      policy: { grants: [{ id: "private-grant", directory: "allowed", operations: ["read"] }] },
    });
    const next = await distinctRuntime.submit({
      scope: { ...scope, submissionId: "distinct" },
      profileId,
      message: { text: "distinct" },
    });
    if (next.status !== "admitted" || !next.skillInstructions.skills[0])
      throw new Error("missing distinct capture");
    await appendAdmittedUserMessage(distinctJournal, next);
    registerPrivateConversationOrigin(next, {
      profileId,
      sessionId: profileId,
      runtimeId: "wrong-runtime",
    });
    expect(
      (await capture(next, "wrong-origin", distinctJournal)).contributors.find(
        (entry) => entry.redacted.kind === "profile-instructions",
      )?.sourceId,
    ).toBe("unknown");
    registerPrivateConversationOrigin(next, {
      profileId,
      sessionId: profileId,
      runtimeId: "runtime",
    });
    const nextContext = await capture(next, "distinct-capture", distinctJournal);
    const nextProfileInstructions = nextContext.contributors.find(
      (entry) => entry.redacted.kind === "profile-instructions",
    );
    if (!nextProfileInstructions) throw new Error("missing distinct profile instructions");
    expect(nextProfileInstructions.sourceId).toMatch(
      /^profile-instructions-snapshot-v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    expect(nextProfileInstructions.sourceId).not.toBe(profileInstructions.sourceId);
    expect(selectedSkillSnapshotSourceId(next.skillInstructions.skills[0])).not.toBe(
      skill.sourceId,
    );
    expect(skill.checksum).toBe(
      requestContributor("selected-skill", "messages", skill.ordinal).checksum,
    );
    const emptyScope = {
      ...scope,
      identity: { ...scope.identity, sessionId: emptyProfileId },
      submissionId: "empty-instructions",
    };
    const empty = await runtime.submit({
      scope: emptyScope,
      profileId: emptyProfileId,
      message: { text: "empty-profile-instructions-control" },
    });
    if (empty.status !== "admitted") throw new Error("missing empty-profile admission");
    await appendAdmittedUserMessage(journal, empty);
    registerPrivateConversationOrigin(empty, {
      profileId: emptyProfileId,
      sessionId: emptyProfileId,
      runtimeId: "runtime",
    });
    expect(
      (await capture(empty, "empty-profile-instructions")).contributors.filter(
        (entry) => entry.redacted.kind === "profile-instructions",
      ),
    ).toHaveLength(0);
    let store = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    const old = {
      scope,
      effectId: "old",
      intentSequence: "1",
      contributors: [requestContributor("selected-skill", "messages", 0)],
    };
    store.record(old);
    const directory = join(stateDirectory, "contributor-receipts");
    const oldFile = readdirSync(directory).find((name) => name.endsWith(".json"));
    if (!oldFile) throw new Error("missing old receipt");
    const oldBytes = readFileSync(join(directory, oldFile), "utf8");
    const contributors = context.contributors;
    const current = { ...old, effectId: "current", intentSequence: "2", contributors };
    store.record(current);
    const currentFile = readdirSync(directory).find(
      (name) => name.endsWith(".json") && name !== oldFile,
    );
    if (!currentFile) throw new Error("missing selected Skill receipt");
    expect(JSON.parse(readFileSync(join(directory, currentFile), "utf8")).schemaVersion).toBe(2);
    expect(() => store.record({ ...old, contributors })).toThrow("receipt conflict");
    expect(readFileSync(join(directory, oldFile), "utf8")).toBe(oldBytes);
    expect(JSON.parse(oldBytes).schemaVersion).toBe(1);
    expect(parseContributors(contributors, 1)).toBeUndefined();
    for (const sourceId of [
      "selected-skill-snapshot-v1:reader",
      "selected-skill-snapshot-v1:12345678-1234-1123-8123-123456789abc",
      `${skill.sourceId}:path`,
      "selected-skill-snapshot-v2:12345678-1234-4123-8123-123456789abc",
    ]) {
      const invalid = [{ ...skill, ordinal: 0, sourceId }];
      expect(parseContributors(invalid)).toBeUndefined();
      expect(() =>
        store.record({ ...current, contributors: invalid as typeof contributors }),
      ).toThrow("invalid request contributor observation");
    }
    for (const sourceId of [
      "profile-instructions-snapshot-v1:reader",
      "profile-instructions-snapshot-v1:12345678-1234-1123-8123-123456789abc",
      `${profileInstructions.sourceId}:extra`,
    ]) {
      const invalid = [{ ...profileInstructions, ordinal: 0, sourceId }];
      expect(parseContributors(invalid)).toBeUndefined();
      expect(() =>
        store.record({ ...current, contributors: invalid as typeof contributors }),
      ).toThrow("invalid request contributor observation");
    }
    for (const kind of ["profile-instructions", "user-message", "tool-definition"] as const)
      expect(
        parseContributors([
          { ...requestContributor(kind, "messages", 0), sourceId: skill.sourceId },
        ]),
      ).toBeUndefined();
    for (const kind of [
      "selected-skill",
      "user-message",
      "assistant-message",
      "tool-result",
      "tool-definition",
      "tool-description",
    ] as const)
      expect(
        parseContributors([
          { ...requestContributor(kind, "messages", 0), sourceId: profileInstructions.sourceId },
        ]),
      ).toBeUndefined();
    expect(
      parseContributorReadback({
        identity: scope.identity,
        profileId,
        submissionId: scope.submissionId,
        status: "available",
        requests: [{ effectId: "current", intentSequence: "2", status: "available", contributors }],
      }),
    ).toBeDefined();
    store = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
    expect(store.read(old)).toEqual({ status: "available", contributors: old.contributors });
    expect(store.read(current)).toEqual({ status: "available", contributors });
    expect(readdirSync(directory).length).toBeGreaterThan(0);
    for (const file of readdirSync(directory)) {
      const bytes = readFileSync(join(directory, file), "utf8");
      for (const secret of [
        "synthetic-secret",
        "synthetic-secret-profile-instructions",
        "reader",
        "Skill profile",
        "private-grant",
        workspaceDirectory,
        "SKILL.md",
        "inode",
        "synthetic-key",
      ])
        expect(bytes).not.toContain(secret);
    }
  } finally {
    try {
      await isolatedJournal?.close();
    } finally {
      try {
        await journal?.close();
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
  }
});
