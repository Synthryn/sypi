import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";

// The model's workspace search asks for each file; the person's time over those prompts must not
// spend the search's own 10 s budget, or the search is cut off and the whole turn needs reconciling.
it("workspace search deadline does not run while the person answers an approval", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-search-approval-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "add.mjs"), "export const add = (a, b) => a + b; // needle");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const scope: JournalScope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "search",
  };
  const execution = { profileId: "profile", runId: "run", generation: "g", configRevision: "c" };
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await journal.admit({ scope, payload: { text: "search" } });
    let enter!: () => void;
    let answer!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const tools = await createManagedFileTools({
      root: workspace,
      execution,
      scope,
      journal,
      originalStore: createOriginalStore({
        directory: join(temporary, "originals"),
        scope,
        journal,
      }),
      owner: {
        isRevoked: () => false,
        isRevokedNow: () => false,
        requestEdit: async () => undefined,
        requestRead: async (request) => {
          enter();
          await answered;
          return {
            approvalId: await grantConsent(
              service,
              execution,
              request,
              {
                family: "file",
                operations: ["read"],
                resource: { kind: "exact", path: request.path },
              },
              "allow-once",
            ),
          };
        },
      },
      policy: { grants: [{ id: "ceiling", directory: ".", operations: ["read"] }] },
      consent: {
        enforcement: service.enforcement,
        authority: await service.enforcement.capture(execution.profileId),
      },
    });
    const searching = tools.workspaceSearch({
      callId: "search",
      query: "needle",
      excludes: [],
      maxFiles: 10,
      maxBytes: 1024,
      maxResults: 10,
    });
    await entered;
    // The person takes longer than the whole search budget to answer.
    await vi.advanceTimersByTimeAsync(60_000);
    answer();
    await expect(searching).resolves.toMatchObject({
      status: "completed",
      operation: "workspace-search",
      matches: [{ path: "add.mjs", offset: expect.any(Number) }],
    });
  } finally {
    vi.useRealTimers();
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
