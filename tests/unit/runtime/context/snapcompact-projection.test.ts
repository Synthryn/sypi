import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  bindCompactionHost,
  preflightCompaction,
  type CompactionOffer,
  type ContextBlockedError,
  type ContextReadback,
} from "../../../../packages/runtime/src/context/compaction.ts";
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
  run: (
    context: Record<string, unknown>,
    ctx: {
      readonly journal: Awaited<ReturnType<typeof openJournal>>;
      readonly admitted: Parameters<typeof captureProviderRequestContext>[0]["admitted"];
      readonly cut: Parameters<typeof preflightCompaction>[0]["cut"];
      readonly publishes: ContextReadback[];
      readonly offers: CompactionOffer[];
    },
  ) => void | Promise<void>,
  options: { readonly contextWindow?: number | null } = {},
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
    const publishes: ContextReadback[] = [];
    const offers: CompactionOffer[] = [];
    bindCompactionHost(journal, {
      limits: () => ({
        contextWindow: options.contextWindow ?? null,
        maxInputTokens: null,
        maxOutputTokens: null,
        source: "unknown",
      }),
      readsImages: () => readsImages,
      publish: (state) => void publishes.push(state),
      decide: async (offer) => {
        offers.push(offer);
        return "once";
      },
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
    await run(context.fields, { journal, admitted, cut: context.cut, publishes, offers });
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

/** A PNG-looking frame of `side` pixels padded to `bytes` of base64: cheap for a model to read, large on the wire. */
const bulkyFrame = (side: number, bytes: number): string => {
  const header = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(header);
  header.writeUInt32BE(side, 16);
  return Buffer.concat([header, Buffer.alloc(Math.floor((bytes * 3) / 4))]).toString("base64");
};

const preflightWith = (
  ctx: Parameters<Parameters<typeof withCheckpoint>[2]>[1],
  text: string,
  summarize: (body: Record<string, unknown>) => void = () => undefined,
) =>
  preflightCompaction({
    journal: ctx.journal,
    admitted: ctx.admitted,
    cut: ctx.cut,
    provider: "responses",
    model: "m",
    body: { input: [{ role: "user", content: text }] },
    outputReserve: 0,
    summarize: async (body) => {
      summarize(body);
      return { text: "SUMMARY", completed: true };
    },
    project: async () => ({ input: [{ role: "user", content: "short" }] }),
    rebuild: async () => ({ input: [{ role: "user", content: "short" }] }),
  });

it("preflight credits frames only for a model that reads them; a text-only model is over capacity", async () => {
  const text = framesText([bulkyFrame(512, 400_000)], "1", SOURCE);
  const triggers: Record<string, string | undefined> = {};
  for (const reads of [true, false])
    await withCheckpoint(
      text,
      reads,
      async (_fields, ctx) => {
        await preflightWith(ctx, text).catch(() => undefined);
        triggers[String(reads)] = ctx.publishes[0]?.capacity.trigger;
      },
      { contextWindow: 100_000 },
    );
  expect(triggers["true"]).toBe("none");
  expect(["known-overflow", "estimated-overflow"]).toContain(triggers["false"]);
});

it("a summary over a snapcompact embeds a bounded newest tail of a huge stored source, a small one whole", async () => {
  const prompts: string[] = [];
  const run = async (source: string) => {
    const text = framesText([frame], "1", source);
    await withCheckpoint(
      text,
      true,
      async (_fields, ctx) => {
        await preflightWith(ctx, "x".repeat(150_000), (body) =>
          prompts.push(JSON.stringify(body)),
        ).catch(() => undefined);
      },
      { contextWindow: 20_000 },
    );
  };
  await run(SOURCE);
  const huge = `OLDEST-MARK ${"a".repeat(200_000)} NEWEST-MARK`;
  await run(huge);
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain(SOURCE);
  expect(prompts[1]).toContain("NEWEST-MARK");
  expect(prompts[1]).toContain("older history cut");
  expect(prompts[1]).not.toContain("OLDEST-MARK");
  expect(prompts[1]?.length).toBeLessThan(40_000);
});

/** A preflight that compacts but reduces nothing, so it ends in `insufficient-reduction`; returns the thrown error. */
const insufficient = async (
  ctx: Parameters<Parameters<typeof withCheckpoint>[2]>[1],
  overflow: boolean,
) => {
  const body = { input: [{ role: "user", content: "x".repeat(150_000) }] };
  return preflightCompaction({
    journal: ctx.journal,
    admitted: ctx.admitted,
    cut: ctx.cut,
    provider: "responses",
    model: "m",
    body,
    ...(overflow ? { overflow: true } : {}),
    outputReserve: 0,
    summarize: async () => ({ text: "SUMMARY", completed: true }),
    project: async () => body,
    rebuild: async () => body,
  }).then(
    () => undefined,
    (error: unknown) => error as ContextBlockedError,
  );
};

const answered = (choice: "once" | "decline" | "settings") =>
  withCheckpoint(
    framesText([frame], "1", SOURCE),
    true,
    async (_fields, ctx) => {
      bindCompactionHost(ctx.journal, {
        limits: () => ({
          contextWindow: 20_000,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "unknown",
        }),
        readsImages: () => true,
        publish: () => undefined,
        decide: async () => choice,
      });
      answer = await insufficient(ctx, false);
    },
    { contextWindow: 20_000 },
  );
let answer: ContextBlockedError | undefined;

it("an insufficient reduction after the person answered once carries the plan", async () => {
  await answered("once");
  expect(answer).toMatchObject({ message: "insufficient-reduction" });
  expect(answer?.consentedPlan?.method).toBeDefined();
});

it.each(["decline", "settings"] as const)(
  "after the person answered %s no plan is carried",
  async (choice) => {
    await answered(choice);
    expect(answer).toBeDefined();
    expect(answer?.message).not.toBe("insufficient-reduction");
    expect(answer?.consentedPlan).toBeUndefined();
  },
);

it("an insufficient reduction that needed no consent carries no plan", async () => {
  await withCheckpoint(
    framesText([frame], "1", SOURCE),
    true,
    async (_fields, ctx) => {
      let asked = 0;
      // Automatic compaction asks only for an estimated overflow; the provider's refusal is a known one.
      (ctx.admitted.admission.profile.profile.sections["context"] as { values: object }).values = {
        compaction: "auto",
      };
      bindCompactionHost(ctx.journal, {
        limits: () => ({
          contextWindow: 20_000,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "unknown",
        }),
        readsImages: () => true,
        publish: () => undefined,
        decide: async () => (asked++, "once"),
      });
      const error = await insufficient(ctx, true);
      expect(error).toMatchObject({ message: "insufficient-reduction" });
      expect(asked).toBe(0);
      expect(error?.consentedPlan).toBeUndefined();
    },
    { contextWindow: 20_000 },
  );
});
