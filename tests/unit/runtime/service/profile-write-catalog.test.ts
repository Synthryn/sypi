import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import { profileSummary } from "../../../../packages/runtime/src/service/application/profile-view.ts";

// Every profile write replies with the whole catalog, so a corrupt sibling must refuse the write
// before anything is written: a write never commits and then reports an error.

let temporary: string;
let stateDirectory: string;
let workspaceDirectory: string;
let application: PrivateRuntimeApplication;
let user: PrivateLocalConnection;
let requestId = 0;

beforeEach(async () => {
  temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-write-catalog-"));
  stateDirectory = join(temporary, "state");
  workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const id of ["target", "sibling"])
    if (store.create({ id, displayName: id, revision: "1", sections: {} }, []).length > 0)
      throw new Error(`could not seed ${id}`);
  application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  user = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
});

afterEach(async () => {
  await user.close();
  await application.close();
  rmSync(temporary, { recursive: true, force: true });
});

async function rpc(method: string, params: ControlObject): Promise<RpcEnvelope> {
  return parseRpcEnvelope(
    await user.sendFrame(encodeRpcRequest(method, `write-catalog-${++requestId}`, params)),
  );
}

function reply(envelope: RpcEnvelope): Record<string, unknown> {
  if (envelope.kind !== "response" || "error" in envelope)
    throw new Error(`request failed: ${JSON.stringify(envelope)}`);
  return envelope.result as Record<string, unknown>;
}

function profileFile(id: string): string {
  return join(stateDirectory, "profiles", `${createHash("sha256").update(id).digest("hex")}.json`);
}

function profileFiles(): Record<string, string> {
  const directory = join(stateDirectory, "profiles");
  return Object.fromEntries(
    readdirSync(directory)
      .filter((name) => name.endsWith(".json") && name !== ".catalog.json")
      .map((name) => [name, readFileSync(join(directory, name), "utf8")]),
  );
}

function freshCatalog(): unknown {
  return openPrivateProfileStore({ stateDirectory, workspaceDirectory })
    .listProfiles()
    .map(profileSummary);
}

interface Prepared {
  readonly guard: unknown;
  readonly document: unknown;
}

const writes: readonly (readonly [string, (prepared: Prepared) => Promise<RpcEnvelope>])[] = [
  ["create", () => rpc("client.profile.create", { displayName: "Created" })],
  ["copy", () => rpc("client.profile.copy", { profileId: "target", displayName: "Copied" })],
  ["save", () => rpc("client.profile.save", { profileId: "target" })],
  [
    "a guarded save",
    ({ guard }) =>
      rpc("client.profile.save", { profileId: "target", expectedGuard: guard } as ControlObject),
  ],
  [
    "import",
    ({ document }) =>
      rpc("client.profile.import", { document, displayName: "Imported" } as ControlObject),
  ],
  ["delete", () => rpc("client.profile.delete", { profileId: "target" })],
];

it.each(writes)("a corrupt sibling refuses %s before anything is written", async (_, write) => {
  const { document } = reply(await rpc("client.profile.export", { profileId: "target" }));
  reply(await rpc("client.profile.open", { profileId: "target" }));
  const renamed = reply(
    await rpc("client.profile.name.set", { profileId: "target", displayName: "Renamed" }),
  );
  const editorState = renamed["editorState"];
  const prepared = { guard: (editorState as Record<string, unknown>)["guard"], document };
  expect(prepared.guard).toBeTruthy();
  expect(prepared.document).toBeTruthy();
  const siblingBytes = readFileSync(profileFile("sibling"));
  writeFileSync(profileFile("sibling"), "{broken sibling", { mode: 0o600 });
  const before = profileFiles();

  expect(await write(prepared)).toMatchObject({ kind: "response", error: expect.any(Object) });
  expect(profileFiles()).toEqual(before);

  // Control: once the sibling is readable again the same write commits and lists the new catalog.
  writeFileSync(profileFile("sibling"), siblingBytes, { mode: 0o600 });
  const restored = profileFiles();
  const committed = reply(await write(prepared));
  expect(profileFiles()).not.toEqual(restored);
  // A guarded save nests the saved view, catalog included, under `view`.
  const view = (committed["view"] ?? committed) as Record<string, unknown>;
  expect(view["profiles"]).toEqual(freshCatalog());
});
