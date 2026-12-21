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
import {
  appendAdmittedUserMessage,
  appendAssistantMessage,
  completeConversationSubmission,
} from "../../../../packages/runtime/src/context/request-conversation.ts";

type AdmittedSubmission = Parameters<typeof captureProviderRequestContext>[0]["admitted"];

const identity: EventHistoryIdentity = {
  runtimeId: "prompt-prefix-runtime",
  historyId: "prompt-prefix-history",
  sessionId: "prompt-prefix-session",
};
const profileId = "prompt-prefix-profile";
const accountBindingId = "prompt-prefix-account";
const apiKey = "selected-credential";
function admittedFixture(
  scope: JournalScope,
  message: string,
  changing: { environment?: string; workspaceTree?: string; mcpInstructions?: string } = {},
): AdmittedSubmission {
  return {
    ...changing,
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
      runId: "prompt-prefix-run",
      generation: "prompt-prefix-generation",
      configRevision: "prompt-prefix-revision",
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
  changing: Parameters<typeof admittedFixture>[2] = {},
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
    admitted: admittedFixture(scope, message, changing),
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

const turnOne = {
  environment: "cwd /work, branch main, 2026-12-20",
  workspaceTree: "src/\n  a.ts",
  mcpInstructions: "Server A notes",
};
const turnTwo = {
  environment: "cwd /work, branch topic, 2026-12-21",
  workspaceTree: "src/\n  a.ts\n  b.ts",
  mcpInstructions: "Server A notes, now with B",
};

const instructionsOf = (fields: Record<string, ControlValue | undefined>): string =>
  JSON.stringify(fields["instructions"]);
const lastUserText = (fields: Record<string, ControlValue | undefined>): string => {
  const input = fields["input"] as { role?: string; content?: string }[];
  return JSON.stringify(input.at(-1)?.content);
};

it("keeps the system prompt byte-identical between turns while the changing facts ride at the end", async () => {
  await withJournal(async (journal) => {
    const first = await admit(journal, "turn-1", "First question.", identity, turnOne);
    await appendAdmittedUserMessage(journal, first.admitted);
    const one = await captureProviderRequestContext({
      journal,
      admitted: first.admitted,
      requestId: "turn-1-request",
      provider: "responses",
      accountBindingId,
      apiKey,
      tools: new Set(["read", "command"]),
    });
    await appendAssistantMessage({
      journal,
      admitted: first.admitted,
      requestId: "turn-1-assistant",
      provider: "responses",
      accountBindingId,
      apiKey,
      text: "Answer.",
      opaque: [
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Answer." }] },
      ],
    });
    await completeConversationSubmission(journal, first.admitted);

    const second = await admit(journal, "turn-2", "Second question.", identity, turnTwo);
    await appendAdmittedUserMessage(journal, second.admitted);
    const two = await captureProviderRequestContext({
      journal,
      admitted: second.admitted,
      requestId: "turn-2-request",
      provider: "responses",
      accountBindingId,
      apiKey,
      tools: new Set(["read", "command"]),
    });

    expect(instructionsOf(two.fields)).toBe(instructionsOf(one.fields));
    for (const fact of ["2026-12-20", "branch main", "a.ts", "Server A notes"])
      expect(instructionsOf(one.fields)).not.toContain(fact);
    expect(lastUserText(one.fields)).toContain("branch main");
    expect(lastUserText(two.fields)).toContain("branch topic");
    expect(lastUserText(two.fields)).toContain("b.ts");
    expect(lastUserText(two.fields)).toContain("now with B");
    expect(two.trailingContext).toContain("branch topic");
  });
});

it("replays a reply from another account without its reasoning items or signatures", async () => {
  await withJournal(async (journal) => {
    const prior = await admit(journal, "foreign-1", "Say hello.");
    await appendAdmittedUserMessage(journal, prior.admitted);
    await appendAssistantMessage({
      journal,
      admitted: prior.admitted,
      requestId: "foreign-1-assistant",
      provider: "responses",
      accountBindingId: "some-other-account",
      apiKey,
      text: "Hello.",
      opaque: [
        { type: "reasoning", id: "rs_1", encrypted_content: "opaque-signature" },
        {
          id: "msg_1",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "Hello.", annotations: [] }],
        },
      ],
    });
    await completeConversationSubmission(journal, prior.admitted);
    const next = await admit(journal, "foreign-2", "Continue.");
    await appendAdmittedUserMessage(journal, next.admitted);

    const context = await captureProviderRequestContext({
      journal,
      admitted: next.admitted,
      requestId: "foreign-2-request",
      provider: "responses",
      accountBindingId,
      apiKey,
    });
    const sent = JSON.stringify(context.fields["input"]);
    expect(sent).not.toContain("opaque-signature");
    expect(sent).not.toContain("rs_1");
    expect(sent).toContain("Hello.");
  });
});
