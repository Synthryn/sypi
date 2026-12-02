import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PrivateNetworkDestinations } from "../../../../../packages/runtime/src/plugins/backends/destinations.ts";

it("user destination edits revoke old revisions and retain private ownership", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-destinations-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const state = join(root, "private");
  try {
    const store = new PrivateNetworkDestinations(state, workspace);
    const input = {
      id: "alerts",
      url: "https://example.invalid/notify",
      method: "POST" as const,
      allowPrivateAddresses: false,
      loopbackDevelopment: false,
      credentialReference: "profile-token",
    };
    const first = store.setFromUser(input);
    const reopened = new PrivateNetworkDestinations(state, workspace);
    expect(reopened.resolve(first.id, first.revision)).toEqual(first);
    expect(first.returnCredentialedResponseBody).toBeUndefined();
    for (const returnCredentialedResponseBody of [true, false]) {
      const configured = reopened.setFromUser({ ...input, returnCredentialedResponseBody });
      expect(store.resolve(configured.id, configured.revision).returnCredentialedResponseBody).toBe(
        returnCredentialedResponseBody,
      );
    }
    for (const invalid of ["true", 1, null]) {
      expect(() =>
        store.setFromUser({
          ...input,
          returnCredentialedResponseBody: invalid as unknown as boolean,
        }),
      ).toThrow("invalid destination");
    }
    const second = reopened.setFromUser({ ...input, credentialReference: null });
    expect(second.revision).not.toBe(first.revision);
    expect(() => store.resolve(first.id, first.revision)).toThrow("missing or revised");
    expect(store.resolve(second.id, second.revision).credentialReference).toBeNull();
    for (const url of [
      "http://example.invalid/",
      "https://user:secret@example.invalid/",
      "file:///tmp/secret",
      "https://example.invalid/#hidden",
    ]) {
      expect(() => store.setFromUser({ ...input, url })).toThrow(
        "invalid destination URL or policy",
      );
    }
    // GET, POST, PUT, PATCH and DELETE are supported; any other method is refused.
    expect(() => store.setFromUser({ ...input, method: "HEAD" as "POST" })).toThrow(
      "invalid destination",
    );
    // A prefix names a folder: a file URL is refused, whatever the method.
    expect(() => store.setFromUser({ ...input, urlPrefix: true })).toThrow("invalid destination");
    // PATCH is a write method like POST, and a folder prefix may be a write destination.
    const folder = store.setFromUser({
      ...input,
      id: "edits",
      method: "PATCH",
      url: "https://example.invalid/api/",
      urlPrefix: true,
    });
    expect(store.resolve(folder.id, folder.revision)).toMatchObject({
      method: "PATCH",
      urlPrefix: true,
    });
    for (const ca of ["", 42, "x".repeat(16385)]) {
      expect(() => store.setFromUser({ ...input, ca: ca as string })).toThrow(
        "invalid destination",
      );
    }
    const configured = reopened.setFromUser({ ...input, ca: "test CA" });
    expect(store.resolve(configured.id, configured.revision).ca).toBe("test CA");
    for (const maxFileBytes of [0, 1023, 64 * 1024 * 1024 + 1, 1.5, "big"]) {
      expect(() => store.setFromUser({ ...input, maxFileBytes: maxFileBytes as number })).toThrow(
        "invalid destination",
      );
    }
    const files = reopened.setFromUser({ ...input, maxFileBytes: 32 * 1024 * 1024 });
    expect(store.resolve(files.id, files.revision).maxFileBytes).toBe(32 * 1024 * 1024);
    const withoutCA = reopened.setFromUser({ ...input, credentialReference: null });
    const path = join(state, "network-destinations", "destinations.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    chmodSync(path, 0o644);
    expect(() => store.resolve(withoutCA.id, withoutCA.revision)).toThrow(
      "owner-owned regular mode 0600",
    );
    chmodSync(path, 0o600);
    store.removeFromUser(withoutCA.id);
    expect(() => reopened.resolve(withoutCA.id, withoutCA.revision)).toThrow("missing or revised");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
