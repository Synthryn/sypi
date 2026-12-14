import assert from "node:assert/strict";
import type * as NodeFs from "node:fs";
import type * as NodePromises from "node:fs/promises";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { createOriginalStore } from "../../packages/runtime/src/artifacts/originals.ts";
import { InstallReceiptStore } from "../../packages/runtime/src/plugins/install-receipts.ts";
import { RuntimeCommandExecutionOwner } from "../../packages/runtime/src/sessions/command-execution.ts";
import { openJournal, type JournalScope } from "../../packages/runtime/src/storage/journal.ts";
import type { ConversationScope } from "../../packages/runtime/src/storage/conversation.ts";
import { commandBarrier, managedFixture } from "../helpers/plugin-management-fixture.ts";
import { activateLocalGraph } from "../../packages/runtime/src/plugins/activation.ts";
import { migratePluginState } from "../../packages/runtime/src/plugins/state-migration.ts";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../packages/runtime/src/storage/private-files.ts";
import { CredentialStore } from "../../packages/runtime/src/providers/_shared/credentials.ts";
import { ProviderAuth } from "../../packages/runtime/src/providers/_shared/provider-auth.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof NodeFs>();
  return { ...fs, renameSync: vi.fn<typeof NodeFs.renameSync>(fs.renameSync) };
});
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof NodePromises>();
  return { ...fs, open: vi.fn<typeof NodePromises.open>(fs.open) };
});

// Faults replace only the failing syscall; journals, stores, producers and plugin hosts stay real.
it.each(["result-receipt", "original-enospc", "cancel-original-enospc"] as const)(
  "%s preserves completed siblings, pins and transcript without replay after reopen",
  async (boundary) => {
    const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-chaos-")));
    const database = join(root, "journal.sqlite");
    const directory = join(root, "originals");
    const executable = realpathSync(process.execPath);
    const scope: JournalScope = {
      identity: { runtimeId: "chaos", historyId: "history", sessionId: "session" },
      clientId: "user",
      submissionId: "effects",
    };
    const unrelated = { ...scope, submissionId: "unrelated", profileId: "profile" };
    let journal = await openJournal(database);
    const controller = new AbortController();
    let releaseWrite!: () => void;
    let enteredWrite!: () => void;
    // The project targets ES2022, which does not include Promise.withResolvers.
    const writing = new Promise<void>((resolve) => {
      enteredWrite = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let injected = 0;
    const enospc = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    const owner = () =>
      new RuntimeCommandExecutionOwner({
        workspaceRoot: root,
        originalsDirectory: directory,
        policy: {
          grants: [{ id: "node", executable, directory: "." }],
          limits: { deadlineMs: 2_000, cleanupBudgetMs: 1_000, terminationGraceMs: 100 },
        },
      });
    const executor = () =>
      owner().createTurnExecutor({
        admitted: {
          execution: {
            profileId: "profile",
            runId: "run",
            generation: "generation",
            configRevision: "config",
          },
          admission: { scope, profileId: "profile", message: { text: "produce once" } },
        },
        journal,
        approval: { mode: "approve-all" },
        requestUserApproval: () => {
          throw new Error("unexpected approval");
        },
      });
    const call = (callId: string) => ({
      kind: "command" as const,
      callId,
      executable,
      argv: [
        "-e",
        `require('node:fs').appendFileSync('${callId}.runs', 'once\\n'); process.stdout.write('${callId} output');`,
      ],
      cwd: ".",
      why: "Record an external effect once at a storage boundary.",
    });
    try {
      await journal.admit({ scope: unrelated, payload: { text: "unrelated" } });
      await journal.conversation.appendRecord({
        ...unrelated,
        recordId: "answer",
        kind: "assistant-message",
        content: { text: "unrelated transcript survives" },
        provider: { providerId: "fixture", accountBindingId: "fixture-account" },
      });
      await journal.admit({ scope, payload: { text: "produce once" } });
      const turn = executor();
      expect(await turn.execute({ call: call("sibling"), requestId: "sibling" })).toMatchObject({
        status: "completed",
      });
      const sibling = (await journal.readSubmission(scope))?.effects[0];
      if (!sibling) throw new Error("missing completed sibling");
      const store = createOriginalStore({ directory, scope, journal });
      expect(await store.pin(sibling, true)).toBe("pinned");
      const original = await store.read(sibling);
      expect(original).toBeDefined();
      const files = readdirSync(directory).toSorted();

      if (boundary === "result-receipt") {
        const record = journal.recordResult.bind(journal);
        vi.spyOn(journal, "recordResult").mockImplementation(async (...args) => {
          if (args[1] === "uncertain") {
            injected++;
            assert.equal(readFileSync(join(root, "uncertain.runs"), "utf8"), "once\n");
            throw enospc;
          }
          return record(...args);
        });
      } else {
        const realOpen = vi.mocked(open).getMockImplementation();
        if (!realOpen) throw new Error("missing real open implementation");
        vi.mocked(open).mockImplementation(async (...args) => {
          const handle = await realOpen(...args);
          if (String(args[0]).startsWith(join(directory, ".original-")) && args[1] === "wx") {
            vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
              injected++;
              enteredWrite();
              if (boundary === "cancel-original-enospc") await release;
              throw enospc;
            });
          }
          return handle;
        });
      }
      const running = turn.execute({
        call: call("uncertain"),
        requestId: "uncertain",
        signal: controller.signal,
      });
      if (boundary === "cancel-original-enospc") {
        await writing;
        controller.abort();
        releaseWrite();
      }
      expect(await running).toMatchObject({ status: "reconcile", reason: "result-unavailable" });
      expect(injected).toBe(1);
      vi.mocked(open).mockReset();
      const fs = await vi.importActual<typeof NodePromises>("node:fs/promises");
      vi.mocked(open).mockImplementation(fs.open);
      await journal.close();
      journal = await openJournal(database);
      const recovered = await journal.readSubmission(scope);
      expect(recovered).toMatchObject({
        recovery: "outcome-unknown",
        effects: [
          { effectId: "sibling", outcome: "completed", recovery: "completed" },
          {
            effectId: "uncertain",
            outcome: null,
            resultSequence: null,
            recovery: "outcome-unknown",
          },
        ],
      });
      const reopened = createOriginalStore({ directory, scope, journal });
      expect(await reopened.read(sibling)).toEqual(original);
      expect(await reopened.lifetime(sibling)).toMatchObject({ pinned: true, expired: false });
      expect(await journal.conversation.readLatestAssistantText(unrelated)).toBe(
        "unrelated transcript survives",
      );
      if (boundary !== "result-receipt") assert.deepEqual(readdirSync(directory).toSorted(), files);
      const retry = executor();
      expect(
        await retry.execute({ call: call("sibling"), requestId: "sibling-retry" }),
      ).toMatchObject({ status: "completed" });
      expect(
        await retry.execute({ call: call("uncertain"), requestId: "uncertain-retry" }),
      ).toMatchObject({ status: "reconcile" });
      expect(await journal.readSubmission(scope)).toEqual(recovered);
      for (const id of ["sibling", "uncertain"])
        expect(readFileSync(join(root, `${id}.runs`), "utf8")).toBe("once\n");
    } finally {
      releaseWrite();
      vi.restoreAllMocks();
      const fs = await vi.importActual<typeof NodePromises>("node:fs/promises");
      vi.mocked(open).mockImplementation(fs.open);
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  15_000,
);

it("failed install staging leaves the old generation active, callable and durably selected", async () => {
  await managedFixture(
    async ({
      management,
      runtime,
      artifactPath,
      sha256,
      replacement,
      stateDirectory,
      workspace,
    }) => {
      const invoke = async (submissionId: string) => {
        const record = runtime.dispatcher
          .discover({ profileId: "profile" })
          .find(({ descriptor }) => descriptor.kind === "command");
        if (!record) throw new Error("installed command missing");
        expect(
          await runtime.dispatcher.invoke(
            { registrationId: record.registrationId, expectedRevision: record.revision },
            {},
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId,
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: [],
            },
          ).completed,
        ).toMatchObject({ status: "completed" });
      };
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      await invoke("before-failure");
      const generation = management.list().generation;
      const receipts = () =>
        new InstallReceiptStore({ stateDirectory, workspaceDirectory: workspace });
      const graph = receipts().currentGraphRevisionForAdmission();
      const staged = readdirSync(receipts().stagingDirectory).toSorted();
      const pin = runtime.generations.acquire(generation, "invocation", "admitted old generation");
      try {
        const next = replacement();
        const realRename = vi.mocked(renameSync).getMockImplementation();
        if (!realRename) throw new Error("missing real rename implementation");
        let injected = 0;
        vi.mocked(renameSync).mockImplementation((from, to) => {
          if (String(to).startsWith(receipts().stagingDirectory)) {
            injected++;
            throw Object.assign(new Error("ENOSPC: staging publication failed"), {
              code: "ENOSPC",
            });
          }
          return realRename(from, to);
        });
        try {
          await expect(management.review("user", next.artifactPath, next.sha256)).rejects.toThrow(
            "ENOSPC",
          );
        } finally {
          vi.mocked(renameSync).mockImplementation(realRename);
        }
        expect(injected).toBe(1);
        expect(management.list().generation).toBe(generation);
        expect(receipts().recover().graph).toEqual(graph);
        expect(readdirSync(receipts().stagingDirectory).toSorted()).toEqual(staged);
        expect(runtime.generations.drainStatus(generation).retired).toBe(false);
        await invoke("after-failure");
        expect(management.list().packages[0]?.binding.sha256).toBe(sha256);
        // Permitted control: repairing storage allows a fresh review and full activation.
        const repaired = await management.review("user", next.artifactPath, next.sha256);
        await management.approve("user", repaired.reviewId);
        expect(management.list().generation).not.toBe(generation);
        expect(receipts().recover().graph.packages[0]?.review.sha256).toBe(next.sha256);
        await invoke("after-repair");
      } finally {
        pin.release();
      }
    },
  );
}, 15_000);

it("interrupted migration readiness reopens only the usable old generation and releases its fence", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, stateDirectory, workspace }) => {
      const reviewed = await management.review("user", artifactPath, sha256);
      await management.approve("user", reviewed.reviewId);
      const options = { stateDirectory, workspaceDirectory: workspace };
      const store = new InstallReceiptStore(options);
      const old = store.currentGraphRevisionForAdmission();
      const installed = old.packages[0];
      if (!installed) throw new Error("missing installed package");
      const path = join(stateDirectory, "migration-state.json");
      writePrivateJsonAtomic(path, { oldFormat: "preserved" }, 4096);
      let fenced = false;
      await expect(
        activateLocalGraph(store, {
          packages: [
            {
              directory: installed.directory,
              review: installed.review,
              approvalReceipt: store.approve(installed.review, "user"),
            },
          ],
          requested: [installed.review.manifest.identity],
          qualification: {
            hostProtocol: "1.0.0",
            platform: `${process.platform}-${process.arch}`,
            runtimes: { node: process.versions.node },
          },
          generations: { registry: runtime.generations, bindings: () => [] },
          ready: async () => {
            await migratePluginState({
              registry: runtime.generations,
              generation: old.revision,
              path,
              maxBytes: 4096,
              previous: { schema: 1, concurrentGenerationWrites: false },
              next: { schema: 2, concurrentGenerationWrites: false },
              transform: (state) => ({ newFormat: state ?? null }),
            });
            expect(() =>
              runtime.generations.acquire(old.revision, "state-writer", "late writer", path),
            ).toThrow("fenced");
            fenced = true;
            expect(readPrivateJson(path, 4096)).toEqual({ oldFormat: "preserved" });
            throw new Error("activation interrupted before publication");
          },
        }),
      ).rejects.toThrow("activation interrupted before publication");
      expect(fenced).toBe(true);
      expect(new InstallReceiptStore(options).currentGraphRevisionForAdmission()).toEqual(old);
      expect(runtime.generations.current().graph).toEqual(old);
      expect(readPrivateJson(path, 4096)).toEqual({ oldFormat: "preserved" });
      const writer = runtime.generations.acquire(
        old.revision,
        "state-writer",
        "recovered writer",
        path,
      );
      writePrivateJsonAtomic(path, { oldFormat: "usable" }, 4096);
      writer.release();
      expect(readdirSync(stateDirectory).some((name) => name.includes(".migration-"))).toBe(false);
      await runtime.refresh();
      await commandBarrier(runtime.dispatcher);
      expect(readPrivateJson(path, 4096)).toEqual({ oldFormat: "usable" });
    },
  );
}, 15_000);

it("unavailable credentials refuse startup and live resolution without changing accounts or stored bytes", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-cred-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const store = new CredentialStore(stateDirectory, workspaceDirectory);
  const selected = store.save(
    { provider: "responses", accountId: "selected", model: "fixture", kind: "responses" },
    { type: "api-key", apiKey: "selected-private-token" },
  );
  const other = store.save(
    { provider: "responses", accountId: "other", model: "fixture", kind: "responses" },
    { type: "api-key", apiKey: "other-private-token" },
  );
  const bytes = readFileSync(store.path);
  const auth = new ProviderAuth(store);
  try {
    expect(await auth.credential(selected.id)).toEqual(selected);
    // Private-file permission refusal is deterministic even on hosts running as root.
    chmodSync(store.path, 0o644);
    await expect(
      startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory }),
    ).rejects.toThrow("Cannot read private credential file");
    await expect(auth.credential(selected.id)).rejects.toThrow(
      "Cannot read private credential file",
    );
    expect(() => auth.accounts()).toThrow("Cannot read private credential file");
    expect(() => store.logout(selected.id)).toThrow("Cannot read private credential file");
    expect(readFileSync(store.path)).toEqual(bytes);
    expect(readdirSync(join(store.path, ".."))).toEqual(["auth.json"]);
    chmodSync(store.path, 0o600);
    expect(await auth.credential(selected.id)).toEqual(selected);
    expect(await auth.credential(other.id)).toEqual(other);
    expect(new CredentialStore(stateDirectory, workspaceDirectory).records()).toEqual([
      selected,
      other,
    ]);
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
    });
    await application.close();
    expect(readFileSync(store.path)).toEqual(bytes);
  } finally {
    auth.close();
    chmodSync(store.path, 0o600);
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

it("SQLite admission write refusal preserves earlier transcript and recovers without partial admission", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-journal-full-")));
  const database = join(root, "journal.sqlite");
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "user",
    submissionId: "earlier",
  };
  const conversationScope: ConversationScope = { ...scope, profileId: "profile" };
  let journal = await openJournal(database);
  const injector = new DatabaseSync(database);
  try {
    await journal.admit({ scope, payload: { text: "keep earlier work" } });
    await journal.conversation.appendRecord({
      ...conversationScope,
      recordId: "answer",
      kind: "assistant-message",
      content: { text: "earlier transcript" },
      provider: { providerId: "fixture", accountBindingId: "selected" },
    });
    const before = await journal.readSubmission(scope);
    const sequence = await journal.lastSequence();
    const refused = { ...scope, submissionId: "disk-full" };
    // SQLite itself fails inside the real worker transaction; no production injection API.
    injector.exec(`CREATE TRIGGER chaos_full BEFORE INSERT ON journal_submissions
      BEGIN SELECT RAISE(FAIL, 'SQLITE_FULL: database or disk is full'); END`);
    await expect(
      journal.admit({ scope: refused, payload: { text: "refuse honestly" } }),
    ).rejects.toThrow("SQLITE_FULL");
    expect(await journal.readSubmission(refused)).toBeUndefined();
    expect(await journal.lastSequence()).toBe(sequence);
    expect(await journal.readSubmission(scope)).toEqual(before);
    expect(await journal.conversation.readLatestAssistantText(conversationScope)).toBe(
      "earlier transcript",
    );
    injector.exec("DROP TRIGGER chaos_full");
    await journal.close();
    journal = await openJournal(database);
    expect(await journal.readSubmission(refused)).toBeUndefined();
    expect(await journal.conversation.readLatestAssistantText(conversationScope)).toBe(
      "earlier transcript",
    );
    await journal.admit({ scope: refused, payload: { text: "refuse honestly" } });
    expect(await journal.readSubmission(refused)).toBeDefined();
    expect(await journal.readSubmission(scope)).toEqual(before);
  } finally {
    injector.close();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
