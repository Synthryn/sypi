import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { TodoStore, todoSessionKey } from "../../../../packages/runtime/src/tools/todo.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

async function openWorkspace(stateDirectory: string, workspaceDirectory: string) {
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    return await createRemoteProfilePeer(client).openWorkspace();
  } finally {
    await client.close();
    await application.close();
  }
}

it("a client that attaches later receives the todo list the run already wrote", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-todo-snapshot-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    const first = await openWorkspace(stateDirectory, workspaceDirectory);
    expect(first.runtime.todos).toBeUndefined();

    const phases = [{ name: "Build", items: [{ content: "Write tests", status: "in_progress" }] }];
    const seeded = new TodoStore(join(stateDirectory, "todos")).apply(
      todoSessionKey(first.runtime.projection.identity),
      { op: "init", phases: [{ name: "Build", items: ["Write tests"] }] },
    );
    expect(seeded.ok).toBe(true);
    // The run that wrote the list admitted work, which is what a restart resumes.
    const identity = first.runtime.projection.identity;
    const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    try {
      await journal.recordSessionHome(identity, first.runtime.profile.id);
      await journal.admit({
        scope: { identity, clientId: "todo-run", submissionId: "todo-run" },
        payload: null,
      });
    } finally {
      await journal.close();
    }

    const late = await openWorkspace(stateDirectory, workspaceDirectory);
    expect(late.runtime.projection.identity).toEqual(first.runtime.projection.identity);
    expect(late.runtime.todos?.[0]?.name).toBe(phases[0]?.name);
    expect(late.runtime.todos?.[0]?.items.map((item) => item.content)).toEqual(["Write tests"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
