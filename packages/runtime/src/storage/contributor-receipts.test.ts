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
import { openJournal, type OpenJournal } from "./journal.ts";
import { openContributorReceiptStore, readSubmissionContributors } from "./contributor-receipts.ts";
import {
  parseContributors,
  parseContributorReadback,
  requestContributor,
  withToolContributors,
  type ContributorObservation,
} from "../usage/contributors.ts";

const classify = (id: string) => (id.startsWith("native-request-") ? true : undefined);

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
    expect(() => store.record(first)).toThrow(/ELOOP|regular file/u);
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
