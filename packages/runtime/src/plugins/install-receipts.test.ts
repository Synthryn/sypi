import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { InstallReceiptStore } from "./install-receipts.ts";

it("installation recovery refuses substituted private state without selecting a graph", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-install-receipts-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const stateDirectory = join(root, "state");
  try {
    const store = new InstallReceiptStore({ stateDirectory, workspaceDirectory });
    expect(store.recover().graph.packages).toEqual([]);
    const foreign = join(workspaceDirectory, "foreign.json");
    writeFileSync(
      foreign,
      JSON.stringify({
        version: 1,
        active: { revision: "forged", packages: [] },
        approvals: {},
        transactions: [],
      }),
    );
    rmSync(join(stateDirectory, "plugin-install-receipts", "state.json"));
    symlinkSync(foreign, join(stateDirectory, "plugin-install-receipts", "state.json"));
    expect(() => store.recover()).toThrow(/ELOOP/);
    expect(() => store.currentGraphRevisionForAdmission()).toThrow(/ELOOP/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
