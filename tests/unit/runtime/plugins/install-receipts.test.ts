import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import * as privateFiles from "../../../../packages/runtime/src/storage/private-files.ts";
import {
  InstallReceiptStore,
  stagedPackageKey,
  type ReviewedArtifact,
} from "../../../../packages/runtime/src/plugins/install-receipts.ts";

vi.mock(import("../../../../packages/runtime/src/storage/private-files.ts"), async (actual) => {
  const real = await actual();
  return { ...real, readPrivateUtf8: vi.fn<typeof real.readPrivateUtf8>(real.readPrivateUtf8) };
});

it("installation recovery refuses substituted private state without selecting a graph", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-install-receipts-")));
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

it("repeat withdrawal preserves the selected survivor graph and rejects prepared resurrection", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-withdrawal-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    const store = new InstallReceiptStore({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
    });
    const template = JSON.parse(
      readFileSync(
        new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    const review = (id: string, hash: string, version = "0.1.0"): ReviewedArtifact => ({
      sha256: `sha256:${hash.repeat(64)}`,
      manifest: { ...template, identity: { ...template.identity, origin: "fixture", id, version } },
    });
    const survivor = review("survivor", "a"),
      target = review("target", "b"),
      replacement = review("target", "c", "0.1.1");
    const staged = (artifact: ReviewedArtifact) => ({
      review: artifact,
      directory: join(store.stagingDirectory, stagedPackageKey(artifact), "package"),
    });
    store.approve(survivor, "user");
    const graph = { revision: "survivors", packages: [staged(survivor)] };
    const selection = store.prepare("initial", graph);
    store.commit(selection);
    store.acknowledge(selection);
    const oldApproval = store.approve(target, "user");
    store.approve(replacement, "user");
    const pendingGraph = {
      revision: "pending-reintroduction",
      packages: [staged(survivor), staged(replacement)],
    };
    const pending = store.prepare(graph.revision, pendingGraph);
    store.withdraw(target);
    expect(store.currentGraphRevisionForAdmission()).toEqual(graph);
    expect(() => store.requireApproval(oldApproval, target)).toThrow(Error);
    store.approve(replacement, "user");
    expect(() => store.commit(pending)).toThrow(Error);
    expect(store.currentGraphRevisionForAdmission()).toEqual(graph);
    const freshGraph = { ...pendingGraph, revision: "fresh-reintroduction" };
    expect(store.commit(store.prepare(graph.revision, freshGraph))).toEqual(freshGraph);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("repeated refreshes keep one receipt per binding and one acknowledged transaction", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-receipt-growth-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    const store = new InstallReceiptStore({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
    });
    const template = JSON.parse(
      readFileSync(
        new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    const review: ReviewedArtifact = {
      sha256: `sha256:${"a".repeat(64)}`,
      manifest: { ...template, identity: { ...template.identity, origin: "fixture", id: "one" } },
    };
    const directory = join(store.stagingDirectory, stagedPackageKey(review), "package");
    let base = "initial";
    const first = store.approve(review, "user");
    for (let round = 0; round < 4; round++) {
      expect(store.approve(review, "user")).toBe(first);
      const graph = { revision: `graph-${round}`, packages: [{ review, directory }] };
      const id = store.prepare(base, graph);
      store.commit(id);
      store.acknowledge(id);
      base = graph.revision;
    }
    const kept = JSON.parse(
      readFileSync(join(root, "state", "plugin-install-receipts", "state.json"), "utf8"),
    ) as { approvals: object; transactions: { graph: { revision: string } }[] };
    expect(Object.keys(kept.approvals)).toHaveLength(1);
    expect(kept.transactions.map((item) => item.graph.revision)).toEqual(["graph-3"]);
    expect(store.currentGraphRevisionForAdmission().revision).toBe("graph-3");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("abandon drops only prepared transactions and acknowledge drops interrupted ones", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-receipt-abandon-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    const store = new InstallReceiptStore({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
    });
    const template = JSON.parse(
      readFileSync(
        new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    const review: ReviewedArtifact = {
      sha256: `sha256:${"a".repeat(64)}`,
      manifest: { ...template, identity: { ...template.identity, origin: "fixture", id: "one" } },
    };
    const directory = join(store.stagingDirectory, stagedPackageKey(review), "package");
    store.approve(review, "user");
    const graph = (revision: string) => ({ revision, packages: [{ review, directory }] });
    const statuses = () => store.recover().transactions.map((item) => item.status);

    const committed = store.prepare("initial", graph("g0"));
    store.commit(committed);
    const refused = store.prepare("g0", graph("g1"));
    store.abandon(refused);
    expect(store.recover().transactions.map((item) => item.id)).toEqual([committed]);
    store.abandon(committed);
    store.abandon("unknown");
    expect(statuses()).toEqual(["committed"]);

    store.prepare("g0", graph("g2"));
    expect(statuses()).toEqual(["committed", "interrupted"]);
    const next = store.prepare("g0", graph("g3"));
    store.commit(next);
    store.acknowledge(next);
    // The interrupted transaction is gone; the never-acknowledged g0 commit is kept.
    expect(statuses()).toEqual(["committed", "acknowledged"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const stateFile = (approvals: unknown) =>
  JSON.stringify({
    version: 1,
    active: { revision: "initial", packages: [] },
    approvals,
    transactions: [],
  });

it("names a receipt file with a bindingless approval invalid rather than crashing on it", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-receipt-damage-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    const store = new InstallReceiptStore({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
    });
    const file = join(root, "state", "plugin-install-receipts", "state.json");
    writeFileSync(file, stateFile({}), { mode: 0o600 });
    expect(store.recover().graph.packages).toEqual([]);
    writeFileSync(file, stateFile({ held: { user: "user", binding: null } }), { mode: 0o600 });
    expect(() => store.recover()).toThrow("invalid installation receipts");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rereads receipts another writer changed but never reparses its own writes", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-receipt-memo-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const parse = vi.spyOn(JSON, "parse");
  const receiptParses = () =>
    parse.mock.calls.filter(([text]) => typeof text === "string" && text.includes('"approvals"'))
      .length;
  try {
    const options = { stateDirectory: join(root, "state"), workspaceDirectory };
    const store = new InstallReceiptStore(options);
    const template = JSON.parse(
      readFileSync(
        new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    const review = (id: string, digit: string): ReviewedArtifact => ({
      sha256: `sha256:${digit.repeat(64)}`,
      manifest: { ...template, identity: { ...template.identity, origin: "fixture", id } },
    });
    const one = review("one", "a");
    const packages = [
      { review: one, directory: join(store.stagingDirectory, stagedPackageKey(one), "package") },
    ];
    const approval = store.approve(one, "user");
    const id = store.prepare("initial", { revision: "g1", packages });
    store.commit(id);
    store.acknowledge(id);
    parse.mockClear();
    store.requireApproval(approval, one);
    expect(store.currentGraphRevisionForAdmission().revision).toBe("g1");
    expect(receiptParses()).toBe(0);

    // A second runtime or the CLI writing the same file in between is always seen.
    const other = new InstallReceiptStore(options);
    const two = review("two", "b");
    const outside = other.approve(two, "user");
    const next = other.prepare("g1", { revision: "g2", packages });
    other.commit(next);
    parse.mockClear();
    store.requireApproval(outside, two);
    expect(store.currentGraphRevisionForAdmission().revision).toBe("g2");
    expect(receiptParses()).toBe(1);
  } finally {
    parse.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

it("unchanged receipts are not reread, while a chmod of the file or its directory is still refused", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-receipt-stamp-")));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const reads = vi.mocked(privateFiles.readPrivateUtf8);
  try {
    const store = new InstallReceiptStore({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
    });
    const template = JSON.parse(
      readFileSync(
        new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    const one: ReviewedArtifact = {
      sha256: `sha256:${"a".repeat(64)}`,
      manifest: { ...template, identity: { ...template.identity, origin: "fixture", id: "one" } },
    };
    store.approve(one, "user");
    const id = store.prepare("initial", {
      revision: "g1",
      packages: [
        { review: one, directory: join(store.stagingDirectory, stagedPackageKey(one), "package") },
      ],
    });
    store.commit(id);
    reads.mockClear();
    for (let turn = 0; turn < 5; turn++) {
      expect(store.currentGraphRevisionForAdmission().revision).toBe("g1");
      expect(store.activeStateSchema("fixture", "one")).toBe(template.state?.schema);
    }
    expect(reads).not.toHaveBeenCalled();

    const area = join(root, "state", "plugin-install-receipts");
    const file = join(area, "state.json");
    chmodSync(file, 0o644);
    expect(() => store.currentGraphRevisionForAdmission()).toThrow(/mode 0600/);
    chmodSync(file, 0o600);
    expect(store.currentGraphRevisionForAdmission().revision).toBe("g1");
    chmodSync(area, 0o755);
    expect(() => store.currentGraphRevisionForAdmission()).toThrow(/mode 0700/);
    chmodSync(area, 0o700);
    expect(store.currentGraphRevisionForAdmission().revision).toBe("g1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
