import {
  type PathLike,
  type StatSyncOptions,
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import * as privateFiles from "../../../../packages/runtime/src/storage/private-files.ts";
import { InstallReceiptStore } from "../../../../packages/runtime/src/plugins/install-receipts.ts";

// Linux overlayfs and ext4 stamp ctime from a coarse clock, so a rewrite or chmod in the same tick
// as the last stamp keeps it. This fakes that clock for the receipt file: `frozen` replaces its
// ctime with a fixed value, the way a filesystem whose tick has not advanced reports it.
let frozen: bigint | undefined;
vi.mock(import("node:fs"), async (actual) => {
  const real = await actual();
  const lstat = (path: PathLike, options?: StatSyncOptions) => {
    const stat = real.lstatSync(path, options);
    if (frozen !== undefined && String(path).endsWith("state.json") && stat && "ctimeNs" in stat)
      stat.ctimeNs = frozen;
    return stat;
  };
  return { ...real, lstatSync: lstat as typeof real.lstatSync };
});
vi.mock(import("../../../../packages/runtime/src/storage/private-files.ts"), async (actual) => {
  const real = await actual();
  return { ...real, readPrivateUtf8: vi.fn<typeof real.readPrivateUtf8>(real.readPrivateUtf8) };
});

afterEach(() => {
  frozen = undefined;
});

const stateFile = (version: number) =>
  JSON.stringify({
    version,
    active: { revision: "initial", packages: [] },
    approvals: {},
    transactions: [],
  });

function receipts(run: (store: InstallReceiptStore, file: string) => void): void {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-receipt-coarse-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    const store = new InstallReceiptStore({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
    });
    run(store, join(root, "state", "plugin-install-receipts", "state.json"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("rereads a same-size rewrite that lands in the clock tick of the last read", () => {
  receipts((store, file) => {
    frozen = BigInt(Date.now()) * 1_000_000n;
    writeFileSync(file, stateFile(1), { mode: 0o600 });
    expect(store.currentGraphRevisionForAdmission().revision).toBe("initial");
    writeFileSync(file, stateFile(2), { mode: 0o600 });
    expect(() => store.currentGraphRevisionForAdmission()).toThrow("invalid installation receipts");
  });
});

it("refuses a chmod that leaves ctime unchanged", () => {
  receipts((store, file) => {
    writeFileSync(file, stateFile(1), { mode: 0o600 });
    frozen = (BigInt(Date.now()) - 10_000n) * 1_000_000n;
    expect(store.currentGraphRevisionForAdmission().revision).toBe("initial");
    chmodSync(file, 0o644);
    expect(() => store.currentGraphRevisionForAdmission()).toThrow(/mode 0600/);
  });
});

it("trusts a file whose clock tick has passed, so idle reads skip the file", () => {
  receipts((store, file) => {
    writeFileSync(file, stateFile(1), { mode: 0o600 });
    frozen = (BigInt(Date.now()) - 10_000n) * 1_000_000n;
    expect(store.currentGraphRevisionForAdmission().revision).toBe("initial");
    const reads = vi.mocked(privateFiles.readPrivateUtf8);
    reads.mockClear();
    expect(store.currentGraphRevisionForAdmission().revision).toBe("initial");
    expect(store.activeStateSchema("fixture", "none")).toBeUndefined();
    expect(reads).not.toHaveBeenCalled();
  });
});

it("rereads an in-place rewrite of its own write within one clock tick when the size moved", () => {
  receipts((store, file) => {
    const template = JSON.parse(
      readFileSync(
        new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    frozen = BigInt(Date.now()) * 1_000_000n;
    store.approve({ sha256: `sha256:${"a".repeat(64)}`, manifest: template }, "user");
    expect(store.currentGraphRevisionForAdmission().revision).toBe("initial");
    writeFileSync(file, stateFile(22), { mode: 0o600 });
    expect(() => store.currentGraphRevisionForAdmission()).toThrow("invalid installation receipts");
  });
});
