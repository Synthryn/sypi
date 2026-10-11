import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { connectPrivateLocalService } from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import type { PortableCoreProfile } from "./import-export.ts";
import { startPrivateRuntimeApplication } from "../service/application.ts";

const starterProfiles = [
  { displayName: "General", path: "general.json" },
  { displayName: "Review", path: "review.json" },
  { displayName: "Planning", path: "planning.json" },
] as const;

it("starter profile documents import as independent authority-free copies", async () => {
  const sources = starterProfiles.map(({ displayName, path }) => {
    const file = fileURLToPath(new URL(`../../../../examples/profiles/${path}`, import.meta.url));
    const contents = readFileSync(file, "utf8");
    return {
      displayName,
      file,
      contents,
      document: JSON.parse(contents) as PortableCoreProfile,
    };
  });
  const firstSource = sources[0];
  if (!firstSource) throw new Error("expected a starter profile source");
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-starter-profiles-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let application: Awaited<ReturnType<typeof startPrivateRuntimeApplication>> | undefined;
  let connection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;

  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    const initial = await peer.openWorkspace();
    const initialProfileId = initial.runtime.profile.id;
    const imported: Array<{ id: string; instructions: string }> = [];

    for (const source of sources) {
      const idsBeforePreview = peer.listProfiles().map(({ id }) => id);
      const preview = await peer.previewProfileImport(source.document);
      expect(preview.warnings).toContain("auth-bindings-unbound");
      expect(peer.listProfiles().map(({ id }) => id)).toEqual(idsBeforePreview);

      const result = await peer.importProfile(source.document, source.displayName);
      expect(result.profile.id).not.toBe(initialProfileId);
      imported.push({
        id: result.profile.id,
        instructions: source.document.instructions.text,
      });

      const copy = await peer.loadDraft(result.profile.id);
      expect(copy.profileId).toBe(result.profile.id);
      expect(copy.sections.appearance.values).toMatchObject(source.document.appearance);
      expect(copy.sections.instructions.values["text"]).toBe(source.document.instructions.text);
      expect(copy.sections.authReferences.values).toEqual({});
      expect(copy.sections.permissionRequests.values).toEqual({});
      expect(copy.sections.pluginConfiguration.values).toEqual({});
      expect(copy.sections.skills.values["selectedSkillIds"]).toEqual([]);
    }

    expect(new Set(imported.map(({ id }) => id)).size).toBe(imported.length);
    expect((await peer.openWorkspace()).runtime.profile.id).toBe(initialProfileId);

    const idsBeforeRefusal = peer.listProfiles().map(({ id }) => id);
    const malformed = { ...firstSource.document, version: 2 } as unknown as PortableCoreProfile;
    const authorityBearing = {
      ...firstSource.document,
      grants: ["filesystem-write"],
    } as unknown as PortableCoreProfile;
    await expect(peer.previewProfileImport(malformed)).rejects.toThrow(
      "invalid portable core profile",
    );
    await expect(
      peer.importProfile(authorityBearing, "Rejected authority request"),
    ).rejects.toThrow("invalid portable core profile");
    await peer.openWorkspace();
    expect(peer.listProfiles().map(({ id }) => id)).toEqual(idsBeforeRefusal);

    const [edited, ...siblings] = imported;
    if (!edited) throw new Error("expected an imported starter profile");
    await peer.setInstructionsText(edited.id, "A local edit for this copy only.");
    expect((await peer.saveDraft(edited.id)).status).toBe("saved");
    expect((await peer.loadDraft(edited.id)).sections.instructions.values["text"]).toBe(
      "A local edit for this copy only.",
    );
    for (const sibling of siblings)
      expect((await peer.loadDraft(sibling.id)).sections.instructions.values["text"]).toBe(
        sibling.instructions,
      );
    for (const source of sources) expect(readFileSync(source.file, "utf8")).toBe(source.contents);
  } finally {
    try {
      await connection?.close();
    } finally {
      try {
        await application?.close();
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
  }
});
