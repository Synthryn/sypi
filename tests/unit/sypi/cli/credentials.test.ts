import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/credentials.ts";
import { CredentialStore } from "../../../../packages/runtime/src/providers/_shared/credentials.ts";
import type {
  SecretBackend,
  SecretItem,
} from "../../../../packages/runtime/src/providers/_shared/secret-backends.ts";
import { harness } from "./support.ts";

/** An in-memory OS store: the listing format of each real one is covered by credential-prune.test.ts. */
function keychain(): SecretBackend & {
  readonly items: Map<string, SecretItem & { value: string }>;
} {
  const items = new Map<string, SecretItem & { value: string }>();
  return {
    kind: "macos-keychain",
    items,
    read: (account) => items.get(account)?.value,
    write: (account, value, store) => void items.set(account, { account, store, value }),
    remove: (account) => void items.delete(account),
    list: () => [...items.values()].map(({ account, store }) => ({ account, store })),
  };
}

const KEY = { type: "api-key" as const, apiKey: "sk-test-secret-value" };
const binding = { provider: "responses", accountId: "a", model: "gpt-x", kind: "responses" };

function scene() {
  const io = harness();
  const backend = keychain();
  const storage = { backend, protection: { storage: "macos-keychain" as const } };
  // The person's own home, saved before SyPi recorded homes, and a temporary home since deleted.
  new CredentialStore(join(io.home, "state"), io.workspace, storage).save(binding, KEY);
  for (const item of backend.items.values())
    backend.items.set(item.account, { ...item, store: undefined });
  backend.write(
    "0123456789abcdef/gone/1",
    "c2VjcmV0",
    join(io.home, "..", "deleted", "auth", "auth.json"),
  );
  backend.write("fedcba9876543210/legacy/1", "c2VjcmV0");
  return { io, backend };
}

describe("sypi --credentials prune", () => {
  it("dry run by default: lists what would go and deletes nothing", async () => {
    const { io, backend } = scene();
    expect(await run(["prune"], io, () => backend)).toBe(0);
    expect(io.text()).toBe(
      [
        "keychain: 1 orphaned (their home is gone or no longer lists them)",
        "unlabeled: 1 saved before SyPi recorded their home",
        "kept: 1 of this home or of homes that still exist",
        "Nothing was deleted. Run `sypi --credentials prune --apply` to remove the orphaned ones.",
        "Add --include-unlabeled to remove the unlabeled ones too; another SyPi home on this machine would have to sign in again.",
        "",
      ].join("\n"),
    );
    expect(backend.items.size).toBe(3);
  });

  it("--apply --include-unlabeled removes both and keeps this home's unlabeled credential", async () => {
    const { io, backend } = scene();
    expect(await run(["prune", "--apply", "--include-unlabeled"], io, () => backend)).toBe(0);
    expect(io.text()).toContain("keychain: removed 2 of 2\n");
    expect([...backend.items.keys()]).toHaveLength(1);
    expect(backend.items.has("0123456789abcdef/gone/1")).toBe(false);
    expect(backend.items.has("fedcba9876543210/legacy/1")).toBe(false);
  });

  it("keeps the --state-directory home too", async () => {
    const { io, backend } = scene();
    const other = join(io.workspace, "..", "other-state");
    mkdirSync(other, { mode: 0o700 });
    new CredentialStore(other, io.workspace, {
      backend,
      protection: { storage: "macos-keychain" },
    }).save(binding, KEY);
    for (const item of backend.items.values())
      backend.items.set(item.account, { ...item, store: undefined });
    await run(
      ["prune", "--apply", "--include-unlabeled", "--state-directory", other],
      io,
      () => backend,
    );
    expect(backend.items.size).toBe(2);
  });

  it("refuses unknown words, --include-unlabeled without --apply, and the file store", async () => {
    const backend = keychain();
    for (const args of [[], ["list"], ["prune", "--include-unlabeled"], ["prune", "--yes"]]) {
      const io = harness();
      expect(await run(args, io, () => backend)).toBe(2);
      expect(io.stderr.join("")).toContain("usage: sypi --credentials prune");
    }
    const io = harness({ env: { SYPI_CREDENTIAL_STORE: "file" } });
    expect(await run(["prune"], io, () => backend)).toBe(1);
    expect(io.stderr.join("")).toContain("no keychain to prune");
  });

  it("says there is nothing to prune when no OS keychain is in use", async () => {
    const io = harness();
    expect(await run(["prune"], io, () => undefined)).toBe(0);
    expect(io.text()).toContain("Nothing to prune.");
  });
});
