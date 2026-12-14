import { vi } from "vitest";
import type { ChildWorkStatus } from "../../../../../packages/protocol/src/child-work-contract.ts";
import type { ControlResult } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { RuntimeEntry } from "../../../../../apps/sypi/src/runtime/adapter.ts";
import {
  createSubagentSource,
  type SubagentCall,
  type SubagentRead,
  type SubagentView,
} from "../../../../../apps/sypi/src/runtime/subagents.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { mountFeature } from "../testing.tsx";
import type { ReadAddress } from "../../../../../apps/sypi/src/features/subagents/model.ts";
import { subagentsFeature } from "../../../../../apps/sypi/src/features/subagents/index.ts";

export const NOW = Date.parse("2026-11-22T12:00:00Z");

export const agent = (over: Partial<SubagentView> = {}): SubagentView => ({
  id: "run-1",
  name: "Reviewer",
  model: "fast-model",
  state: "running",
  startedAt: NOW - 65_000,
  endedAt: undefined,
  intent: "Reading the diff",
  served: undefined,
  transcript: [],
  ...over,
});

export const said = (id: string, content: string): RuntimeEntry => ({
  id,
  kind: "assistant",
  status: "completed",
  content,
});

export const readCall = (id: string, path: string): RuntimeEntry => ({
  id,
  kind: "tool",
  status: "completed",
  tool: "read",
  input: JSON.stringify({ path }),
  title: `read ${path}`,
  content: "file text",
});

export const childStatus = (
  runId: string,
  over: Partial<ChildWorkStatus> = {},
): ChildWorkStatus => ({
  child: {
    identity: { runtimeId: "rt", historyId: "h", sessionId: `s-${runId}` },
    submissionId: `sub-${runId}`,
    execution: { profileId: "p", runId, generation: "1", configRevision: "c" },
  },
  parent: {
    identity: { runtimeId: "rt", historyId: "h", sessionId: "s-parent" },
    submissionId: "sub-parent",
    execution: { profileId: "p", runId: "parent", generation: "1", configRevision: "c" },
  },
  roleLabel: "Reviewer",
  model: "fast-model",
  lifecycle: "running",
  outcome: null,
  retirement: "active",
  ...over,
});

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

export async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  read?: SubagentRead,
  extra: {
    readonly readAddress?: ReadAddress;
    /** Collects what the steering box sends the main agent. */
    readonly sent?: string[];
  } = {},
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const calls: [string, string][] = [];
  /** The text of each direct steer the runtime was asked to send. */
  const steered: string[] = [];
  let reply: ControlResult = { ok: true };
  const call: SubagentCall = (method, params) => {
    calls.push([method, params.childRunId]);
    if (params.text !== undefined) steered.push(params.text);
    return Promise.resolve(reply);
  };
  const source = createSubagentSource(call, read);
  const { feature, subagents } = subagentsFeature({
    source,
    ...(extra.readAddress === undefined ? {} : { addresses: { readAddress: extra.readAddress } }),
  });
  mounted = await mountFeature(
    feature,
    ["sidebar.right", "session.dock", "palette", "statusline"],
    {
      settings,
      columns: 120,
      before({ actions }) {
        actions.register({
          id: "session.send",
          title: "send",
          palette: false,
          run(argument) {
            extra.sent?.push(argument ?? "");
          },
        });
      },
    },
  );
  statusline.install({ ...mounted });
  await mounted.settle();
  const set = async (...agents: SubagentView[]) => {
    source.agents.set(agents);
    await mounted?.settle();
  };
  return {
    ...mounted,
    source,
    subagents,
    calls,
    steered,
    set,
    failWith: (reason: string) => (reply = { ok: false, reason }),
    frame: () => mounted?.view.frame() ?? "",
  };
}

export async function unmount(): Promise<void> {
  await mounted?.view.unmount();
  mounted = undefined;
  vi.useRealTimers();
}
