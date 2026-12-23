import { expect, it } from "vitest";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import { peerTransfer } from "../../../../apps/sypi/src/runtime/profile-transfer.ts";
import { eventually } from "../../../helpers/eventually.ts";

const sections = [
  "appearance",
  "authReferences",
  "permissionRequests",
  "pluginConfiguration",
  "instructions",
  "skills",
];

const opened = (revision: string): ControlObject => ({
  profile: {
    profileId: "layout",
    warnings: [],
    sections: Object.fromEntries(
      sections.map((section) => [
        section,
        { values: section === "appearance" ? { theme: "light" } : {}, provenance: {} },
      ]),
    ),
  },
  editorState: {
    profileId: "layout",
    savedRevision: "saved:1",
    guard: { profileId: "layout", lifetime: "lifetime:1", baseRevision: "saved:1", revision },
    changedSections: [],
    nameChanged: false,
    sidebar: { status: "ready", value: null, localOverridePresent: false, provenance: {} },
  },
  draftName: "Original",
  hasUnsavedChanges: false,
  nextDestination: null,
  authReferencesSourceKind: "none",
  authReferencesFollowSourceId: null,
  appearanceSourceKind: "none",
  appearanceFollowSourceId: null,
  pluginConfigurationSourceKind: "none",
  pluginConfigurationFollowSourceId: null,
  instructionsSourceKind: "none",
  instructionsFollowSourceId: null,
});

const exported: ControlObject = {
  status: "exported",
  document: {
    format: "sypi-core-profile",
    version: 1,
    appearance: { theme: "light" },
    instructions: { text: "" },
    skills: {},
  },
  warnings: [],
  omittedPrivateFields: [],
};

interface Held {
  readonly method: string;
  readonly reply: (value: ControlObject) => void;
}

/** A real profile peer whose runtime replies are held until the test answers them. */
function heldPeer() {
  const requests: Held[] = [];
  const connection: PrivateLocalConnection = {
    sendFrame(frame) {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "request") throw new Error("request missing");
      return new Promise((resolve) => {
        requests.push({
          method: envelope.method,
          reply: (value) => resolve(encodeRpcResponse(envelope.id, { result: value })),
        });
      });
    },
    onFrame: () => () => undefined,
    onClose: () => () => undefined,
    close: async () => undefined,
  };
  const peer = createRemoteProfilePeer(connection);
  async function request(index: number): Promise<Held> {
    await eventually(() => expect(requests[index]).toBeDefined());
    return requests[index] as Held;
  }
  return { peer, requests, request };
}

/** A discard issued while the export at `index` is held, answered after it: the export is stale. */
async function supersede(f: ReturnType<typeof heldPeer>, index: number) {
  const exportCall = await f.request(index);
  const discarded = f.peer.discardDraft?.("layout");
  const discard = await f.request(index + 1);
  exportCall.reply(exported);
  discard.reply({ ...opened(`saved:${index}`), discarded: true });
  await expect(discarded).resolves.toBe(true);
}

it("an export superseded by a discard is read again and shows its preview", async () => {
  const f = heldPeer();
  const preview = peerTransfer(f.peer).exportPreview("layout");
  await supersede(f, 0);
  (await f.request(2)).reply(exported);
  const result = await preview;
  expect(result).toEqual({
    ok: true,
    value: { document: exported["document"], warnings: [], omittedPrivateFields: [] },
  });
  expect(f.requests.map((call) => call.method)).toEqual([
    "client.profile.export",
    "client.profile.discard",
    "client.profile.export",
  ]);
});

it("an export superseded on every attempt says so in plain words", async () => {
  const f = heldPeer();
  const preview = peerTransfer(f.peer).exportPreview("layout");
  for (const index of [0, 2, 4, 6, 8]) await supersede(f, index);
  await expect(preview).resolves.toEqual({
    ok: false,
    reason: "the profile kept changing while it was exported; press Export again",
  });
  expect(f.requests.filter((call) => call.method === "client.profile.export")).toHaveLength(5);
});
