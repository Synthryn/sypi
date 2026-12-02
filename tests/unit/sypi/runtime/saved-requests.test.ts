import { describe, expect, it } from "vitest";
import { savedRequestsControl } from "../../../../apps/sypi/src/runtime/saved-requests.ts";

const identity = { runtimeId: "rt", historyId: "h", sessionId: "p1" };
const scope = { profileId: "p1", identity };

const usage = (overrides: Record<string, unknown> = {}) => ({
  identity,
  profileId: "p1",
  submissionId: "sub-1",
  status: "available",
  calls: [
    {
      effectId: "e1",
      resultSequence: "2",
      outcome: "completed",
      usageStatus: "available",
      call: {
        request: 1,
        provider: "chat-completions",
        promptTokens: 12,
        completionTokens: null,
        totalTokens: null,
        cachedPromptTokens: null,
        reasoningTokens: null,
        costUsd: 0.5,
        finishedAtMs: 1_700_000_000_000,
      },
    },
    {
      effectId: "e2",
      purpose: "command-review",
      reviewer: { providerReference: "prov", modelReference: "rev-model" },
      resultSequence: null,
      outcome: null,
      usageStatus: "unknown",
      call: { request: 1, provider: "messages", inputTokens: null, outputTokens: 3 },
    },
  ],
  ...overrides,
});

const peer = (extra: Record<string, unknown> = {}) =>
  ({
    pageSavedSessionRequests: () =>
      Promise.resolve({
        identity,
        profileId: "p1",
        requests: [
          { submissionId: "a", admissionSequence: "9", recovery: "completed", viewStatus: null },
          { submissionId: "b", admissionSequence: "10", recovery: "pending", viewStatus: null },
        ],
        cursor: "initial",
        nextCursor: "next",
        metadataTiming: "current-records",
      }),
    getSessionUsage: () => Promise.resolve(usage()),
    ...extra,
  }) as never;

describe("saved request control", () => {
  it("is absent when the peer cannot page saved requests", () => {
    expect(savedRequestsControl({} as never, () => scope)).toBeUndefined();
  });

  it("orders requests newest first by number, not by text", async () => {
    const control = savedRequestsControl(peer(), () => scope);
    const page = await control?.page();
    expect(page?.requests.map((r) => r.submissionId)).toEqual(["b", "a"]);
    expect(page?.cursor).toBe("next");
  });

  it("refuses a page or receipt answered for another session or request", async () => {
    const other = { ...identity, sessionId: "p2" };
    const page = savedRequestsControl(
      peer({
        pageSavedSessionRequests: () =>
          Promise.resolve({ identity: other, profileId: "p2", requests: [], nextCursor: null }),
      }),
      () => scope,
    );
    await expect(page?.page()).rejects.toThrow(/another session/u);
    const receipt = savedRequestsControl(
      peer({ getSessionUsage: () => Promise.resolve(usage({ submissionId: "other" })) }),
      () => scope,
    );
    await expect(receipt?.receipt("sub-1")).rejects.toThrow(/mismatch/u);
    await expect(savedRequestsControl(peer(), () => undefined)?.page()).rejects.toThrow(
      /no session/u,
    );
  });

  it("carries the finish time the runtime recorded and none for an older receipt", async () => {
    const receipt = await savedRequestsControl(peer(), () => scope)?.receipt("sub-1");
    expect(receipt?.calls.map((call) => call.finishedAt)).toEqual([1_700_000_000_000, null]);
  });

  it("reduces a receipt to counts, spend and the reviewer's captured model", async () => {
    const control = savedRequestsControl(peer(), () => scope);
    const receipt = await control?.receipt("sub-1");
    expect(receipt?.calls[0]).toMatchObject({
      provider: "chat-completions",
      costUsd: 0.5,
      reviewer: undefined,
      counts: [
        { field: "totalTokens", value: null },
        { field: "promptTokens", value: 12 },
        { field: "completionTokens", value: null },
        { field: "cachedPromptTokens", value: null },
        { field: "reasoningTokens", value: null },
      ],
    });
    expect(receipt?.calls[1]).toMatchObject({
      status: "unknown",
      costUsd: null,
      reviewer: { model: "rev-model", provider: "prov" },
    });
  });

  it("reads contributors as redacted structure and refuses foreign metadata", async () => {
    const readback = (submissionId: string) => ({
      identity,
      profileId: "p1",
      submissionId,
      status: "available",
      requests: [
        {
          effectId: "r1",
          intentSequence: "1",
          status: "available",
          contributors: [
            {
              ordinal: 0,
              sourceId: "unknown",
              redacted: {
                policy: "structure-only-v1",
                kind: "user-message",
                format: "responses",
                content: "redacted",
              },
              checksum: "sha256:x",
            },
          ],
        },
      ],
    });
    const good = savedRequestsControl(
      peer({ getSessionContributors: () => Promise.resolve(readback("sub-1")) }),
      () => scope,
    );
    expect(await good?.contributors?.("sub-1")).toEqual({
      status: "available",
      requests: [
        {
          effectId: "r1",
          status: "available",
          contributors: [
            {
              kind: "user-message",
              format: "responses",
              sourceId: "unknown",
              checksum: "sha256:x",
            },
          ],
        },
      ],
    });
    const foreign = savedRequestsControl(
      peer({ getSessionContributors: () => Promise.resolve(readback("elsewhere")) }),
      () => scope,
    );
    await expect(foreign?.contributors?.("sub-1")).rejects.toThrow(/mismatch/u);
    expect(
      savedRequestsControl(peer({ getSessionContributors: undefined }), () => scope),
    ).not.toHaveProperty("contributors");
  });

  it("finds the allowance of the profile's bound credential", async () => {
    const usageObservation = { observedAt: "2026-10-29T10:00:00.000Z", windows: [] };
    const control = savedRequestsControl(
      peer({
        loadDraft: () =>
          Promise.resolve({
            sections: {
              authReferences: { values: { credentialReference: "cred", modelReference: "m" } },
            },
          }),
        listProviderBindings: () =>
          Promise.resolve([
            { credentialReference: "cred", modelReference: "other" },
            {
              credentialReference: "cred",
              modelReference: "m",
              subscriptionUsage: usageObservation,
            },
          ]),
      }),
      () => scope,
    );
    expect(await control?.allowance?.()).toEqual({ account: "cred", usage: usageObservation });
  });
});
