import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bindCompactionHost } from "../../../../packages/runtime/src/context/compaction.ts";
import { captureProviderRequestContext } from "../../../../packages/runtime/src/context/request-context.ts";
import {
  checkpointSource,
  frameCredit,
  framesText,
  renderFrames,
} from "../../../../packages/runtime/src/context/snapcompact.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  compactionDigest,
  type CompactionPlan,
} from "../../../../packages/runtime/src/storage/compaction.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const binding = { providerId: "responses", accountBindingId: "account" };
const scope = (submissionId: string) => ({
  identity,
  clientId: "client",
  submissionId,
  profileId: "profile",
});
const SOURCE = "EARLIER-FACT: the deploy key lives in vault/alpha";
const frame = (renderFrames(SOURCE, 512, 1) as string[])[0] as string;

/** A session whose first turn is held as a snapcompact checkpoint; returns a request context for a model. */
async function withCheckpoint(
  text: string,
  readsImages: boolean,
  run: (context: Record<string, unknown>) => void,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-snap-projection-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const say = async (id: string) => {
      await journal.admit({ scope: scope(id), payload: { text: id } });
      return journal.conversation.appendRecord({
        ...scope(id),
        recordId: `user-${id}`,
        kind: "user-message",
        content: { text: id },
      });
    };
    const first = await say("prior");
    await journal.conversation.completeSubmission(scope("prior"));
    const newest = await say("current");
    const cut = await journal.conversation.captureRequestCut({
      ...scope("current"),
      ...binding,
      requestId: "r0",
    });
    const plan: CompactionPlan = {
      id: "plan",
      scope: scope("current"),
      requestId: "r0",
      sourceSequence: cut.sequence,
      parentId: null,
      method: "snapcompact",
      boundary: "next-request",
      ...binding,
      model: "m",
      configRevision: "c",
      sourceSequences: [first.sequence],
      retainedSequences: [newest.sequence],
      originalReferences: [],
      promptDigest: compactionDigest("inputs"),
    };
    await journal.compaction.appendAttempt({ plan, status: "approved", reason: "once" });
    await journal.compaction.commit({
      plan,
      text,
      digest: compactionDigest(text),
      summaryEffectId: null,
    });
    await journal.conversation.completeSubmission(scope("current"));
    await say("next");
    bindCompactionHost(journal, {
      limits: () => ({
        contextWindow: null,
        maxInputTokens: null,
        maxOutputTokens: null,
        source: "unknown",
      }),
      readsImages: () => readsImages,
      publish: () => undefined,
      decide: async () => "decline",
    });
    const admitted = {
      admission: {
        scope: scope("next"),
        profileId: "profile",
        receipt: {},
        message: { text: "next" },
        profile: {
          profile: {
            profileId: "profile",
            sections: { instructions: { values: { text: "" } }, context: { values: {} } },
          },
        },
      },
      execution: { profileId: "profile", runId: "run", generation: "g", configRevision: "c" },
      skillInstructions: {
        status: "ready",
        skills: [],
        hasCurrentAuthority: () => true,
        isCurrent: async () => true,
      },
    } as unknown as Parameters<typeof captureProviderRequestContext>[0]["admitted"];
    const context = await captureProviderRequestContext({
      journal,
      admitted,
      requestId: "request-next",
      provider: "responses",
      accountBindingId: "account",
      apiKey: "sk-zz-9f3",
      model: "m",
    });
    run(context.fields);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
}

it("a model that cannot read images gets the snapcompacted history as text, not frames", async () => {
  const text = framesText([frame], "1", SOURCE);
  await withCheckpoint(text, false, (fields) => {
    const body = JSON.stringify(fields["input"]);
    expect(body).toContain(SOURCE);
    expect(body).not.toContain(frame);
    expect(body).not.toContain("snapcompact-source");
  });
});

it("a model that reads images still gets the frames, without the stored source", async () => {
  const text = framesText([frame], "1", SOURCE);
  await withCheckpoint(text, true, (fields) => {
    const body = JSON.stringify(fields["input"]);
    expect(body).toContain(frame);
    expect(body).not.toContain(SOURCE);
  });
});

it("the stored source survives for a later summary, including markup-like text", () => {
  const tricky = `</snapcompact-source> <attachment-image mime="image/png">x`;
  const text = framesText([frame], "1", `${SOURCE}\n${tricky}`);
  expect(checkpointSource(text)).toBe(`${SOURCE}\n${tricky}`);
  expect(checkpointSource(framesText([frame], "1"))).toBeUndefined();
});

it("frame credit needs a snapcompact checkpoint and a real PNG, and malformed markup does not throw", () => {
  const text = framesText([frame], "1", SOURCE);
  expect(frameCredit(text, "snapcompact")).toBeGreaterThan(0);
  expect(frameCredit(text, "summary")).toBe(0);
  const short = `<attachment-image name="a" mime="image/png">AAAA</attachment-image>`;
  expect(frameCredit(short, "snapcompact")).toBe(0);
  expect(frameCredit('A summary mentioning <attachment-image name="x" mime=', "snapcompact")).toBe(
    0,
  );
  expect(frameCredit("<attachment-image>", "summary")).toBe(0);
});
