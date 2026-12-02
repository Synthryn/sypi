import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { PortableCoreProfile } from "../../../../packages/runtime/src/profiles/import-export.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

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

    expect(sources.length).toBeGreaterThan(0);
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
    expect(siblings.length).toBeGreaterThan(0);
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

it("starter review distinguishes requested permissions from confirmed local grants", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-starter-review-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    const owner = (await peer.openWorkspace()).runtime.profile.id;
    for (const starter of ["General", "Review", "Planning"] as const) {
      const created = await peer.createProfile(starter, starter);
      expect(created.status).toBe("created");
      if (created.status !== "created") throw new Error("starter creation failed");
      const profileId = created.profile.id;
      const offer = await peer.getStarterOffer(profileId);
      expect(offer.starter).toBe(starter);
      expect(offer.risk.length).toBeGreaterThan(0);
      expect(offer.selectors.length).toBe(starter === "General" ? 2 : starter === "Review" ? 1 : 0);
      expect((await peer.listProfileGrants(profileId)).grants).toEqual([]);
      const confirmed = await peer.confirmStarter(offer);
      expect(confirmed.grants.length).toBe(offer.selectors.length);
      // test-lint-allow vacuous-universal: a starter without selectors confirms no grants (offer.selectors.length is asserted above).
      expect(confirmed.grants.every((grant) => grant.source === "starter")).toBe(true);
      // test-lint-allow vacuous-universal: a starter without selectors confirms no grants (offer.selectors.length is asserted above).
      for (const grant of confirmed.grants) {
        const displayed = await peer.listProfileGrants(profileId);
        const revoked = await peer.revokeProfileGrant(displayed, grant);
        expect(revoked.grants.find((row) => row.id === grant.id)?.status).toBe("revoked");
      }
      const skipped = await peer.createProfile(`Skipped ${starter}`, starter);
      if (skipped.status !== "created") throw new Error("skipped starter creation failed");
      await peer.getStarterOffer(skipped.profile.id);
      expect((await peer.listProfileGrants(skipped.profile.id)).grants).toEqual([]);
    }
    expect((await peer.openWorkspace()).runtime.profile.id).toBe(owner);
  } finally {
    await connection.close();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
