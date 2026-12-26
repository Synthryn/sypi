import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
let nextId = 0;
async function rpc(connection: PrivateLocalConnection, method: string, params: ControlObject) {
  return parseRpcEnvelope(
    await connection.sendFrame(encodeRpcRequest(method, `preview-${++nextId}`, params)),
  );
}
function result(value: ReturnType<typeof parseRpcEnvelope>): ControlObject {
  if (value.kind !== "response" || "error" in value)
    throw new Error(`request failed: ${JSON.stringify(value)}`);
  return object(value.result);
}

const credential = 'synthetic-preview-"private\\key';
const skill = (text: string) => `---\nname: reader\ndescription: Bounded guidance\n---\n${text}\n`;

/**
 * A runtime with a selected Skill under a granted directory, two user windows and draft guidance.
 * `onRequest` runs while the provider holds a request.
 */
async function startPreview(onRequest?: () => Promise<unknown>) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-instruction-preview-"));
  const workspaceDirectory = join(directory, "workspace");
  const stateDirectory = join(directory, "state");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed/reader"), { recursive: true });
  mkdirSync(join(workspaceDirectory, "unrelated"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const skillFile = join(workspaceDirectory, "allowed/reader/SKILL.md");
  writeFileSync(skillFile, skill("Read carefully."));
  const sent: ControlObject[] = [];
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    grants: [
      { id: "files", directory: "allowed", operations: ["read"] },
      { id: "unrelated", directory: "unrelated", operations: ["read"] },
    ],
    provider: {
      kind: "responses",
      label: "Preview control",
      credentialReference: "credential",
      modelReference: "model-reference",
      selection: { accountId: "account", apiKey: credential, model: "model" },
      fetcher: async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("provider request body is not text");
        sent.push(object(JSON.parse(init.body)));
        await onRequest?.();
        return new Response(
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"preview-response","status":"completed","output":[{"id":"m","type":"message","status":"completed","role":"assistant","content":[{"type":"output_text","text":"Done."}]}]}}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    },
  });
  onTestFinished(() => application.close());
  const connect = async (principal: "user" | "model" | "plugin") => {
    const client = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    onTestFinished(() => client.close());
    return client;
  };
  const user = await connect("user");
  const otherUser = await connect("user");
  const opened = result(await rpc(user, "client.runtime.open", {}));
  const profileId = object(opened["profile"])["id"];
  if (typeof profileId !== "string") throw new Error("missing profile");
  const preview = () => rpc(user, "client.profile.instructions.preview", { profileId });
  await rpc(user, "client.profile.instructions.set", { profileId, text: "Profile guidance." });
  await rpc(user, "client.profile.skills.set", { profileId, selectedSkillIds: ["reader"] });
  const save = async () =>
    expect(result(await rpc(user, "client.profile.save", { profileId }))["result"]).toMatchObject({
      status: "saved",
    });
  return {
    stateDirectory,
    workspaceDirectory,
    skillFile,
    application,
    sent,
    connect,
    user,
    otherUser,
    opened,
    profileId,
    preview,
    save,
  };
}

it("instruction preview uses actual permitted sources without admitting work", async () => {
  const { workspaceDirectory, sent, connect, user, otherUser, opened, profileId, preview } =
    await startPreview();
  const before = opened["frame"];
  if (typeof before !== "string") throw new Error("runtime snapshot frame is not text");
  const ready = result(await preview());
  expect(ready).toMatchObject({
    status: "ready",
    scope: "current-draft-configuration-snapshot",
    skillCount: 1,
  });
  expect(ready["instructions"]).toContain("Profile guidance.");
  expect(ready["instructions"]).toContain("Read carefully.");
  expect(JSON.stringify(ready)).not.toContain(workspaceDirectory);
  expect(JSON.stringify(ready)).not.toContain(JSON.stringify(credential).slice(1, -1));
  expect(sent).toHaveLength(0);
  const otherPreview = result(
    await rpc(otherUser, "client.profile.instructions.preview", { profileId }),
  );
  expect(otherPreview["instructions"]).not.toBe(ready["instructions"]);
  expect(result(await rpc(user, "client.runtime.open", {}))["frame"]).toBe(before);
  for (const principal of ["model", "plugin"] as const) {
    const client = await connect(principal);
    expect(await rpc(client, "client.profile.instructions.preview", { profileId })).toMatchObject({
      error: { code: -32001 },
    });
  }
});

it("instruction preview is unavailable while a source holds a secret or cannot be read", async () => {
  const { skillFile, user, profileId, preview } = await startPreview();
  const ready = result(await preview());
  expect(ready).toMatchObject({ status: "ready", skillCount: 1 });
  writeFileSync(skillFile, skill(`Do not reflect ${credential}.`));
  expect(result(await preview())).toEqual({ status: "unavailable" });
  writeFileSync(skillFile, skill("Read carefully."));
  expect(result(await preview())).toEqual(ready);
  expect(result(await rpc(user, "client.file.grant.revoke", { grantId: "unrelated" }))).toEqual({
    revoked: true,
  });
  expect(result(await preview())).toEqual(ready);
  await rpc(user, "client.profile.instructions.set", { profileId, text: credential });
  expect(result(await preview())).toEqual({ status: "unavailable" });
  await rpc(user, "client.profile.instructions.set", { profileId, text: "Profile guidance." });
  await rpc(user, "client.profile.skills.set", { profileId, selectedSkillIds: ["missing"] });
  // A skill that cannot load is named, and the preview still answers without it.
  expect(result(await preview())).toMatchObject({
    status: "ready",
    skillCount: 0,
    sources: expect.arrayContaining([{ kind: "skill-skipped", id: "missing (not found)" }]),
  });
  await rpc(user, "client.profile.skills.set", { profileId, selectedSkillIds: ["reader"] });
});

it("instruction preview shows followed guidance and refuses a stale followed source", async () => {
  const { user, otherUser, profileId, preview, save } = await startPreview();
  const ready = result(await preview());
  const sourceResult = object(
    result(await rpc(user, "client.profile.create", { displayName: "Instruction source" }))[
      "result"
    ],
  );
  const sourceId = object(sourceResult["profile"])["id"];
  const followerResult = object(
    result(await rpc(user, "client.profile.create", { displayName: "Instruction follower" }))[
      "result"
    ],
  );
  const followerId = object(followerResult["profile"])["id"];
  if (typeof sourceId !== "string" || typeof followerId !== "string")
    throw new Error("missing followed profiles");
  await rpc(user, "client.profile.instructions.set", {
    profileId: sourceId,
    text: "Followed guidance.",
  });
  expect(
    result(await rpc(user, "client.profile.save", { profileId: sourceId }))["result"],
  ).toMatchObject({ status: "saved" });
  await rpc(user, "client.profile.instructions.follow", {
    profileId: followerId,
    sourceProfileId: sourceId,
  });
  const followed = result(
    await rpc(user, "client.profile.instructions.preview", { profileId: followerId }),
  );
  expect(followed).toMatchObject({ status: "ready" });
  expect(followed["instructions"]).toMatch(
    /^Meta addresses name things[\s\S]*\n\nFollowed guidance\.$/u,
  );
  expect(followed["revisions"]).toEqual(
    expect.arrayContaining([expect.objectContaining({ profileId: sourceId, status: "available" })]),
  );
  await rpc(user, "client.profile.instructions.set", {
    profileId: sourceId,
    text: "New followed guidance.",
  });
  expect(
    result(await rpc(user, "client.profile.save", { profileId: sourceId }))["result"],
  ).toMatchObject({ status: "saved" });
  expect(
    result(await rpc(user, "client.profile.instructions.preview", { profileId: followerId })),
  ).toEqual({ status: "unavailable" });
  const peer = createRemoteProfilePeer(user);
  expect(await peer.previewInstructions?.(profileId)).toEqual(ready);
  await save();
  expect(result(await preview())["instructions"]).toBe(ready["instructions"]);
  expect(
    result(await rpc(otherUser, "client.profile.instructions.preview", { profileId }))[
      "instructions"
    ],
  ).toBe(ready["instructions"]);
});

it("an admitted request carries the previewed instructions, not a later draft", async () => {
  let edit: (() => Promise<unknown>) | undefined;
  const { stateDirectory, workspaceDirectory, sent, user, otherUser, profileId, preview, save } =
    await startPreview(async () => edit?.());
  const ready = result(await preview());
  await save();
  // Selected Skill reads require explicit read consent before model consumption.
  await confirmReadConsent(stateDirectory, workspaceDirectory, profileId);
  edit = () => rpc(user, "client.profile.instructions.set", { profileId, text: "Later draft." });
  const terminal = notification(otherUser, "runtime.session.terminal");
  void terminal.catch(() => undefined);
  expect(
    result(
      await rpc(otherUser, "client.session.submit", {
        sequenceId: "preview-control",
        payload: { text: "Use guidance." },
        selectionRevision: result(await rpc(otherUser, "client.runtime.open", {}))[
          "selectionRevision"
        ],
      }),
    ),
  ).toMatchObject({ status: "admitted" });
  await terminal;
  expect(sent).toHaveLength(1);
  // The request carries the preview in two places: the system prompt (after the built-in base)
  // and, for the skills picked for this turn, the trailing context message after the environment.
  const sentInput = sent[0]?.["input"];
  if (!Array.isArray(sentInput)) throw new Error("preview request omitted its input");
  const turnContext = object(sentInput.at(-1))["content"] as string;
  const turnGuidance = turnContext.replace(
    /^\[Context for this request[^\]]*\]\nEnvironment: [^\n]*/u,
    "",
  );
  expect(turnGuidance).toContain("Read carefully.");
  expect(
    `${sent[0]?.["instructions"] as string}${turnGuidance}`.endsWith(
      ready["instructions"] as string,
    ),
  ).toBe(true);
  expect(result(await preview())["instructions"]).toContain("Later draft.");
  await rpc(user, "client.profile.instructions.set", { profileId, text: "Profile guidance." });
  await rpc(user, "client.file.grant.revoke", { grantId: "files" });
  expect(result(await preview())).toEqual({ status: "unavailable" });
  expect(sent).toHaveLength(1);
  await rpc(user, "client.profile.skills.set", { profileId, selectedSkillIds: [] });
  const unselected = result(await preview());
  expect(unselected).toMatchObject({ status: "ready", skillCount: 0 });
  expect(unselected["instructions"]).toMatch(
    /^Meta addresses name things[\s\S]*\n\nProfile guidance\.$/u,
  );
});

it("a reopened runtime without the saved binding opens the profile and previews nothing", async () => {
  const { stateDirectory, workspaceDirectory, application, user, otherUser, save } =
    await startPreview();
  await save();
  await user.close();
  await otherUser.close();
  await application.waitForActiveDispatches();
  await application.close();
  const reopenedApplication = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    selectedSkillIds: ["reader"],
  });
  onTestFinished(() => reopenedApplication.close());
  const denied = await connectPrivateLocalService({
    clientInstanceId: "private-user",
    socketPath: reopenedApplication.socketPath,
    credentialPath: reopenedApplication.credentialPaths.user,
  });
  onTestFinished(() => denied.close());
  // The saved profile still names the removed provider binding; opening must still succeed.
  const deniedProfile = object(result(await rpc(denied, "client.runtime.open", {}))["profile"])[
    "id"
  ];
  if (typeof deniedProfile !== "string") throw new Error("missing denied profile identity");
  // The profile can still be opened and selected to choose another binding; the missing
  // binding is disclosed as an unavailable destination, never silently replaced.
  const reopened = result(await rpc(denied, "client.profile.open", { profileId: deniedProfile }));
  expect(
    object(object(object(reopened["profile"])["sections"])["authReferences"])["values"],
  ).toEqual({});
  expect(
    result(await rpc(denied, "client.profile.select", { profileId: deniedProfile }))[
      "nextDestination"
    ],
  ).toEqual({ profileId: deniedProfile, status: "unavailable" });
  expect(
    result(
      await rpc(denied, "client.profile.instructions.preview", {
        profileId: deniedProfile,
      }),
    ),
  ).toEqual({ status: "unavailable" });
});

it("unsaved instruction drafts apply to that client's next admission only", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-instruction-boundary-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const sent: unknown[] = [];
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "responses",
        label: "Boundary control",
        credentialReference: "credential",
        modelReference: "model-reference",
        selection: { accountId: "account", apiKey: "dummy-key", model: "model" },
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("provider request body is not text");
          sent.push(object(JSON.parse(init.body))["instructions"]);
          return new Response(
            'event: response.completed\ndata: {"type":"response.completed","response":{"id":"boundary","status":"completed","output":[{"id":"m","type":"message","status":"completed","role":"assistant","content":[{"type":"output_text","text":"Done."}]}]}}\n\n',
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    });
    const started = application;
    const connect = async () => {
      const connection = await connectPrivateLocalService({
        clientInstanceId: "private-user",
        socketPath: started.socketPath,
        credentialPath: started.credentialPaths.user,
      });
      clients.push(connection);
      return connection;
    };
    const editor = await connect();
    const observer = await connect();
    const profileId = object(result(await rpc(editor, "client.runtime.open", {}))["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("missing profile");
    await rpc(editor, "client.profile.instructions.set", { profileId, text: "Saved guidance." });
    expect(result(await rpc(editor, "client.profile.save", { profileId }))["result"]).toMatchObject(
      {
        status: "saved",
      },
    );
    await rpc(editor, "client.profile.instructions.set", { profileId, text: "Unsaved guidance." });
    const submit = async (connection: PrivateLocalConnection, sequenceId: string) => {
      const terminal = notification(connection, "runtime.session.terminal");
      expect(
        result(
          await rpc(connection, "client.session.submit", {
            sequenceId,
            payload: { text: "Apply guidance." },
            selectionRevision: result(await rpc(connection, "client.runtime.open", {}))[
              "selectionRevision"
            ],
          }),
        ),
      ).toMatchObject({ status: "admitted" });
      await terminal;
    };
    await submit(observer, "boundary-observer");
    await submit(editor, "boundary-editor");
    const editorPreview = result(
      await rpc(editor, "client.profile.instructions.preview", { profileId }),
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain("Saved guidance.");
    expect(sent[0]).not.toContain("Unsaved guidance.");
    expect((sent[1] as string).endsWith(editorPreview["instructions"] as string)).toBe(true);
    expect(sent[1]).toContain("Unsaved guidance.");
  } finally {
    for (const client of clients) await client.close();
    await application?.waitForActiveDispatches();
    await application?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
