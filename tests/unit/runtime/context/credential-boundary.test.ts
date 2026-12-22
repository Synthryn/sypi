import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { ControlValue } from "../../../../packages/protocol/src/session-contract.ts";
import {
  openJournal,
  type JournalScope,
  type OpenJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { captureProviderRequestContext } from "../../../../packages/runtime/src/context/request-context.ts";
import { decodeConversationCut } from "../../../../packages/runtime/src/storage/conversation.ts";
import {
  appendAdmittedUserMessage,
  appendAssistantMessage,
  appendToolResults,
  completeConversationSubmission,
  preflightAssistantMessage,
} from "../../../../packages/runtime/src/context/request-conversation.ts";

type AdmittedSubmission = Parameters<typeof captureProviderRequestContext>[0]["admitted"];

const identity: EventHistoryIdentity = {
  runtimeId: "credential-boundary-runtime",
  historyId: "credential-boundary-history",
  sessionId: "credential-boundary-session",
};
const profileId = "credential-boundary-profile";
const accountBindingId = "credential-boundary-account";
const apiKey = 'selected"\\credential';
const refusal =
  "Saved request context contains the selected provider credential and was not sent. Review the saved conversation or start a new session.";

function admittedFixture(scope: JournalScope, message: string): AdmittedSubmission {
  return {
    admission: {
      scope,
      profileId,
      receipt: {},
      message: { text: message },
      profile: {
        profile: {
          profileId,
          sections: { instructions: { values: { text: "" } } },
        },
      },
    },
    execution: {
      profileId,
      runId: "credential-boundary-run",
      generation: "credential-boundary-generation",
      configRevision: "credential-boundary-revision",
    },
    skillInstructions: {
      status: "ready",
      skills: [],
      hasCurrentAuthority: () => true,
      isCurrent: async () => true,
    },
  } as unknown as AdmittedSubmission;
}

async function admit(
  journal: OpenJournal,
  submissionId: string,
  message: string,
  conversationIdentity: EventHistoryIdentity = identity,
) {
  const scope: JournalScope = {
    identity: conversationIdentity,
    clientId: "private-user",
    submissionId,
  };
  await journal.admit({ scope, payload: { profileId, message: { text: message } } });
  return {
    scope,
    conversationScope: { ...scope, profileId },
    admitted: admittedFixture(scope, message),
  };
}

function assistantInput(
  admitted: AdmittedSubmission,
  key: string,
  opaque: ControlValue,
): Parameters<typeof preflightAssistantMessage>[0] {
  return {
    admitted,
    requestId: `${admitted.admission.scope.submissionId}-assistant`,
    provider: "responses",
    accountBindingId,
    apiKey: key,
    text: "A saved assistant answer.",
    opaque,
  };
}

async function withJournal(run: (journal: OpenJournal) => Promise<void>): Promise<void> {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-credential-boundary-"));
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(temporary, "journal.sqlite"));
    await run(journal);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

it("refuses escaped selected credentials while allowing anonymous and benign projections", () => {
  const scope: JournalScope = {
    identity,
    clientId: "private-user",
    submissionId: "preflight",
  };
  const admitted = admittedFixture(scope, "Question.");
  const escapedKey = JSON.stringify(apiKey).slice(1, -1);
  const cases: readonly { readonly label: string; readonly opaque: ControlValue }[] = [
    { label: "literal value", opaque: { text: apiKey } },
    { label: "escaped semantic value", opaque: { provenance: JSON.stringify(apiKey) } },
    { label: "escaped object key", opaque: { provenance: { [escapedKey]: "saved" } } },
    {
      label: "nested tool arguments",
      opaque: { arguments: JSON.stringify({ path: apiKey }) },
    },
  ];

  for (const { label, opaque } of cases) {
    expect(preflightAssistantMessage(assistantInput(admitted, apiKey, opaque)), label).toBe(
      "credential-reflected",
    );
  }
  expect(preflightAssistantMessage(assistantInput(admitted, apiKey, { text: "safe" }))).toBe(
    "ready",
  );
  expect(preflightAssistantMessage(assistantInput(admitted, "", { text: apiKey }))).toBe("ready");
});

it("does not append assistant history when escaped credentials are present", async () => {
  await withJournal(async (journal) => {
    const current = await admit(journal, "append-refusal", "Question.");
    await appendAdmittedUserMessage(journal, current.admitted);

    const escapedKey = JSON.stringify(apiKey).slice(1, -1);
    await expect(
      appendAssistantMessage({
        journal,
        ...assistantInput(current.admitted, apiKey, { provenance: { [escapedKey]: "saved" } }),
      }),
    ).rejects.toThrow(refusal);

    const history = await journal.conversation.captureRequestCut({
      ...current.conversationScope,
      requestId: "append-refusal-readback",
      providerId: "openai-responses",
      accountBindingId,
    });
    expect(history.records.map(({ kind, content }) => ({ kind, content }))).toEqual([
      { kind: "user-message", content: { text: "Question." } },
    ]);
  });
});

it("refuses credential-bearing stored context and preserves benign tool history", async () => {
  await withJournal(async (journal) => {
    const prior = await admit(journal, "stored-secret", "Earlier question.");
    await appendAdmittedUserMessage(journal, prior.admitted);
    const escapedKey = JSON.stringify(apiKey).slice(1, -1);
    await journal.conversation.appendRecord({
      ...prior.conversationScope,
      recordId: "legacy-assistant",
      kind: "assistant-message",
      content: { text: "Saved answer." },
      provider: {
        providerId: "openai-responses",
        accountBindingId,
        opaque: [
          {
            type: "provider_opaque_input",
            payload: JSON.stringify(apiKey),
            provenance: { [escapedKey]: "saved" },
          },
        ],
      },
    });
    await completeConversationSubmission(journal, prior.admitted);
    const continuation = await admit(journal, "stored-secret-continuation", "Continue.");
    await appendAdmittedUserMessage(journal, continuation.admitted);

    await expect(
      captureProviderRequestContext({
        journal,
        admitted: continuation.admitted,
        requestId: "stored-secret-context",
        provider: "responses",
        accountBindingId,
        apiKey,
      }),
    ).rejects.toThrow(refusal);

    const benignIdentity = { ...identity, sessionId: "credential-boundary-benign-session" };
    const benignJournal = await admit(
      journal,
      "benign-history",
      "Original question.",
      benignIdentity,
    );
    await appendAdmittedUserMessage(journal, benignJournal.admitted);
    const toolCall = {
      id: "responses-call-item",
      type: "function_call",
      call_id: "read-call",
      name: "read",
      arguments: JSON.stringify({ path: "allowed/notes.txt" }),
      provenance: { source: "provider-history", trace: "safe" },
    } satisfies ControlValue;
    await appendAssistantMessage({
      journal,
      ...assistantInput(benignJournal.admitted, apiKey, [toolCall]),
    });
    const toolResult = {
      status: "completed",
      operation: "read",
      text: "permitted output",
      revision: `sha256:${"a".repeat(64)}`,
    } as const;
    await journal.recordIntent(benignJournal.scope, "read-call", { kind: "managed-file-read" });
    await journal.recordResult(benignJournal.scope, "read-call", "completed");
    await appendToolResults({
      journal,
      admitted: benignJournal.admitted,
      results: [{ callId: "read-call", result: toolResult }],
      provider: "responses",
      accountBindingId,
    });
    await completeConversationSubmission(journal, benignJournal.admitted);
    const followup = await admit(journal, "benign-followup", "Follow-up question.", benignIdentity);
    await appendAdmittedUserMessage(journal, followup.admitted);

    const context = await captureProviderRequestContext({
      journal,
      admitted: followup.admitted,
      requestId: "benign-history-context",
      provider: "responses",
      accountBindingId,
      apiKey,
    });
    const expected = [
      { role: "user", content: "Original question." },
      {
        arguments: JSON.stringify({ path: "allowed/notes.txt" }),
        call_id: "read-call",
        id: "responses-call-item",
        name: "read",
        provenance: { source: "provider-history", trace: "safe" },
        type: "function_call",
      },
      {
        type: "function_call_output",
        call_id: "read-call",
        output: JSON.stringify({
          operation: "read",
          revision: `sha256:${"a".repeat(64)}`,
          status: "completed",
          text: "permitted output",
        }),
      },
      { role: "user", content: "Follow-up question." },
    ];
    expect(JSON.stringify(context.fields["input"])).toBe(JSON.stringify(expected));
  });
});

it("refuses credentials introduced by JSON normalization before preflight and append", async () => {
  await withJournal(async (journal) => {
    const current = await admit(journal, "normalized-secret", "Question.");
    await appendAdmittedUserMessage(journal, current.admitted);
    const opaque = Object.create({
      toJSON: () => ({ payload: JSON.stringify(apiKey) }),
    }) as ControlValue;
    const input = assistantInput(current.admitted, apiKey, opaque);

    expect(preflightAssistantMessage(input)).toBe("credential-reflected");
    await expect(appendAssistantMessage({ journal, ...input })).rejects.toThrow(refusal);

    const history = await journal.conversation.captureRequestCut({
      ...current.conversationScope,
      requestId: "normalized-secret-readback",
      providerId: "openai-responses",
      accountBindingId,
    });
    expect(history.records.map(({ kind, content }) => ({ kind, content }))).toEqual([
      { kind: "user-message", content: { text: "Question." } },
    ]);
  });
});

it("persists benign JSON normalization without traversing a hidden original cycle", async () => {
  await withJournal(async (journal) => {
    const current = await admit(journal, "normalized-benign", "Question.");
    await appendAdmittedUserMessage(journal, current.admitted);
    const opaque: { self?: unknown; toJSON: () => { payload: string } } = {
      toJSON: () => ({ payload: "safe normalized history" }),
    };
    opaque.self = opaque;
    const input = assistantInput(current.admitted, apiKey, opaque as unknown as ControlValue);

    expect(preflightAssistantMessage(input)).toBe("ready");
    await appendAssistantMessage({ journal, ...input });

    const history = await journal.conversation.captureRequestCut({
      ...current.conversationScope,
      requestId: "normalized-benign-readback",
      providerId: "openai-responses",
      accountBindingId,
    });
    expect(
      history.records.map(({ kind, content, provider }) => ({ kind, content, provider })),
    ).toEqual([
      { kind: "user-message", content: { text: "Question." }, provider: undefined },
      {
        kind: "assistant-message",
        content: { text: "A saved assistant answer." },
        provider: {
          providerId: "openai-responses",
          accountBindingId,
          opaque: { payload: "safe normalized history" },
        },
      },
    ]);
  });
});

it("checks a new normalized snapshot when append follows a benign preflight", async () => {
  await withJournal(async (journal) => {
    const current = await admit(journal, "alternating-normalization", "Question.");
    await appendAdmittedUserMessage(journal, current.admitted);
    let calls = 0;
    const opaque = Object.create({
      toJSON: () => ({
        payload: ++calls % 2 === 1 ? "safe normalized history" : JSON.stringify(apiKey),
      }),
    }) as ControlValue;
    const input = assistantInput(current.admitted, apiKey, opaque);

    expect(preflightAssistantMessage(input)).toBe("ready");
    expect(calls).toBe(1);
    await expect(appendAssistantMessage({ journal, ...input })).rejects.toThrow(refusal);
    expect(calls).toBe(2);

    const history = await journal.conversation.captureRequestCut({
      ...current.conversationScope,
      requestId: "alternating-normalization-readback",
      providerId: "openai-responses",
      accountBindingId,
    });
    expect(history.records.map(({ kind, content }) => ({ kind, content }))).toEqual([
      { kind: "user-message", content: { text: "Question." } },
    ]);
  });
});

it.each([apiKey, ""])(
  "persists only the first normalized snapshot with credential %j",
  async (key) => {
    await withJournal(async (journal) => {
      const current = await admit(journal, "single-normalization", "Question.");
      await appendAdmittedUserMessage(journal, current.admitted);
      const expected = { payload: key === "" ? apiKey : "safe normalized history", order: [2, 1] };
      let calls = 0;
      const opaque = Object.create({
        toJSON: () => (++calls === 1 ? expected : { payload: JSON.stringify(apiKey) }),
      }) as ControlValue;

      await appendAssistantMessage({
        journal,
        ...assistantInput(current.admitted, key, opaque),
      });
      expect(calls).toBe(1);

      const history = await journal.conversation.captureRequestCut({
        ...current.conversationScope,
        requestId: "single-normalization-readback",
        providerId: "openai-responses",
        accountBindingId,
      });
      expect(
        history.records.map(({ kind, content, provider }) => ({ kind, content, provider })),
      ).toEqual([
        { kind: "user-message", content: { text: "Question." }, provider: undefined },
        {
          kind: "assistant-message",
          content: { text: "A saved assistant answer." },
          provider: { providerId: "openai-responses", accountBindingId, opaque: expected },
        },
      ]);
      expect(JSON.stringify(history.records[1]?.provider?.opaque)).toBe(
        JSON.stringify({ order: [2, 1], payload: expected.payload }),
      );
    });
  },
);

it("refuses the first credential-bearing normalization without reevaluating its producer", async () => {
  await withJournal(async (journal) => {
    const current = await admit(journal, "credential-first-normalization", "Question.");
    await appendAdmittedUserMessage(journal, current.admitted);
    let calls = 0;
    const opaque = Object.create({
      toJSON: () => ({
        payload: ++calls === 1 ? JSON.stringify(apiKey) : "safe normalized history",
      }),
    }) as ControlValue;

    await expect(
      appendAssistantMessage({ journal, ...assistantInput(current.admitted, apiKey, opaque) }),
    ).rejects.toThrow(refusal);
    expect(calls).toBe(1);

    const history = await journal.conversation.captureRequestCut({
      ...current.conversationScope,
      requestId: "credential-first-normalization-readback",
      providerId: "openai-responses",
      accountBindingId,
    });
    expect(history.records.map(({ kind, content }) => ({ kind, content }))).toEqual([
      { kind: "user-message", content: { text: "Question." } },
    ]);
  });
});

it("preserves credential-first refusals and ordinary non-finite and capacity errors", async () => {
  await withJournal(async (journal) => {
    const current = await admit(journal, "invalid-normalization", "Question.");
    await appendAdmittedUserMessage(journal, current.admitted);
    const cases = [
      { label: "NaN", value: NaN },
      { label: "positive infinity", value: Infinity },
      { label: "negative infinity", value: -Infinity },
      { label: "over capacity", value: "x".repeat(1_048_576) },
    ];
    for (const { label, value } of cases) {
      const secretInput = assistantInput(current.admitted, apiKey, {
        invalid: value,
        payload: apiKey,
      });
      expect(preflightAssistantMessage(secretInput), label).toBe("credential-reflected");
      await expect(appendAssistantMessage({ journal, ...secretInput }), label).rejects.toThrow(
        refusal,
      );

      for (const key of [apiKey, ""]) {
        const plainInput = assistantInput(current.admitted, key, { invalid: value });
        const nonFinite = typeof value === "number";
        const expectedMessage = nonFinite
          ? "opaque provider history must be JSON-compatible"
          : "opaque provider history must be a bounded JSON value";
        const expectedPreflight = nonFinite
          ? { error: new TypeError(expectedMessage) }
          : { status: "capacity-exceeded" };
        let preflightOutcome;
        try {
          preflightOutcome = { status: preflightAssistantMessage(plainInput) };
        } catch (error) {
          preflightOutcome = { error };
        }
        expect(preflightOutcome, label).toEqual(expectedPreflight);
        await expect(appendAssistantMessage({ journal, ...plainInput }), label).rejects.toThrow(
          expectedMessage,
        );
      }
    }
    const history = await journal.conversation.captureRequestCut({
      ...current.conversationScope,
      requestId: "invalid-normalization-readback",
      providerId: "openai-responses",
      accountBindingId,
    });
    expect(history.records.map(({ kind, content }) => ({ kind, content }))).toEqual([
      { kind: "user-message", content: { text: "Question." } },
    ]);
  });
});

it("explains a stored request cut over its byte limit instead of failing raw", async () => {
  await withJournal(async (journal) => {
    const { admitted, conversationScope } = await admit(journal, "oversized-cut", "Question.");
    const records = Array.from({ length: 5 }, (_, index) => ({
      scope: conversationScope,
      recordId: `record-${index}`,
      kind: "user-message" as const,
      effectId: null,
      sequence: String(index + 1),
      contentJson: JSON.stringify({ text: "a".repeat(900_000) }),
      providerId: null,
      accountBindingId: null,
      opaqueJson: null,
    }));
    const oversized: OpenJournal = {
      ...journal,
      conversation: {
        ...journal.conversation,
        captureRequestCut: async (input) =>
          decodeConversationCut({
            scope: conversationScope,
            requestId: input.requestId,
            providerId: input.providerId,
            accountBindingId: input.accountBindingId,
            sequence: "5",
            records,
            recordSequences: records.map((record) => record.sequence),
          }),
      },
    };
    await expect(
      captureProviderRequestContext({
        journal: oversized,
        admitted,
        requestId: "oversized-cut-request",
        provider: "responses",
        accountBindingId,
        apiKey,
      }),
    ).rejects.toThrow("exceeds the bounded compaction-preparation or request-cut limit");
  });
});
