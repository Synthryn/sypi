import assert from "node:assert/strict";
import type * as NodeFs from "node:fs";
import type * as NodePromises from "node:fs/promises";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createOriginalStore } from "../../packages/runtime/src/artifacts/originals.ts";
import { InstallReceiptStore } from "../../packages/runtime/src/plugins/install-receipts.ts";
import { RuntimeCommandExecutionOwner } from "../../packages/runtime/src/sessions/command-execution.ts";
import { openJournal, type JournalScope } from "../../packages/runtime/src/storage/journal.ts";
import { managedFixture } from "../helpers/plugin-management-fixture.ts";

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
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-chaos-")));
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
          .discover("profile")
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
