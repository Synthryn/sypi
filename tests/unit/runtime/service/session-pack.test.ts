import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import { buildPack, readPack } from "../../../../packages/runtime/src/sessions/pack.ts";
import type { PackedSubmission } from "../../../../packages/runtime/src/storage/session-pack.ts";
import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";

const KEY = "AKIAIOSFODNN7EXAMPLE";
const ENV_VALUE = "hunter2-hunter2";

const attach = (path: string, text: string) =>
  `look\n\n<attached-context>\n<attachment path="${path}">\n${text}\n</attachment>\n</attached-context>`;

const turn = (user: string, answer: string): PackedSubmission => ({
  records: [
    {
      recordId: "user",
      kind: "user-message",
      effectId: null,
      contentJson: JSON.stringify({ text: user }),
      providerId: null,
      opaqueJson: null,
    },
    {
      recordId: "answer",
      kind: "assistant-message",
      effectId: null,
      contentJson: JSON.stringify({ text: answer }),
      providerId: "p",
      opaqueJson: '{"signature":"private"}',
    },
  ],
});

it("packs a session without credentials, keeps an allowed file, and reads it back unchanged", () => {
  const workspace = mkdtempSync(join(tmpdir(), "sypi-pack-"));
  writeFileSync(join(workspace, "notes.txt"), "plain notes");
  writeFileSync(join(workspace, ".env"), `TOKEN=${ENV_VALUE}`);
  const built = buildPack({
    sourceSessionId: "source",
    title: "Title",
    profileName: "Work",
    submissions: [
      turn(attach("notes.txt", "plain notes"), "ok"),
      turn(attach(".env", `TOKEN=${ENV_VALUE}`), `your key is ${KEY}`),
    ],
    redactor: new Redactor(),
    workspace,
    privateRoots: [],
    secretFiles: [".env*"],
    includeFiles: true,
    maxBytes: 1_000_000,
    now: new Date(0),
  });
  const text = built.bytes.toString("latin1");
  expect(text).not.toContain(KEY);
  expect(text).not.toContain(ENV_VALUE);
  expect(text).not.toContain("private");
  const back = readPack(built.bytes, 1_000_000);
  expect(back.manifest.messages).toBe(4);
  expect([...back.files.keys()]).toEqual(["notes.txt"]);
  expect(back.files.get("notes.txt")?.toString()).toBe("plain notes");
  expect(back.submissions[0]?.records[0]?.contentJson).toContain("plain notes");
});

it("imports a session that is already here as a fork, and a foreign one as a plain session", async () => {
  const f = await recordedServiceFixture("pack", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    const scope = {
      identity: f.identity,
      clientId: "private-user",
      submissionId: "s1",
      profileId,
    };
    await f.journal.admit({ scope, payload: null });
    await f.journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "question" },
    });
    await f.journal.conversation.appendRecord({
      ...scope,
      recordId: "answer",
      kind: "assistant-message",
      content: { text: "answer" },
      provider: { providerId: "offline-provider", accountBindingId: "offline-account" },
    });
    await f.journal.conversation.completeSubmission(scope);
    const source = await f.journal.readSessionPack(f.identity);
    expect(source.submissions).toHaveLength(1);
    const base = {
      identity: f.identity,
      clientId: "private-user",
      targetProfileId: profileId,
      submissions: source.submissions,
    };
    const again = await f.journal.importSessionPack({
      ...base,
      targetSessionId: "copy-1",
      sourceSessionId: f.identity.sessionId,
    });
    expect(again.forkOf).toBe(f.identity.sessionId);
    const second = await f.journal.importSessionPack({
      ...base,
      targetSessionId: "copy-2",
      sourceSessionId: f.identity.sessionId,
    });
    expect(second.forkOf).toBe(f.identity.sessionId);
    const foreign = await f.journal.importSessionPack({
      ...base,
      targetSessionId: "copy-3",
      sourceSessionId: "from-another-machine",
    });
    expect(foreign.forkOf).toBeUndefined();
    // A repeat of the foreign pack now finds its earlier import.
    expect(await f.journal.findPackedSession(f.identity, "from-another-machine")).toBe("copy-3");
  } finally {
    await f.close();
  }
});
