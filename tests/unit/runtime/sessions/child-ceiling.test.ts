import { expect, test } from "vitest";
import { AddressRuntime } from "../../../../packages/runtime/src/addresses/runtime.ts";
import { jobsKind } from "../../../../packages/runtime/src/addresses/kind-jobs.ts";
import { join } from "node:path";
import { TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
import { configureRunTools, RunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import {
  isReadOnlySubmission,
  unattendedGrantIds,
} from "../../../../packages/runtime/src/sessions/admission-ceiling.ts";
import { caller, fixture } from "./child-work.fixture.ts";

/** What a child of a run with `ceiling` sees as its own ceiling and listed grants. */
async function childOf(ceiling: string | undefined) {
  let seen: { readOnly: boolean; listed: string[] | undefined; ceiling: unknown } | undefined;
  const f = await fixture({
    parent: (admitted) => {
      const values = admitted.admission.profile.profile.sections.pluginConfiguration.values;
      return {
        ...admitted,
        admission: {
          ...admitted.admission,
          // The fixture's parent was admitted straight; give it the queue row a wake's run has.
          receipt: {
            ...admitted.admission.receipt,
            queue: {
              enqueue: { references: ceiling === undefined ? {} : { admissionCeiling: ceiling } },
            },
          },
          profile: {
            ...admitted.admission.profile,
            profile: {
              ...admitted.admission.profile.profile,
              sections: {
                ...admitted.admission.profile.profile.sections,
                pluginConfiguration: {
                  ...admitted.admission.profile.profile.sections.pluginConfiguration,
                  values: { ...values, hostUnattended: { mode: "pre-approved", grantIds: ["g1"] } },
                },
              },
            },
          },
        },
      } as unknown as typeof admitted;
    },
    execute: async (admitted) => {
      seen = {
        readOnly: isReadOnlySubmission(admitted),
        listed: [...(unattendedGrantIds(admitted.admission, true) ?? [])],
        ceiling: admitted.admission.receipt.queue?.enqueue.references["admissionCeiling"],
      };
      return { outcome: "completed", text: "done", retirement: "quiescent" };
    },
  });
  try {
    const child = await f.children.start(f.start("k"), caller, () => {});
    await f.children.awaitChild(
      f.parent.execution.runId,
      child.child.execution.runId,
      caller,
      new AbortController().signal,
    );
    return seen;
  } finally {
    await f.close();
  }
}

test("a child of a pre-approved unattended run keeps the root's ceiling and listed grants", async () => {
  expect(await childOf("unattended")).toMatchObject({ listed: ["g1"], ceiling: "unattended" });
});

test("a child of a read-only run is read-only too", async () => {
  expect(await childOf("read-only")).toMatchObject({ readOnly: true, ceiling: "read-only" });
});

test("a child's tool port keeps the exec tier of job stdin writes, so they ask for approval", async () => {
  let tier: string | undefined;
  let configured = false;
  const f = await fixture({
    execute: async (admitted) => {
      configured = true;
      tier = admitted.tools.writeTier?.("@jobs/x/stdin");
      return { outcome: "completed", text: "done", retirement: "quiescent" };
    },
  });
  try {
    const tools = new RunTools({
      todos: new TodoStore(join(f.directory, "todos")),
      heartbeatMs: 0,
    });
    configureRunTools(f.journal, tools);
    tools.addresses.runtime = new AddressRuntime([jobsKind(new JobManager())]);
    const child = await f.children.start(f.start("k"), caller, () => {});
    await f.children.awaitChild(
      f.parent.execution.runId,
      child.child.execution.runId,
      caller,
      new AbortController().signal,
    );
    expect(configured).toBe(true);
    expect(tier).toBe("exec");
  } finally {
    await f.close();
  }
});
