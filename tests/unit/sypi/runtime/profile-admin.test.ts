import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import {
  peerProfileAdmin,
  type ProfileAdmin,
} from "../../../../apps/sypi/src/runtime/profile-admin.ts";

let root = "";
let close: () => Promise<void> = () => Promise.resolve();
let admin: ProfileAdmin;
let active: string | undefined;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-admin-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const app = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
  });
  const connection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(connection);
  const opened = await peer.openWorkspace();
  active = opened.runtime.profile.id;
  admin = peerProfileAdmin(peer, () => active);
  close = async () => {
    await connection.close();
    await app.close();
  };
}, 60_000);
afterAll(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
});

const ok = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
};

describe("profile administration over the private peer", () => {
  it("keeps edits in a draft until saved, follows another profile and survives a reopen", async () => {
    const listing = ok(await admin.editor.list());
    expect(listing.profiles.length).toBeGreaterThan(0);
    const made = ok(await admin.editor.create("Work"));
    const id = made.profile.id;
    const opened = ok(await admin.editor.open(id));
    expect(opened.draft).toMatchObject({ name: "Work", dirty: false, instructions: "" });

    const renamed = ok(await admin.editor.rename(id, "Work desk"));
    expect(renamed.draft).toMatchObject({ name: "Work desk", dirty: true });
    const stored = ok(await admin.editor.list()).profiles.find((p) => p.id === id);
    expect(stored?.name).toBe("Work");

    ok(await admin.editor.setInstructions(id, "Be brief.\nCite files."));
    const context = ok(
      await admin.editor.setContext(id, { updates: { compaction: "auto", warningThreshold: 70 } }),
    );
    expect(context.draft.context).toMatchObject({ compaction: "auto", warningThreshold: 70 });
    const refused = await admin.editor.setContext(id, { updates: { warningThreshold: 500 } });
    expect(refused.ok).toBe(false);

    const saved = ok(await admin.editor.save(id));
    expect(saved.draft).toMatchObject({ name: "Work desk", dirty: false });
    expect(ok(await admin.editor.list()).profiles.find((p) => p.id === id)?.name).toBe("Work desk");

    const reopened = ok(await admin.editor.open(id));
    expect(reopened.draft.instructions).toBe("Be brief.\nCite files.");
    expect(reopened.draft.context.compaction).toBe("auto");

    const other = ok(await admin.editor.create("Other"));
    ok(await admin.editor.open(other.profile.id));
    const followed = ok(
      await admin.editor.link(other.profile.id, "instructions", { kind: "follow", from: id }),
    );
    expect(followed.draft.links.instructions).toEqual({ kind: "follow", from: id });
    expect(followed.draft.instructions).toBe("Be brief.\nCite files.");
    const frozen = ok(
      await admin.editor.link(other.profile.id, "instructions", { kind: "freeze" }),
    );
    expect(frozen.draft.links.instructions.kind).toBe("snapshot");
    const detached = ok(
      await admin.editor.link(other.profile.id, "instructions", { kind: "detach" }),
    );
    expect(detached.draft.links.instructions.kind).toBe("own");
    const cycle = await admin.editor.link(id, "instructions", { kind: "follow", from: id });
    expect(cycle.ok).toBe(false);

    ok(await admin.editor.discard(other.profile.id));
  }, 60_000);

  it("copies a draft with its unsaved edits, deletes, and keeps equal names apart by id", async () => {
    const made = ok(await admin.editor.create("Source"));
    ok(await admin.editor.open(made.profile.id));
    ok(await admin.editor.setInstructions(made.profile.id, "Unsaved words"));
    const copy = ok(await admin.editor.copy(made.profile.id, "Twin"));
    expect(ok(await admin.editor.open(copy.profile.id)).draft.instructions).toBe("Unsaved words");
    expect(ok(await admin.editor.open(made.profile.id)).draft.dirty).toBe(true);
    const dup = ok(await admin.editor.create("Twin"));
    expect(dup.profile.id).not.toBe(copy.profile.id);
    ok(await admin.editor.remove(dup.profile.id));
    ok(await admin.editor.discard(made.profile.id));
    ok(await admin.editor.remove(copy.profile.id));
    expect(ok(await admin.editor.list()).profiles.some((p) => p.id === copy.profile.id)).toBe(
      false,
    );
  }, 60_000);

  it("lists, confirms and revokes a starter's grants for the profile it made", async () => {
    const started = ok(await admin.grants.start("Starter profile", "General"));
    active = started.profileId;
    expect(started.offer.selectors.length).toBeGreaterThan(0);
    const before = ok(await admin.grants.list(started.profileId));
    expect(before.view.grants).toEqual([]);
    const confirmed = ok(await admin.grants.confirm(started.offer));
    expect(confirmed.view.grants.length).toBeGreaterThan(0);
    expect(
      confirmed.view.grants.every((g) => g.source === "starter" && g.status === "active"),
    ).toBe(true);
    const first = confirmed.view.grants[0];
    if (first === undefined) throw new Error("no grant");
    const stale = { ...confirmed.view, epoch: confirmed.view.epoch + 5 };
    expect((await admin.grants.revoke(stale, first)).ok).toBe(false);
    const revoked = ok(await admin.grants.revoke(confirmed.view, first));
    expect(revoked.view.grants.find((g) => g.id === first.id)?.status).toBe("revoked");
  }, 60_000);

  it("creates, edits and deletes network destinations, and says why a bad one is refused", async () => {
    const base = {
      id: "alerts",
      url: "https://example.invalid/alerts",
      method: "POST" as const,
      credentialReference: "host-reference",
      allowPrivateAddresses: false,
      loopbackDevelopment: false,
    };
    const created = ok(await admin.destinations.save(base)).destinations;
    expect(created[0]).toMatchObject(base);
    const edited = ok(
      await admin.destinations.save({
        ...base,
        url: "https://example.invalid/updated",
        method: "GET",
      }),
    ).destinations;
    expect(edited[0]?.revision).not.toBe(created[0]?.revision);
    const bad = await admin.destinations.save({
      ...base,
      url: "https://user:secret@example.invalid/",
    });
    expect(bad).toMatchObject({
      ok: false,
      reason: expect.stringContaining("invalid destination"),
    });
    expect(ok(await admin.destinations.remove("alerts")).destinations).toEqual([]);
  }, 60_000);

  it("previews an export with its warnings, and an import of an outside file as disabled copies", async () => {
    const file = join(root, "servers.json");
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          fixture: { command: "/usr/bin/example", args: ["--ro"], env: { API_KEY: "never" } },
        },
      }),
    );
    const id = ok(await admin.editor.list()).profiles[0]?.id ?? "";
    const exported = ok(await admin.transfer.exportPreview(id));
    expect(exported.value.document.format).toBe("sypi-core-profile");
    expect(exported.value.warnings).toContain("permissions-and-authority-omitted");

    const preview = ok(await admin.transfer.previewImport(file));
    expect(preview.value.servers.map((s) => s.enabled)).toEqual([false]);
    expect(preview.value.secretReferences.join(" ")).toContain("API_KEY");
    expect(JSON.stringify(preview.value)).not.toContain("never");
    const before = ok(await admin.editor.list()).profiles.length;
    const made = ok(await admin.transfer.confirmImport(preview.value, "Imported"));
    expect(ok(await admin.editor.list()).profiles.length).toBe(before + 1);
    expect(made.value.profile.name).toBe("Imported");
    const missing = await admin.transfer.previewImport(join(root, "nope.md"));
    expect(missing).toMatchObject({ ok: false });
  }, 60_000);
});
