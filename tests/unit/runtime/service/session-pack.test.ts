import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import {
  buildPack,
  readPack,
  readTar,
  tarEnd,
  tarEntry,
} from "../../../../packages/runtime/src/sessions/pack.ts";
import type {
  PackedRecord,
  PackedSubmission,
} from "../../../../packages/runtime/src/storage/session-pack.ts";
import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";

const KEY = "AKIAIOSFODNN7EXAMPLE";
const ENV_VALUE = "hunter2-hunter2";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-pack-"));
  roots.push(root);
  return root;
}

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
  const root = tempWorkspace();
  writeFileSync(join(root, "notes.txt"), "plain notes");
  writeFileSync(join(root, ".env"), `TOKEN=${ENV_VALUE}`);
  const built = buildPack({
    sourceSessionId: "source",
    title: "Title",
    profileName: "Work",
    submissions: [
      turn(attach("notes.txt", "plain notes"), "ok"),
      turn(attach(".env", `TOKEN=${ENV_VALUE}`), `your key is ${KEY}`),
    ],
    redactor: new Redactor(),
    workspace: root,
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

it("writes a .html export as one page with secrets masked and markup inert", () => {
  const built = buildPack({
    sourceSessionId: "source",
    title: "<img src=x>",
    profileName: "Work",
    submissions: [turn("run <script>alert(1)</script>", `your key is ${KEY}`)],
    redactor: new Redactor(),
    workspace: tempWorkspace(),
    privateRoots: [],
    secretFiles: [],
    includeFiles: true,
    maxBytes: 1_000_000,
    now: new Date(0),
    html: true,
  });
  const page = built.bytes.toString("utf8");
  expect(page).toContain("<h2>You</h2>\n<pre>run &#60;script&#62;alert(1)");
  expect(page).not.toContain("<script>");
  expect(page).not.toContain("<img");
  expect(page).not.toContain(KEY);
  expect(page).not.toContain("private");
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
    const source = await f.journal.readSessionPack(f.identity, profileId);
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
    expect(await f.journal.findPackedSession(f.identity, "from-another-machine")).toBe("copy-3");
  } finally {
    await f.close();
  }
});

const build = (workspace: string, submissions: PackedSubmission[]) =>
  buildPack({
    sourceSessionId: "source",
    title: null,
    profileName: "Work",
    submissions,
    redactor: new Redactor(),
    workspace,
    privateRoots: [],
    secretFiles: [".env*"],
    includeFiles: true,
    maxBytes: 1_000_000,
    now: new Date(0),
  });

it("keeps a tool turn's rounds and card, without provider state or secrets, and imports it", async () => {
  const withTool: PackedSubmission = {
    records: [
      ...turn("run it", "").records.slice(0, 1),
      {
        recordId: "call",
        kind: "assistant-message",
        effectId: null,
        contentJson: JSON.stringify({ text: "calling" }),
        providerId: "p",
        opaqueJson: '{"signature":"private"}',
      },
      {
        recordId: "result",
        kind: "tool-result",
        effectId: "effect-1",
        contentJson: JSON.stringify({ operation: "read", content: "tool output" }),
        providerId: "p",
        opaqueJson: '{"call":"private"}',
      },
    ],
    cards: new Map([
      ["effect-1", { status: "completed", tool: "read", input: "a.ts", content: `key ${KEY}` }],
    ]),
  };
  const built = build(tempWorkspace(), [withTool]);
  const text = built.bytes.toString("latin1");
  expect(text).not.toContain("private");
  expect(text).not.toContain(KEY);
  const back = readPack(built.bytes, 1_000_000);
  const records = back.submissions[0]?.records ?? [];
  expect(records.map((record) => [record.kind, record.effectId])).toEqual([
    ["user-message", null],
    ["assistant-message", null],
    ["tool-result", "effect-1"],
  ]);
  expect(records[1]?.opaqueJson).toBeNull();
  expect(JSON.parse(records[2]?.opaqueJson ?? "null")).toMatchObject({
    status: "completed",
    tool: "read",
    input: "a.ts",
  });
  const f = await recordedServiceFixture("pack-tool", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    const imported = await f.journal.importSessionPack({
      identity: f.identity,
      clientId: "private-user",
      targetProfileId: profileId,
      targetSessionId: "from-pack",
      sourceSessionId: "elsewhere",
      submissions: back.submissions,
    });
    expect(imported.forkOf).toBeUndefined();
  } finally {
    await f.close();
  }
});

const record = (recordId: string, kind: PackedRecord["kind"], text: string): PackedRecord => ({
  recordId,
  kind,
  effectId: kind === "tool-result" ? `effect-${recordId}` : null,
  contentJson: JSON.stringify(
    kind === "tool-result" ? { operation: "read", content: text } : { text },
  ),
  providerId: kind === "user-message" ? null : "p",
  opaqueJson: null,
});

const shape = (submissions: readonly PackedSubmission[]) =>
  submissions.map((one) =>
    one.records.map((r) => [r.kind, r.recordId, r.effectId, JSON.parse(r.contentJson)]),
  );

it("round-trips a session of tool turns: every turn and every word comes back after import", async () => {
  const turns: PackedSubmission[] = [1, 2, 3, 4].map((n) => ({
    records: [
      record(`u${n}`, "user-message", `chain ${n}`),
      record(`a${n}`, "assistant-message", `Step ${n} of 4.`),
      record(`r${n}`, "tool-result", `found ${n}`),
      record(`d${n}`, "assistant-message", `Chain ${n} finished.`),
    ],
  }));
  const back = readPack(build(tempWorkspace(), turns).bytes, 1_000_000);
  const f = await recordedServiceFixture("pack-round-trip", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await f.journal.importSessionPack({
      identity: f.identity,
      clientId: "private-user",
      targetProfileId: profileId,
      targetSessionId: "round-trip",
      sourceSessionId: "elsewhere",
      submissions: back.submissions,
    });
    const stored = await f.journal.readSessionPack(
      { ...f.identity, sessionId: "round-trip" },
      profileId,
    );
    expect(shape(stored.submissions)).toEqual(shape(turns));
  } finally {
    await f.close();
  }
});

it("refuses a credential reached through a link but still packs an ordinary file", () => {
  const root = tempWorkspace();
  writeFileSync(join(root, ".env"), `TOKEN=${ENV_VALUE}`);
  writeFileSync(join(root, "plain.txt"), "plain notes");
  symlinkSync(join(root, ".env"), join(root, "notes.txt"));
  const built = build(root, [
    turn(attach("notes.txt", `TOKEN=${ENV_VALUE}`), "ok"),
    turn(attach("plain.txt", "plain notes"), "ok"),
  ]);
  expect(built.bytes.toString("latin1")).not.toContain(ENV_VALUE);
  const back = readPack(built.bytes, 1_000_000);
  expect([...back.files.keys()]).toEqual(["plain.txt"]);
  expect(back.submissions[1]?.records[0]?.contentJson).toContain("plain notes");
});

it("refuses a pack session of another profile, but packs the owner's", async () => {
  const f = await recordedServiceFixture("pack-profile", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    const scope = { identity: f.identity, clientId: "private-user", submissionId: "s1", profileId };
    await f.journal.admit({ scope, payload: null });
    await f.journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "question" },
    });
    await f.journal.conversation.completeSubmission(scope);
    expect((await f.journal.readSessionPack(f.identity, profileId)).submissions).toHaveLength(1);
    expect((await f.journal.readSessionPack(f.identity, "someone-else")).submissions).toHaveLength(
      0,
    );
  } finally {
    await f.close();
  }
});

it("forgets an import when its session is deleted, so a repeat is a new session", async () => {
  const f = await recordedServiceFixture("pack-purge", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    const base = {
      identity: f.identity,
      clientId: "private-user",
      targetProfileId: profileId,
      sourceSessionId: "elsewhere",
      submissions: [turn("q", "a")],
    };
    await f.journal.importSessionPack({ ...base, targetSessionId: "copy-1" });
    expect(await f.journal.findPackedSession(f.identity, "elsewhere")).toBe("copy-1");
    await f.journal.deleteSession({ ...f.identity, sessionId: "copy-1" });
    expect(await f.journal.findPackedSession(f.identity, "elsewhere")).toBeUndefined();
    const again = await f.journal.importSessionPack({ ...base, targetSessionId: "copy-2" });
    expect(again.forkOf).toBeUndefined();
  } finally {
    await f.close();
  }
});

// Rebuilds a pack with `listed` as the manifest's file list and `entries` as the tar's files.
function repack(listed: string[], entries: Record<string, string>): Buffer {
  const base = build(tempWorkspace(), [turn("q", "a")]).bytes;
  const parts = readTar(base, { entries: 10, bytes: 1_000_000 });
  const manifest = JSON.parse((parts.get("manifest.json") as Buffer).toString());
  manifest.files = listed.map((path) => {
    const data = Buffer.from(entries[`files/${path}`] ?? "x");
    return { path, sha256: createHash("sha256").update(data).digest("hex"), bytes: data.length };
  });
  return Buffer.concat([
    ...tarEntry("manifest.json", Buffer.from(JSON.stringify(manifest)), 0),
    ...tarEntry("session.json", parts.get("session.json") as Buffer, 0),
    ...Object.entries(entries).flatMap(([name, text]) => tarEntry(name, Buffer.from(text), 0)),
    tarEnd(),
  ]);
}

it("refuses packs whose files escape, collide or are unlisted, and reads a sound one", () => {
  const read = (listed: string[], entries: Record<string, string>) =>
    readPack(repack(listed, entries), 1_000_000);
  expect([...read(["a/b.txt"], { "files/a/b.txt": "x" }).files.keys()]).toEqual(["a/b.txt"]);
  expect(() => read(["../x"], { "files/../x": "x" })).toThrow(/unsafe/);
  expect(() => read(["/abs"], { "files//abs": "x" })).toThrow(/unsafe/);
  expect(() => read([], { "files/extra.txt": "x" })).toThrow(/unlisted/);
  expect(() => read(["a", "a/b"], { "files/a": "x", "files/a/b": "x" })).toThrow(/folder/);
  expect(() => read(["A.txt", "a.txt"], { "files/A.txt": "x", "files/a.txt": "x" })).toThrow(
    /twice/,
  );
});

it("still imports a pack of the first version, whose tool rounds were folded into the answer", async () => {
  const base = build(tempWorkspace(), [turn("q", "a")]).bytes;
  const parts = readTar(base, { entries: 10, bytes: 1_000_000 });
  const manifest = JSON.parse((parts.get("manifest.json") as Buffer).toString());
  const folded = (records: PackedRecord[]) => {
    const session = Buffer.from(JSON.stringify({ submissions: [{ records }] }));
    const sessionSha256 = createHash("sha256").update(session).digest("hex");
    return Buffer.concat([
      ...tarEntry(
        "manifest.json",
        Buffer.from(JSON.stringify({ ...manifest, version: 1, sessionSha256 })),
        0,
      ),
      ...tarEntry("session.json", session, 0),
      tarEnd(),
    ]);
  };
  const answer = record("a", "assistant-message", 'Step 1.\n\n[tool result] {"content":"found"}');
  const back = readPack(folded([record("u", "user-message", "chain 1"), answer]), 1_000_000);
  // A first-version pack never held a tool result; one that claims to is damaged.
  expect(() => readPack(folded([record("r", "tool-result", "x")]), 1_000_000)).toThrow(/damaged/);
  const f = await recordedServiceFixture("pack-v1", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await f.journal.importSessionPack({
      identity: f.identity,
      clientId: "private-user",
      targetProfileId: profileId,
      targetSessionId: "old-pack",
      sourceSessionId: "elsewhere",
      submissions: back.submissions,
    });
    const stored = await f.journal.readSessionPack(
      { ...f.identity, sessionId: "old-pack" },
      profileId,
    );
    expect(stored.submissions[0]?.records.map((r) => [r.kind, r.contentJson])).toEqual([
      ["user-message", JSON.stringify({ text: "chain 1" })],
      ["assistant-message", answer.contentJson],
    ]);
  } finally {
    await f.close();
  }
});
